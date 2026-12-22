-- Final Improvement (Dec 2026): screen settings per account, full document management (edit, move, replace, trash,
-- restore, history), owner can rename a login, and the tenant portal is off unless the Owner turns it on.
-- Nothing is deleted: a "deleted" document goes to the trash (removed_at) and every change is in the audit log.

-- 1. Screen settings follow the account (theme, colour, text size), not only the device.
alter table public.profiles add column if not exists ui_prefs jsonb not null default '{}'::jsonb;

create or replace function public.set_my_ui_prefs(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); cur jsonb; k text; v text;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select coalesce(ui_prefs, '{}'::jsonb) into cur from public.profiles where id = uid;
  if not found then insert into public.profiles(id) values (uid) on conflict do nothing; cur := '{}'::jsonb; end if;
  for k, v in select key, value #>> '{}' from jsonb_each(coalesce(p, '{}'::jsonb)) loop
    if k = 'theme' and v in ('auto','light','dark') then cur := cur || jsonb_build_object(k, v);
    elsif k = 'accent' and v in ('blue','emerald','champagne','sky','amber','violet','rose') then cur := cur || jsonb_build_object(k, v);
    elsif k = 'fs' and v in ('sm','md','lg','xl','xxl') then cur := cur || jsonb_build_object(k, v);
    elsif k = 'view' and v in ('cards','table') then cur := cur || jsonb_build_object(k, v);
    end if;
  end loop;
  update public.profiles set ui_prefs = cur where id = uid;
  return cur;
end $$;
revoke all on function public.set_my_ui_prefs(jsonb) from public, anon;
grant execute on function public.set_my_ui_prefs(jsonb) to authenticated;

-- 2. Documents: more groups, edit everything, move to another room, replace the file, trash and restore.
alter table public.room_documents drop constraint if exists room_documents_category_check;
alter table public.room_documents add constraint room_documents_category_check
  check (category in ('current','previous','ended','review','duplicate'));
alter table public.room_documents add column if not exists updated_at timestamptz;
alter table public.room_documents add column if not exists replaced_file_ids uuid[] not null default '{}';

create or replace function private.doc_can_edit(d public.room_documents)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.can(d.property_id, 'contracts') and ((d.category not in ('review','duplicate') and not d.restricted) or private.is_owner(d.property_id))
$$;

-- p: any of {title, tenant_name, period_from, period_to, monthly_rent, deposit_amount, note, room, lease_id, category, restricted}
create or replace function public.room_document_update(p_doc uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.room_documents; room text; lid uuid; cat text; restr boolean;
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.doc_can_edit(d) then raise exception 'forbidden' using errcode = '42501'; end if;
  room := coalesce(nullif(btrim(p->>'room'), ''), d.room_code);
  if not exists (select 1 from public.rooms where property_id = d.property_id and code = room) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  lid := case when p ? 'lease_id' then private.try_uuid(p->>'lease_id') when room <> d.room_code then null else d.lease_id end;
  if lid is not null and not exists (select 1 from public.leases l join public.rooms r on r.id = l.room_id
                                     where l.id = lid and l.property_id = d.property_id and r.code = room) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  cat := coalesce(nullif(p->>'category', ''), d.category);
  if cat not in ('current','previous','ended','review','duplicate') then raise exception 'invalid' using errcode = 'P0001'; end if;
  restr := coalesce((p->>'restricted')::boolean, d.restricted);
  if (cat in ('review','duplicate') or restr) and not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p ? 'title' and length(btrim(coalesce(p->>'title', ''))) not between 1 and 200 then raise exception 'invalid' using errcode = 'P0001'; end if;
  update public.room_documents set
    room_code = room, lease_id = lid, category = cat, restricted = restr,
    title = case when p ? 'title' then btrim(p->>'title') else title end,
    tenant_name = case when p ? 'tenant_name' then nullif(btrim(p->>'tenant_name'), '') else tenant_name end,
    period_from = case when p ? 'period_from' then nullif(p->>'period_from', '')::date else period_from end,
    period_to = case when p ? 'period_to' then nullif(p->>'period_to', '')::date else period_to end,
    monthly_rent = case when p ? 'monthly_rent' then private.money_or_null(p->>'monthly_rent') else monthly_rent end,
    deposit_amount = case when p ? 'deposit_amount' then private.money_or_null(p->>'deposit_amount') else deposit_amount end,
    note = case when p ? 'note' then nullif(btrim(p->>'note'), '') else note end,
    updated_at = now()
  where id = d.id;
end $$;

-- New file instead of the old one. The old files are kept (listed in replaced_file_ids) and the audit log shows the change.
create or replace function public.room_document_replace(p_doc uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.room_documents; k text; ofid uuid; pfid uuid; omime text := p->'original'->>'mime';
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.doc_can_edit(d) then raise exception 'forbidden' using errcode = '42501'; end if;
  k := case when d.category in ('review','duplicate') or d.restricted then 'restricted_doc' else 'contract' end;
  ofid := private.store_file(d.property_id, k, omime, p->'original'->>'b64', null);
  if ofid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if omime = 'application/pdf' then pfid := ofid;
  elsif p->'pdf'->>'b64' is not null then
    if p->'pdf'->>'mime' <> 'application/pdf' then raise exception 'invalid file' using errcode = 'P0001'; end if;
    pfid := private.store_file(d.property_id, k, 'application/pdf', p->'pdf'->>'b64', null);
  end if;
  update public.room_documents set
    replaced_file_ids = replaced_file_ids || array_remove(array[d.original_file_id, d.pdf_file_id], null),
    original_file_id = ofid, pdf_file_id = pfid,
    original_name = left(coalesce(nullif(btrim(p->'original'->>'name'), ''), original_name), 200), updated_at = now()
  where id = d.id;
end $$;

create or replace function public.room_document_trash(p_doc uuid, p_reason text, p_restore boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.room_documents;
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.doc_can_edit(d) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_restore then
    update public.room_documents set removed_at = null, removed_reason = null, updated_at = now() where id = d.id;
  else
    if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.room_documents set removed_at = now(), removed_reason = left(btrim(p_reason), 300), updated_at = now() where id = d.id;
  end if;
end $$;

-- Change history of one document, newest first (Owner only; reads the audit log).
create or replace function public.room_document_history(p_doc uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pid uuid;
begin
  select property_id into pid from public.room_documents where id = p_doc;
  if pid is null then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(pid) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'at', a.created_at, 'action', a.action,
      'by', coalesce(la.display_name, pr.full_name, 'ระบบ'),
      'changed', (select coalesce(jsonb_agg(k.key), '[]'::jsonb) from jsonb_each(coalesce(a.after, '{}'::jsonb)) k
                  where k.key not in ('updated_at') and (a.before is null or a.before->k.key is distinct from k.value)))
      order by a.created_at desc)
    from public.audit_logs a left join public.login_accounts la on la.user_id = a.actor_id left join public.profiles pr on pr.id = a.actor_id
    where a.entity = 'room_documents' and a.entity_id = p_doc::text), '[]'::jsonb);
end $$;

revoke all on function public.room_document_update(uuid, jsonb) from public, anon;
revoke all on function public.room_document_replace(uuid, jsonb) from public, anon;
revoke all on function public.room_document_trash(uuid, text, boolean) from public, anon;
revoke all on function public.room_document_history(uuid) from public, anon;
grant execute on function public.room_document_update(uuid, jsonb) to authenticated;
grant execute on function public.room_document_replace(uuid, jsonb) to authenticated;
grant execute on function public.room_document_trash(uuid, text, boolean) to authenticated;
grant execute on function public.room_document_history(uuid) to authenticated;

-- Documents in the trash stay readable for the Owner only (to restore them).
drop policy if exists rdoc_read on public.room_documents;
create policy rdoc_read on public.room_documents for select to authenticated
  using (private.can(property_id, 'contracts')
         and ((category not in ('review','duplicate') and not restricted and removed_at is null) or private.is_owner(property_id)));

-- 3. Owner renames a login (username and/or display name). Sessions stay; the next sign-in uses the new name.
create or replace function public.team_update_login(p_property uuid, p_user uuid, p_username text, p_display_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare u text := lower(btrim(coalesce(p_username, ''))); a record; em text;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into a from public.login_accounts where user_id = p_user and property_id = p_property for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if u = '' then u := a.username; end if;
  if u !~ '^[a-z0-9][a-z0-9._-]{2,29}$' then raise exception 'invalid username' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p_display_name, a.display_name))) not between 1 and 60 then raise exception 'invalid' using errcode = 'P0001'; end if;
  em := private.login_email(u);
  if u <> lower(a.username) and (exists (select 1 from public.login_accounts where lower(username) = u)
                                 or exists (select 1 from auth.users where lower(email) = em)) then
    raise exception 'username taken' using errcode = '23505'; end if;
  update auth.users set email = em, updated_at = now(),
         raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('username', u, 'display_name', btrim(coalesce(p_display_name, a.display_name)))
   where id = p_user;
  update auth.identities set identity_data = identity_data || jsonb_build_object('email', em), updated_at = now()
   where user_id = p_user and provider = 'email';
  update public.login_accounts set username = u, display_name = btrim(coalesce(p_display_name, a.display_name)), updated_at = now() where user_id = p_user;
  perform private.audit(p_property, 'update_login', 'login_accounts', p_user::text,
                        jsonb_build_object('username', a.username, 'display_name', a.display_name),
                        jsonb_build_object('username', u, 'display_name', btrim(coalesce(p_display_name, a.display_name))));
end $$;
revoke all on function public.team_update_login(uuid, uuid, text, text) from public, anon;
grant execute on function public.team_update_login(uuid, uuid, text, text) to authenticated;

-- 4. Tenant self-service (portal, repair requests from tenants) is off for this single property unless turned on.
alter table public.app_settings add column if not exists tenant_portal_enabled boolean not null default false;
create or replace function public.tenant_portal_open()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select tenant_portal_enabled or not single_property from public.app_settings where id), true)
$$;
revoke all on function public.tenant_portal_open() from public;
grant execute on function public.tenant_portal_open() to anon, authenticated;

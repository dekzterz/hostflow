-- Single-property mode: this installation serves Ban Rim Nam Apartment only.
-- The multi-property tables (organizations, properties, memberships) stay as they are for the SaaS later;
-- this migration only closes "create a new property" and adds a members-by-approval flow.
-- No existing row is changed or deleted.

-- 1. One-row settings table ----------------------------------------------------------------
create table if not exists public.app_settings (
  id               boolean primary key default true check (id),
  single_property  boolean not null default true,
  primary_property uuid references public.properties(id) on delete set null,
  updated_at       timestamptz not null default now()
);
alter table public.app_settings enable row level security;
alter table public.app_settings force row level security;
revoke all on public.app_settings from public, anon, authenticated;

-- The primary property is the oldest real (non-demo) property, or the oldest one in a demo-only database.
insert into public.app_settings(id, primary_property)
select true, coalesce(
  (select id from public.properties where not is_demo order by created_at limit 1),
  (select id from public.properties order by created_at limit 1))
on conflict (id) do nothing;

create or replace function private.primary_property()
returns uuid language sql stable security definer set search_path = '' as $$
  select primary_property from public.app_settings where id
$$;

-- 2. Creating a property: closed once one exists (checked in the database, not only by hiding a button) ----
create or replace function public.create_property(p_name text, p_province text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); org uuid; prop uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if coalesce((select single_property from public.app_settings where id), true)
     and exists (select 1 from public.properties) then
    raise exception 'single property: creating a new property is closed' using errcode = '42501';
  end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'property name is required' using errcode = '22023'; end if;
  if exists (select 1 from public.memberships where user_id = uid and role = 'owner') then
    raise exception 'this account already owns a property' using errcode = 'P0001';
  end if;
  insert into public.organizations(name) values (btrim(p_name)) returning id into org;
  insert into public.properties(organization_id, name, province, is_demo)
    values (org, btrim(p_name), nullif(btrim(p_province), ''), false) returning id into prop;
  insert into public.memberships(property_id, user_id, role) values (prop, uid, 'owner');
  insert into public.app_settings(id, primary_property) values (true, prop)
    on conflict (id) do update set primary_property = coalesce(public.app_settings.primary_property, excluded.primary_property);
  perform private.audit(prop, 'create_property', 'properties', prop::text, null, null);
  return prop;
end $$;

-- What a signed-in person without a property may do next: true only while the database has no property at all.
create or replace function public.can_create_property()
returns boolean language sql stable security definer set search_path = '' as $$
  select not (coalesce((select single_property from public.app_settings where id), true)
              and exists (select 1 from public.properties))
$$;

-- 3. Access requests: a new account asks to join; only the Owner approves -----------------------
create table if not exists public.access_requests (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  user_id     uuid not null unique references auth.users(id) on delete cascade,
  full_name   text not null check (length(btrim(full_name)) between 1 and 100),
  phone       text check (phone is null or length(phone) <= 30),
  wanted      text not null check (wanted in ('housekeeping','admin')),
  note        text check (note is null or length(note) <= 300),
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);
alter table public.access_requests enable row level security;
alter table public.access_requests force row level security;
drop policy if exists access_requests_read on public.access_requests;
create policy access_requests_read on public.access_requests for select to authenticated
  using (user_id = auth.uid() or private.is_owner(property_id));
revoke all on public.access_requests from public, anon, authenticated;
grant select on public.access_requests to authenticated;

create or replace function public.request_access(p_full_name text, p_phone text, p_wanted text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); prop uuid := private.primary_property(); rid uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if prop is null then raise exception 'no property yet' using errcode = 'P0002'; end if;
  if exists (select 1 from public.memberships where user_id = uid) then raise exception 'already a member' using errcode = 'P0001'; end if;
  if p_wanted not in ('housekeeping','admin') then raise exception 'invalid role' using errcode = '22023'; end if;
  if coalesce(btrim(p_full_name), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  insert into public.access_requests(property_id, user_id, full_name, phone, wanted, note)
  values (prop, uid, btrim(p_full_name), nullif(btrim(p_phone), ''), p_wanted, nullif(btrim(p_note), ''))
  on conflict (user_id) do update
    set full_name = excluded.full_name, phone = excluded.phone, wanted = excluded.wanted, note = excluded.note,
        status = 'pending', decided_by = null, decided_at = null, created_at = now()
    where public.access_requests.status <> 'approved'
  returning id into rid;
  if rid is null then raise exception 'already approved' using errcode = 'P0001'; end if;
  perform private.audit(prop, 'request_access', 'access_requests', rid::text, null, jsonb_build_object('wanted', p_wanted));
  return rid;
end $$;

-- Owner decides. Approving adds the person as Admin (with the chosen permission flags) or Staff/Housekeeping.
create or replace function public.decide_access_request(p_id uuid, p_approve boolean, p_role public.member_role, p_permissions jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.access_requests;
begin
  select * into r from public.access_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(r.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'pending' then raise exception 'already decided' using errcode = 'P0001'; end if;
  if p_approve then
    if p_role is null or p_role = 'owner' then raise exception 'choose Admin or Staff' using errcode = '22023'; end if;
    insert into public.memberships(property_id, user_id, role, permissions)
    values (r.property_id, r.user_id, p_role,
            case when p_role = 'admin' then private.clean_permissions(coalesce(p_permissions, '{}'::jsonb)) else '{}'::jsonb end)
    on conflict do nothing;
  end if;
  update public.access_requests set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform private.audit(r.property_id, case when p_approve then 'approve_access' else 'reject_access' end,
                        'access_requests', p_id::text, null, jsonb_build_object('role', p_role));
end $$;

-- 4. Branding on the sign-in page (before anyone signs in) ----------------------------------------
-- Only the primary property's name and its logo / English logo / cover picture. Nothing else is exposed.
create or replace function public.brand_info()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', p.name,
           'images', coalesce((select jsonb_agg(i.slot) from public.property_images i
                               where i.property_id = p.id and i.slot in ('logo','logo_en','cover')), '[]'::jsonb))
  from public.properties p where p.id = private.primary_property()
$$;

create or replace function public.brand_image(p_slot text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare f record;
begin
  if p_slot not in ('logo','logo_en','cover') then raise exception 'not found' using errcode = 'P0002'; end if;
  select s.id, s.mime, s.data_enc into f
  from public.property_images i join public.secure_files s on s.id = i.file_id
  where i.property_id = private.primary_property() and i.slot = p_slot and i.room_id is null
  limit 1;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', f.id, 'mime', f.mime,
                            'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

revoke all on function private.primary_property() from public, anon, authenticated;
revoke all on function public.can_create_property() from public, anon;
revoke all on function public.request_access(text, text, text, text) from public, anon;
revoke all on function public.decide_access_request(uuid, boolean, public.member_role, jsonb) from public, anon;
revoke all on function public.brand_info() from public;
revoke all on function public.brand_image(text) from public;
grant execute on function public.can_create_property() to authenticated;
grant execute on function public.request_access(text, text, text, text) to authenticated;
grant execute on function public.decide_access_request(uuid, boolean, public.member_role, jsonb) to authenticated;
grant execute on function public.brand_info() to anon, authenticated;
grant execute on function public.brand_image(text) to anon, authenticated;

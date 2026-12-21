-- =====================================================================
-- HostFlow · LINE: send bills and reminders to monthly tenants (2026-12-21)
--   * A tenant links their LINE from their own private bill page: they get a one-time code (30 min)
--     and send it to the property's LINE Official Account. The webhook (signature checked) claims it.
--   * Staff with finance_edit queue a bill / reminder; the server pushes it and records the result.
--   * Never twice the same kind for the same bill on the same day. Every send is logged.
--   * The app only really sends when it runs in production with LINE sending switched on;
--     otherwise each send is recorded as 'simulated' (no message leaves).
-- Costs: LINE OA free plan (300 pushed messages a month). Nothing here changes bills or money.
-- =====================================================================

create table public.line_contacts (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  lease_id     uuid not null,
  line_user_id text not null check (line_user_id ~ '^U[0-9a-f]{32}$'),
  linked_at    timestamptz not null default now(),
  unlinked_at  timestamptz,
  unlink_reason text,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade
);
create unique index line_contacts_one_live on public.line_contacts (lease_id) where unlinked_at is null;
create index on public.line_contacts (line_user_id) where unlinked_at is null;

create table public.line_link_codes (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  lease_id    uuid not null,
  code_hash   bytea not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade
);

create table public.line_messages (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  lease_id    uuid not null,
  invoice_id  uuid not null,
  kind        text not null check (kind in ('bill','reminder')),
  sent_on     date not null,
  status      text not null default 'pending' check (status in ('pending','sent','simulated','failed')),
  error       text check (error is null or length(error) <= 300),
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, invoice_id) references public.invoices(property_id, id)
);
-- the same bill never gets the same kind of message twice on one day (a failed try can be repeated)
create unique index line_messages_once_a_day on public.line_messages (invoice_id, kind, sent_on) where status <> 'failed';

alter table public.line_contacts enable row level security;   alter table public.line_contacts force row level security;
alter table public.line_link_codes enable row level security; alter table public.line_link_codes force row level security;
alter table public.line_messages enable row level security;   alter table public.line_messages force row level security;
create policy line_contacts_read on public.line_contacts for select to authenticated using (private.can(property_id, 'finance_view'));
create policy line_messages_read on public.line_messages for select to authenticated using (private.can(property_id, 'finance_view'));
revoke all on public.line_contacts, public.line_link_codes, public.line_messages from anon, authenticated;
grant select on public.line_contacts, public.line_messages to authenticated;

create trigger audit_line_contacts after insert or update or delete on public.line_contacts for each row execute function private.audit_row();

-- Tenant (anon, with their private bill token): get a one-time code to send to the LINE OA.
create or replace function public.line_link_code(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; code text;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  if (select count(*) from public.line_link_codes where lease_id = b.lease_id and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too many codes, please try later' using errcode = 'P0001'; end if;
  code := 'HF-' || upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 8));
  insert into public.line_link_codes(property_id, lease_id, code_hash, expires_at)
  values (b.property_id, b.lease_id, private.token_hash(code), now() + interval '30 minutes');
  return jsonb_build_object('ok', true, 'code', code);
end $$;

-- Tenant (anon): is this lease linked to LINE?
create or replace function public.line_status(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'linked', exists (select 1 from public.line_contacts where lease_id = b.lease_id and unlinked_at is null));
end $$;

-- Webhook (server, after checking LINE's signature): claim a code for a LINE user. Returns the room only.
create or replace function public.line_link_claim(p_code text, p_user text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c record; room text;
begin
  if coalesce(p_code, '') !~ '^HF-[0-9A-F]{8}$' or coalesce(p_user, '') !~ '^U[0-9a-f]{32}$' then return jsonb_build_object('ok', false); end if;
  select * into c from public.line_link_codes where code_hash = private.token_hash(p_code) for update;
  if not found or c.used_at is not null or c.expires_at < now() then return jsonb_build_object('ok', false); end if;
  update public.line_link_codes set used_at = now() where id = c.id;
  update public.line_contacts set unlinked_at = now(), unlink_reason = 'relinked' where lease_id = c.lease_id and unlinked_at is null;
  insert into public.line_contacts(property_id, lease_id, line_user_id) values (c.property_id, c.lease_id, p_user);
  select r.code into room from public.leases l join public.rooms r on r.id = l.room_id where l.id = c.lease_id;
  perform private.notify(c.property_id, 'finance_view', 'line_linked', jsonb_build_object('room', room));
  return jsonb_build_object('ok', true, 'room', room);
end $$;

-- Webhook: the user blocked / removed the OA. Stop sending to them.
create or replace function public.line_unfollow(p_user text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_user, '') !~ '^U[0-9a-f]{32}$' then return; end if;
  update public.line_contacts set unlinked_at = now(), unlink_reason = 'unfollowed' where line_user_id = p_user and unlinked_at is null;
end $$;

-- Staff: unlink a tenant's LINE.
create or replace function public.line_unlink(p_lease uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.line_contacts set unlinked_at = now(), unlink_reason = 'staff' where lease_id = l.id and unlinked_at is null;
end $$;

-- Staff: reserve one send. Returns what the message needs, or why it can't be sent.
create or replace function public.line_queue(p_invoice uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare i record; c record; mid uuid; today date; bal numeric; room text;
begin
  if p_kind not in ('bill','reminder') then raise exception 'invalid kind' using errcode = 'P0001'; end if;
  select * into i from public.invoices where id = p_invoice;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.kind <> 'monthly' or i.lease_id is null or i.status not in ('issued','partial') then return jsonb_build_object('ok', false, 'why', 'not_open'); end if;
  bal := round(i.total - i.paid, 2);
  if bal <= 0 then return jsonb_build_object('ok', false, 'why', 'paid'); end if;
  select * into c from public.line_contacts where lease_id = i.lease_id and unlinked_at is null;
  if not found then return jsonb_build_object('ok', false, 'why', 'not_linked'); end if;
  today := private.today_at(i.property_id);
  begin
    insert into public.line_messages(property_id, lease_id, invoice_id, kind, sent_on) values (i.property_id, i.lease_id, i.id, p_kind, today)
    returning id into mid;
  exception when unique_violation then return jsonb_build_object('ok', false, 'why', 'already_today'); end;
  select r.code into room from public.leases l join public.rooms r on r.id = l.room_id where l.id = i.lease_id;
  return jsonb_build_object('ok', true, 'message_id', mid, 'to', c.line_user_id, 'lease_id', i.lease_id, 'room', room,
    'invoice_no', i.invoice_no, 'period_month', i.period_month, 'due_date', i.due_date, 'balance', bal,
    'property', (select name from public.properties where id = i.property_id));
end $$;

-- Staff: record how the send went.
create or replace function public.line_done(p_message uuid, p_status text, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare m record;
begin
  if p_status not in ('sent','simulated','failed') then raise exception 'invalid status' using errcode = 'P0001'; end if;
  select * into m from public.line_messages where id = p_message for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(m.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if m.status <> 'pending' then raise exception 'already finished' using errcode = 'P0001'; end if;
  update public.line_messages set status = p_status, error = left(p_error, 300), finished_at = now() where id = m.id;
  perform private.audit(m.property_id, 'line_' || m.kind, 'invoices', m.invoice_id::text, null, jsonb_build_object('status', p_status));
end $$;

revoke all on function public.line_link_code(text), public.line_status(text), public.line_link_claim(text, text), public.line_unfollow(text),
  public.line_unlink(uuid), public.line_queue(uuid, text), public.line_done(uuid, text, text) from public;
grant execute on function public.line_link_code(text), public.line_status(text), public.line_link_claim(text, text), public.line_unfollow(text) to anon, authenticated;
grant execute on function public.line_unlink(uuid), public.line_queue(uuid, text), public.line_done(uuid, text, text) to authenticated;

-- Tenant accounts: a monthly tenant signs in and sees only their own lease (bills, slips, receipts, repairs).
-- A tenant is NOT a team member: no row in memberships, so every table policy keeps them out.
-- They reach their own data only through the security-definer functions below, which resolve the lease from auth.uid().
-- The bill-link functions are split into a lease-based core so the link page and the account page share one code path.
-- No existing row is changed or deleted.

-- 1. Requests can now ask to be a tenant (with the room they live in) -------------------------------------
alter table public.access_requests drop constraint if exists access_requests_wanted_check;
alter table public.access_requests add constraint access_requests_wanted_check check (wanted in ('housekeeping','admin','tenant'));
alter table public.access_requests add column if not exists room_code text check (room_code is null or length(room_code) <= 20);
alter table public.access_requests add column if not exists lease_id uuid;

-- 2. The link between an account and a lease ---------------------------------------------------------------
create table if not exists public.tenant_accounts (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  property_id uuid not null,
  lease_id    uuid not null,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz,
  revoked_by  uuid,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade
);
create index if not exists tenant_accounts_lease on public.tenant_accounts (lease_id);
alter table public.tenant_accounts enable row level security;
alter table public.tenant_accounts force row level security;
drop policy if exists tenant_accounts_read on public.tenant_accounts;
create policy tenant_accounts_read on public.tenant_accounts for select to authenticated
  using (user_id = auth.uid() or private.is_owner(property_id));
revoke all on public.tenant_accounts from public, anon, authenticated;
grant select on public.tenant_accounts to authenticated;

-- The signed-in tenant's lease, or null. Access ends when the owner revokes it.
create or replace function private.tenant_lease()
returns uuid language sql stable security definer set search_path = '' as $$
  select lease_id from public.tenant_accounts where user_id = auth.uid() and revoked_at is null
$$;

-- 3. Asking: same request_access, now also for tenants (room number helps the owner find the lease) ---------
drop function if exists public.request_access(text, text, text, text);
create or replace function public.request_access(p_full_name text, p_phone text, p_wanted text, p_note text, p_room text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); prop uuid := private.primary_property(); rid uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if prop is null then raise exception 'no property yet' using errcode = 'P0002'; end if;
  if exists (select 1 from public.memberships where user_id = uid) then raise exception 'already a member' using errcode = 'P0001'; end if;
  if exists (select 1 from public.tenant_accounts where user_id = uid and revoked_at is null) then raise exception 'already a member' using errcode = 'P0001'; end if;
  if p_wanted not in ('housekeeping','admin','tenant') then raise exception 'invalid role' using errcode = '22023'; end if;
  if coalesce(btrim(p_full_name), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  if p_wanted = 'tenant' and coalesce(btrim(p_room), '') = '' then raise exception 'room is required' using errcode = '22023'; end if;
  insert into public.access_requests(property_id, user_id, full_name, phone, wanted, note, room_code)
  values (prop, uid, btrim(p_full_name), nullif(btrim(p_phone), ''), p_wanted, nullif(btrim(p_note), ''),
          case when p_wanted = 'tenant' then left(btrim(p_room), 20) end)
  on conflict (user_id) do update
    set full_name = excluded.full_name, phone = excluded.phone, wanted = excluded.wanted, note = excluded.note,
        room_code = excluded.room_code, lease_id = null,
        status = 'pending', decided_by = null, decided_at = null, created_at = now()
    where public.access_requests.status <> 'approved'
       or not exists (select 1 from public.memberships m where m.user_id = uid)
      and not exists (select 1 from public.tenant_accounts t where t.user_id = uid and t.revoked_at is null)
  returning id into rid;
  if rid is null then raise exception 'already approved' using errcode = 'P0001'; end if;
  perform private.audit(prop, 'request_access', 'access_requests', rid::text, null, jsonb_build_object('wanted', p_wanted));
  return rid;
end $$;

-- Owner approves a tenant request by choosing the existing lease it belongs to (active or under notice).
create or replace function public.decide_tenant_request(p_id uuid, p_approve boolean, p_lease uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.access_requests; l record;
begin
  select * into r from public.access_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(r.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'pending' then raise exception 'already decided' using errcode = 'P0001'; end if;
  if r.wanted <> 'tenant' then raise exception 'not a tenant request' using errcode = '22023'; end if;
  if p_approve then
    select * into l from public.leases where id = p_lease and property_id = r.property_id and status in ('active','notice');
    if not found then raise exception 'choose the tenant''s current lease' using errcode = 'P0001'; end if;
    insert into public.tenant_accounts(user_id, property_id, lease_id, created_by)
    values (r.user_id, r.property_id, l.id, auth.uid())
    on conflict (user_id) do update set property_id = excluded.property_id, lease_id = excluded.lease_id,
      created_by = excluded.created_by, created_at = now(), revoked_at = null, revoked_by = null;
  end if;
  update public.access_requests set status = case when p_approve then 'approved' else 'rejected' end,
         lease_id = case when p_approve then p_lease end, decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform private.audit(r.property_id, case when p_approve then 'approve_tenant' else 'reject_access' end,
                        'access_requests', p_id::text, null, jsonb_build_object('lease_id', case when p_approve then p_lease end));
end $$;

-- The generic decide function must not turn a tenant request into a team member.
create or replace function public.decide_access_request(p_id uuid, p_approve boolean, p_role public.member_role, p_permissions jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.access_requests;
begin
  select * into r from public.access_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(r.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'pending' then raise exception 'already decided' using errcode = 'P0001'; end if;
  if r.wanted = 'tenant' and p_approve then raise exception 'not a tenant request' using errcode = '22023'; end if;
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

create or replace function public.revoke_tenant_account(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.tenant_accounts;
begin
  select * into t from public.tenant_accounts where user_id = p_user for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(t.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.tenant_accounts set revoked_at = coalesce(revoked_at, now()), revoked_by = auth.uid() where user_id = p_user;
  perform private.audit(t.property_id, 'revoke_tenant', 'tenant_accounts', p_user::text, null, jsonb_build_object('lease_id', t.lease_id));
end $$;

-- Owner's list: open leases with room and primary tenant name, to pick from when approving.
create or replace function public.tenant_lease_choices(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('lease_id', l.id, 'room', rm.code,
            'name', (select g.full_name from public.lease_occupants o join public.guests g on g.id = o.guest_id
                      where o.lease_id = l.id order by o.is_primary desc limit 1)) order by rm.code)
    from public.leases l join public.rooms rm on rm.id = l.room_id
   where l.property_id = p_property and l.status in ('active','notice')), '[]'::jsonb);
end $$;

-- 4. Lease-based cores (bodies unchanged from the link versions) -------------------------------------------
create or replace function private.bill_view(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; prop uuid;
begin
  select property_id into prop from public.leases where id = p_lease;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', rm.code, 'pay_to', p.pay_to, 'note', p.bill_note,
    'promptpay', case when p.promptpay_confirmed_at is not null and p.promptpay_id is not null
                      then jsonb_build_object('id', p.promptpay_id, 'name', p.promptpay_name) end,
    'bills', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'number', i.invoice_no, 'period_month', i.period_month,
                'issue_date', i.issue_date, 'due_date', i.due_date, 'status', i.status, 'total', i.total, 'paid', i.paid,
                'balance', i.total - i.paid, 'lines', i.snapshot->'lines') order by i.period_month desc nulls last, i.issue_date desc)
              from public.invoices i where i.lease_id = p_lease and i.status in ('issued','partial','paid')
                and i.issue_date > private.today_at(prop) - 370), '[]'::jsonb),
    'slips', coalesce((select jsonb_agg(jsonb_build_object('amount', s.amount, 'transfer_date', s.transfer_date, 'status', s.status,
                'reject_reason', s.reject_reason, 'submitted_at', s.submitted_at) order by s.submitted_at desc)
              from public.payment_slips s where s.lease_id = p_lease and s.submitted_at > now() - interval '120 days'), '[]'::jsonb))
    into v
    from public.leases l join public.properties p on p.id = l.property_id join public.rooms rm on rm.id = l.room_id
   where l.id = p_lease;
  return v;
end $$;

-- p: {invoice_id?, amount, transfer_date, note?, file_b64, file_mime}. The caller has locked the link / account row.
-- Fix: a slip without a chosen bill no longer fails on the unassigned bill record.
create or replace function private.slip_submit(p_lease uuid, p_link uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare prop uuid; amt numeric; d date; inv record; inv_id uuid; fid uuid; sha bytea; flags text[] := '{}'; sid uuid; today date;
begin
  select property_id into prop from public.leases where id = p_lease;
  today := private.today_at(prop);
  if (select count(*) from public.payment_slips where lease_id = p_lease and status = 'pending') >= 5 then
    raise exception 'too many slips waiting for review' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'transfer_date')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null or d > today or d < today - 120 then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if coalesce(p->>'file_b64', '') = '' then raise exception 'please attach the slip' using errcode = 'P0001'; end if;
  if p->>'invoice_id' is not null then
    select * into inv from public.invoices where id = private.try_uuid(p->>'invoice_id') and lease_id = p_lease and status in ('issued','partial');
    if not found then raise exception 'invoice not payable' using errcode = 'P0001'; end if;
    if amt <> inv.total - inv.paid then flags := flags || 'amount_mismatch'::text; end if;
    inv_id := inv.id;
  end if;
  begin sha := extensions.digest(decode(p->>'file_b64', 'base64'), 'sha256');
  exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if exists (select 1 from public.payment_slips where property_id = prop and file_sha256 = sha and status <> 'rejected') then
    raise exception 'this slip was already sent' using errcode = 'P0001'; end if;
  if exists (select 1 from public.payment_slips where lease_id = p_lease and amount = amt and transfer_date = d and status <> 'rejected') then
    flags := flags || 'duplicate_amount_date'::text; end if;
  fid := private.store_file(prop, 'slip', p->>'file_mime', p->>'file_b64', null);
  insert into public.payment_slips(property_id, lease_id, invoice_id, link_id, amount, transfer_date, note, file_id, file_sha256, flags)
  values (prop, p_lease, inv_id, p_link, amt, d, nullif(left(btrim(p->>'note'), 300), ''), fid, sha, flags)
  returning id into sid;
  perform private.notify(prop, 'finance_edit', 'slip_submitted', jsonb_build_object('slip_id', sid, 'amount', amt));
  return jsonb_build_object('ok', true, 'flags', flags);
end $$;

create or replace function private.portal_view(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; today date; prop uuid;
begin
  select property_id into prop from public.leases where id = p_lease;
  today := private.today_at(prop);
  select jsonb_build_object('ok', true,
    'contract', jsonb_build_object('start_date', l.start_date, 'end_date', l.end_date, 'move_out_date', l.move_out_date,
                  'monthly_rent', l.monthly_rent, 'deposit', l.deposit_amount, 'due_day', l.due_day, 'status', l.status),
    'announcements', coalesce((select jsonb_agg(jsonb_build_object('title', a.title, 'body', a.body, 'starts_on', a.starts_on) order by a.starts_on desc)
                  from public.announcements a where a.property_id = prop and a.published
                    and a.starts_on <= today and (a.ends_on is null or a.ends_on >= today)), '[]'::jsonb),
    'parcels', coalesce((select jsonb_agg(jsonb_build_object('arrived_at', x.arrived_at, 'carrier', x.carrier) order by x.arrived_at desc)
                  from public.parcels x where x.room_id = l.room_id and x.picked_up_at is null
                    and (x.lease_id is null or x.lease_id = l.id) and x.arrived_at > now() - interval '60 days'), '[]'::jsonb),
    'repairs', coalesce((select jsonb_agg(jsonb_build_object('title', m.title, 'status', m.status, 'created_at', m.created_at) order by m.created_at desc)
                  from public.maintenance_requests m where m.lease_id = l.id and m.created_at > now() - interval '180 days'), '[]'::jsonb))
    into v from public.leases l where l.id = p_lease;
  return v;
end $$;

create or replace function private.portal_repair_for(p_lease uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l record; fid uuid;
begin
  select * into l from public.leases where id = p_lease;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where lease_id = l.id and status in ('new','in_progress')) >= 5 then
    raise exception 'too many open repair requests' using errcode = 'P0001'; end if;
  fid := private.store_file(l.property_id, 'repair_photo', p->>'photo_mime', p->>'photo_b64', null);
  insert into public.maintenance_requests(property_id, room_id, lease_id, source, title, detail, photo_file_id, created_by)
  values (l.property_id, l.room_id, l.id, 'tenant', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), fid, auth.uid());
  perform private.notify(l.property_id, 'settings', 'repair_reported', jsonb_build_object('source', 'tenant'));
  return jsonb_build_object('ok', true);
end $$;

-- 5. The link versions now call the cores (same answers as before) ------------------------------------------
create or replace function public.bill_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  update public.bill_links set opened_at = coalesce(opened_at, now()) where id = b.id;
  return private.bill_view(b.lease_id);
end $$;

create or replace function public.bill_submit_slip(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now()
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  return private.slip_submit(b.lease_id, b.id, p);
end $$;

create or replace function public.portal_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  return private.portal_view(b.lease_id);
end $$;

-- created_by stays null for the link version, as before (the link has no account).
create or replace function public.portal_repair(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; l record; fid uuid;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now()
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  select * into l from public.leases where id = b.lease_id;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where lease_id = l.id and status in ('new','in_progress')) >= 5 then
    raise exception 'too many open repair requests' using errcode = 'P0001'; end if;
  fid := private.store_file(b.property_id, 'repair_photo', p->>'photo_mime', p->>'photo_b64', null);
  insert into public.maintenance_requests(property_id, room_id, lease_id, source, title, detail, photo_file_id, created_by)
  values (b.property_id, l.room_id, l.id, 'tenant', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), fid, null);
  perform private.notify(b.property_id, 'settings', 'repair_reported', jsonb_build_object('source', 'tenant'));
  return jsonb_build_object('ok', true);
end $$;

-- 6. The account versions -------------------------------------------------------------------------------------
create or replace function public.tenant_home()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lid uuid := private.tenant_lease();
begin
  if lid is null then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'bill', private.bill_view(lid), 'portal', private.portal_view(lid),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'issued_at', r.issued_at,
                    'amount', p.amount, 'kind', p.kind) order by r.issued_at desc)
              from public.receipts r join public.payments p on p.id = r.payment_id
             where p.lease_id = lid and r.voided_at is null and p.voided_at is null
               and r.issued_at > now() - interval '400 days'), '[]'::jsonb));
end $$;

create or replace function public.tenant_submit_slip(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lid uuid;
begin
  select lease_id into lid from public.tenant_accounts where user_id = auth.uid() and revoked_at is null for update;
  if lid is null then return jsonb_build_object('ok', false); end if;
  return private.slip_submit(lid, null, p);
end $$;

create or replace function public.tenant_repair(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lid uuid;
begin
  select lease_id into lid from public.tenant_accounts where user_id = auth.uid() and revoked_at is null for update;
  if lid is null then return jsonb_build_object('ok', false); end if;
  return private.portal_repair_for(lid, p);
end $$;

-- One receipt of the tenant's own lease (the frozen snapshot only).
create or replace function public.tenant_receipt(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'number', r.number, 'snapshot', r.snapshot, 'voided_at', r.voided_at, 'void_reason', r.void_reason)
    from public.receipts r join public.payments p on p.id = r.payment_id
   where r.id = p_id and p.lease_id = private.tenant_lease()
$$;

-- 7. Grants ------------------------------------------------------------------------------------------------
revoke all on function private.tenant_lease(), private.bill_view(uuid), private.slip_submit(uuid, uuid, jsonb),
  private.portal_view(uuid), private.portal_repair_for(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.request_access(text, text, text, text, text), public.decide_tenant_request(uuid, boolean, uuid),
  public.decide_access_request(uuid, boolean, public.member_role, jsonb), public.revoke_tenant_account(uuid),
  public.tenant_lease_choices(uuid), public.tenant_home(), public.tenant_submit_slip(jsonb), public.tenant_repair(jsonb),
  public.tenant_receipt(uuid) from public, anon;
grant execute on function public.request_access(text, text, text, text, text), public.decide_tenant_request(uuid, boolean, uuid),
  public.decide_access_request(uuid, boolean, public.member_role, jsonb), public.revoke_tenant_account(uuid),
  public.tenant_lease_choices(uuid), public.tenant_home(), public.tenant_submit_slip(jsonb), public.tenant_repair(jsonb),
  public.tenant_receipt(uuid) to authenticated;
revoke all on function public.bill_open(text), public.bill_submit_slip(text, jsonb), public.portal_open(text), public.portal_repair(text, jsonb) from public;
grant execute on function public.bill_open(text), public.bill_submit_slip(text, jsonb), public.portal_open(text), public.portal_repair(text, jsonb) to anon, authenticated;

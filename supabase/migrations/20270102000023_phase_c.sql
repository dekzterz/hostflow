-- =====================================================================
-- HostFlow · Phase C · daily building work + tenant page (2026-12-21)
--   * Repairs (photo, status, cost -> expense in category 'repair')
--   * Parcels (log, tenant sees "waiting", mark picked up)
--   * Announcements (shown on the tenant page while active)
--   * Tenant page: opened only with the tenant's private bill link (the token is the proof of who they are)
--   * Room door QR: a public code per room. It shows ONLY the property name and room number and lets
--     anyone report a repair (rate limited). No name, amount, contract or code is ever shown from it.
-- Costs: 0 baht (the owner prints the QR stickers).
-- Nothing here changes bills, money rules or existing data.
-- =====================================================================

-- 1. Private photo kind for repairs ------------------------------------
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check
  check (kind in ('slip','id_photo','contract','meter_photo','brand_image','repair_photo'));

create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    when 'meter_photo' then private.is_member(f.property_id)
                    when 'brand_image' then private.is_member(f.property_id)
                    when 'repair_photo' then private.is_member(f.property_id)
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  if f.kind <> 'brand_image' then
    perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  end if;
  return jsonb_build_object('mime', f.mime, 'kind', f.kind,
                            'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- 2. Tables ------------------------------------------------------------
create table public.maintenance_requests (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  room_id        uuid,
  lease_id       uuid,
  source         text not null check (source in ('staff','tenant','door')),
  title          text not null check (length(btrim(title)) between 1 and 120),
  detail         text check (detail is null or length(detail) <= 1000),
  status         text not null default 'new' check (status in ('new','in_progress','done','cancelled')),
  photo_file_id  uuid,
  cost           numeric(12,2) check (cost is null or cost > 0),
  expense_txn_id uuid,
  staff_note     text check (staff_note is null or length(staff_note) <= 500),
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  resolved_at    timestamptz,
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, photo_file_id) references public.secure_files(property_id, id)
);
create index on public.maintenance_requests (property_id, status, created_at desc);

create table public.parcels (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  room_id      uuid not null,
  lease_id     uuid,
  carrier      text check (carrier is null or length(carrier) <= 60),
  note         text check (note is null or length(note) <= 200),
  arrived_at   timestamptz not null default now(),
  picked_up_at timestamptz,
  created_by   uuid default auth.uid(),
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, lease_id) references public.leases(property_id, id)
);
create index on public.parcels (property_id, picked_up_at, arrived_at desc);

create table public.announcements (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  title       text not null check (length(btrim(title)) between 1 and 120),
  body        text not null check (length(btrim(body)) between 1 and 2000),
  starts_on   date not null,
  ends_on     date,
  published   boolean not null default true,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on)
);
create index on public.announcements (property_id, published, starts_on desc);

alter table public.rooms add column if not exists door_code text;
create unique index if not exists rooms_door_code_key on public.rooms (door_code) where door_code is not null;

-- RLS: read through policies, write only through the functions below
alter table public.maintenance_requests enable row level security;
alter table public.maintenance_requests force row level security;
alter table public.parcels enable row level security;
alter table public.parcels force row level security;
alter table public.announcements enable row level security;
alter table public.announcements force row level security;
create policy mr_read on public.maintenance_requests for select to authenticated using (private.is_member(property_id));
create policy parcels_read on public.parcels for select to authenticated using (private.is_member(property_id));
create policy ann_read on public.announcements for select to authenticated using (private.is_member(property_id));
revoke insert, update, delete on public.maintenance_requests, public.parcels, public.announcements from authenticated, anon;
revoke all on public.maintenance_requests, public.parcels, public.announcements from anon;
grant select on public.maintenance_requests, public.parcels, public.announcements to authenticated;

create trigger audit_maintenance_requests after insert or update or delete on public.maintenance_requests
  for each row execute function private.audit_row();
create trigger audit_parcels after insert or update or delete on public.parcels
  for each row execute function private.audit_row();
create trigger audit_announcements after insert or update or delete on public.announcements
  for each row execute function private.audit_row();

-- helper: the lease living in a room now (active / notice)
create or replace function private.current_lease(p_room uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from public.leases where room_id = p_room and status in ('active','notice') order by start_date desc limit 1
$$;

-- 3. Staff: repairs ------------------------------------------------------
-- p: {room_id?, title, detail?, photo_b64?, photo_mime?}
create or replace function public.repair_create(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rid uuid := private.try_uuid(nullif(p->>'room_id','')); fid uuid; mid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if rid is not null and not exists (select 1 from public.rooms where id = rid and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  fid := private.store_file(p_property, 'repair_photo', p->>'photo_mime', p->>'photo_b64', null);
  insert into public.maintenance_requests(property_id, room_id, lease_id, source, title, detail, photo_file_id)
  values (p_property, rid, case when rid is not null then private.current_lease(rid) end, 'staff',
          left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), fid)
  returning id into mid;
  return mid;
end $$;

-- p: {status?, staff_note?}
create or replace function public.repair_update(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare m record; st text := nullif(p->>'status','');
begin
  select * into m from public.maintenance_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(m.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if st is not null and st not in ('new','in_progress','done','cancelled') then raise exception 'invalid status' using errcode = 'P0001'; end if;
  update public.maintenance_requests set
    status = coalesce(st, status),
    staff_note = case when p ? 'staff_note' then nullif(left(btrim(p->>'staff_note'), 500), '') else staff_note end,
    resolved_at = case when coalesce(st, status) in ('done','cancelled') then coalesce(resolved_at, now()) else null end,
    updated_at = now()
  where id = m.id;
end $$;

-- Record the repair cost as an expense (category 'repair', same room). Once per request unless that expense was voided.
create or replace function public.repair_cost(p_id uuid, p_amount numeric, p_date date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare m record; tid uuid;
begin
  select * into m from public.maintenance_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(m.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if m.expense_txn_id is not null and exists (select 1 from public.transactions where id = m.expense_txn_id and voided_at is null) then
    raise exception 'repair cost already recorded' using errcode = 'P0001'; end if;
  tid := public.record_expense(m.property_id, jsonb_build_object('category', 'repair', 'amount', p_amount, 'occurred_on', p_date,
           'note', left('งานซ่อม: ' || m.title, 200), 'idempotency_key', gen_random_uuid(), 'room_id', m.room_id));
  update public.maintenance_requests set cost = p_amount, expense_txn_id = tid, updated_at = now() where id = m.id;
  return tid;
end $$;

-- 4. Staff: parcels ------------------------------------------------------
create or replace function public.parcel_add(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rid uuid := private.try_uuid(p->>'room_id'); pid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if rid is null or not exists (select 1 from public.rooms where id = rid and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  insert into public.parcels(property_id, room_id, lease_id, carrier, note)
  values (p_property, rid, private.current_lease(rid), nullif(left(btrim(p->>'carrier'), 60), ''), nullif(left(btrim(p->>'note'), 200), ''))
  returning id into pid;
  return pid;
end $$;

create or replace function public.parcel_pickup(p_id uuid, p_undo boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare x record;
begin
  select * into x from public.parcels where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(x.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.parcels set picked_up_at = case when p_undo then null else coalesce(picked_up_at, now()) end where id = x.id;
end $$;

-- 5. Staff: announcements (settings permission) -------------------------
-- p: {id?, title, body, starts_on, ends_on?, published}
create or replace function public.announcement_save(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare aid uuid := private.try_uuid(nullif(p->>'id','')); s date; e date;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin s := coalesce(nullif(p->>'starts_on','')::date, private.today_at(p_property)); e := nullif(p->>'ends_on','')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if e is not null and e < s then raise exception 'end date is before start date' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p->>'title',''))) = 0 or length(btrim(coalesce(p->>'body',''))) = 0 then
    raise exception 'title and message are required' using errcode = 'P0001'; end if;
  if aid is null then
    insert into public.announcements(property_id, title, body, starts_on, ends_on, published)
    values (p_property, left(btrim(p->>'title'), 120), left(btrim(p->>'body'), 2000), s, e, coalesce((p->>'published')::boolean, true))
    returning id into aid;
  else
    update public.announcements set title = left(btrim(p->>'title'), 120), body = left(btrim(p->>'body'), 2000), starts_on = s, ends_on = e,
      published = coalesce((p->>'published')::boolean, published)
    where id = aid and property_id = p_property;
    if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  end if;
  return aid;
end $$;

-- 6. Door QR codes -------------------------------------------------------
-- Give every monthly room a door code (keeps existing ones). p_room + p_rotate: make a new code for one room
-- (the old sticker stops working at once).
create or replace function public.door_codes(p_property uuid, p_room uuid default null, p_rotate boolean default false)
returns int language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  for r in select id, door_code from public.rooms where property_id = p_property
             and (p_room is null or id = p_room) and rental_mode in ('monthly','flex') and status <> 'inactive' loop
    if r.door_code is null or (p_rotate and p_room is not null) then
      update public.rooms set door_code = upper(encode(extensions.gen_random_bytes(6), 'hex')) where id = r.id;
      n := n + 1;
    end if;
  end loop;
  perform private.audit(p_property, 'door_codes', 'rooms', coalesce(p_room::text, 'all'), null, jsonb_build_object('changed', n, 'rotate', p_rotate));
  return n;
end $$;

-- Public (anon). Shows ONLY the property name and the room number.
create or replace function public.door_open(p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if coalesce(p_code, '') !~ '^[0-9A-F]{12}$' then return jsonb_build_object('ok', false); end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', r.code) into v
    from public.rooms r join public.properties p on p.id = r.property_id where r.door_code = p_code;
  return coalesce(v, jsonb_build_object('ok', false));
end $$;

-- Public (anon) repair report from the door QR. Not verified, so it is marked 'door' and rate limited.
-- p: {title, detail?}
create or replace function public.door_repair(p_code text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if coalesce(p_code, '') !~ '^[0-9A-F]{12}$' then return jsonb_build_object('ok', false); end if;
  select * into r from public.rooms where door_code = p_code for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where room_id = r.id and source = 'door' and created_at > now() - interval '24 hours') >= 3
     or (select count(*) from public.maintenance_requests where property_id = r.property_id and source = 'door' and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'too many reports, please try later' using errcode = 'P0001'; end if;
  insert into public.maintenance_requests(property_id, room_id, source, title, detail, created_by)
  values (r.property_id, r.id, 'door', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), null);
  perform private.notify(r.property_id, 'settings', 'repair_reported', jsonb_build_object('room', r.code, 'source', 'door'));
  return jsonb_build_object('ok', true);
end $$;

-- 7. Tenant page (the private bill link token) ---------------------------
create or replace function public.portal_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; v jsonb; today date;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  today := private.today_at(b.property_id);
  select jsonb_build_object('ok', true,
    'contract', jsonb_build_object('start_date', l.start_date, 'end_date', l.end_date, 'move_out_date', l.move_out_date,
                  'monthly_rent', l.monthly_rent, 'deposit', l.deposit_amount, 'due_day', l.due_day, 'status', l.status),
    'announcements', coalesce((select jsonb_agg(jsonb_build_object('title', a.title, 'body', a.body, 'starts_on', a.starts_on) order by a.starts_on desc)
                  from public.announcements a where a.property_id = b.property_id and a.published
                    and a.starts_on <= today and (a.ends_on is null or a.ends_on >= today)), '[]'::jsonb),
    'parcels', coalesce((select jsonb_agg(jsonb_build_object('arrived_at', x.arrived_at, 'carrier', x.carrier) order by x.arrived_at desc)
                  from public.parcels x where x.room_id = l.room_id and x.picked_up_at is null
                    and (x.lease_id is null or x.lease_id = l.id) and x.arrived_at > now() - interval '60 days'), '[]'::jsonb),
    'repairs', coalesce((select jsonb_agg(jsonb_build_object('title', m.title, 'status', m.status, 'created_at', m.created_at) order by m.created_at desc)
                  from public.maintenance_requests m where m.lease_id = l.id and m.created_at > now() - interval '180 days'), '[]'::jsonb))
    into v from public.leases l where l.id = b.lease_id;
  return v;
end $$;

-- p: {title, detail?, photo_b64?, photo_mime?}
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

-- 8. Grants --------------------------------------------------------------
revoke all on function private.current_lease(uuid) from public, anon, authenticated;
revoke all on function public.repair_create(uuid, jsonb), public.repair_update(uuid, jsonb), public.repair_cost(uuid, numeric, date),
  public.parcel_add(uuid, jsonb), public.parcel_pickup(uuid, boolean), public.announcement_save(uuid, jsonb),
  public.door_codes(uuid, uuid, boolean), public.door_open(text), public.door_repair(text, jsonb),
  public.portal_open(text), public.portal_repair(text, jsonb) from public;
grant execute on function public.repair_create(uuid, jsonb), public.repair_update(uuid, jsonb), public.repair_cost(uuid, numeric, date),
  public.parcel_add(uuid, jsonb), public.parcel_pickup(uuid, boolean), public.announcement_save(uuid, jsonb),
  public.door_codes(uuid, uuid, boolean) to authenticated;
grant execute on function public.door_open(text), public.door_repair(text, jsonb), public.portal_open(text), public.portal_repair(text, jsonb)
  to anon, authenticated;

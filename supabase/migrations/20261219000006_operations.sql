-- HostFlow · Phase 1E · day-to-day work: stock counts, purchases with receipt photos,
-- Welcome Set preparation, housekeeping, lockers and bicycles.

alter table public.purchases add column if not exists photo_path text;   -- private Storage path, never public

-- ---------------------------------------------------------------------
-- Stock count in one step (create + confirm). Opening count only once, and only as the first ledger entry.
-- p_lines: [{item_id, qty}]
-- ---------------------------------------------------------------------
create or replace function public.submit_stock_count(p_property uuid, p_opening boolean, p_lines jsonb, p_note text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare cid uuid; l jsonb;
begin
  if not private.can(p_property, 'inventory_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_array_length(coalesce(p_lines, '[]')) = 0 then raise exception 'nothing counted' using errcode = '22023'; end if;
  if not p_opening and not exists (select 1 from public.stock_counts where property_id = p_property and is_opening and status = 'confirmed') then
    raise exception 'confirm the opening stock first' using errcode = 'P0001'; end if;
  insert into public.stock_counts(property_id, is_opening, counted_on, note)
  values (p_property, p_opening, (now() at time zone 'Asia/Bangkok')::date, nullif(btrim(p_note), '')) returning id into cid;
  for l in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from public.inventory_items where id = (l->>'item_id')::uuid and property_id = p_property) then
      raise exception 'item not found' using errcode = 'P0002'; end if;
    if (l->>'qty')::numeric < 0 then raise exception 'counted quantity cannot be negative' using errcode = '22023'; end if;
    insert into public.stock_count_lines(property_id, count_id, item_id, counted_qty)
    values (p_property, cid, (l->>'item_id')::uuid, round((l->>'qty')::numeric, 2));
  end loop;
  perform public.confirm_stock_count(cid);
  return cid;
end $$;

-- Attach the receipt photo path after upload (path must sit in this property's folder).
create or replace function public.set_purchase_photo(p_purchase uuid, p_path text)
returns void language plpgsql security definer set search_path = '' as $$
declare p record;
begin
  select * into p from public.purchases where id = p_purchase;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'inventory_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_path is null or split_part(p_path, '/', 1) <> p.property_id::text then raise exception 'invalid path' using errcode = '22023'; end if;
  update public.purchases set photo_path = p_path where id = p.id;
end $$;

-- ---------------------------------------------------------------------
-- Daily work board for every member (housekeeping included). No guest names, no prices.
-- ---------------------------------------------------------------------
create or replace function public.work_board(p_property uuid, p_from date, p_to date)
returns table (reservation_room_id uuid, reservation_id uuid, room_code text, check_in_date date, check_out_date date,
               guests_count int, status public.booking_status, early_check_in_time time, late_check_out_time time,
               expected_arrival_time time, luggage_storage boolean, bikes_requested int,
               preparation_id uuid, prepared_at timestamptz, cleaned_at timestamptz, locker_code text, needs jsonb)
language sql stable security definer set search_path = '' as $$
  select rr.id, r.id, rm.code, rr.check_in_date, rr.check_out_date, rr.guests_count, r.status,
         r.early_check_in_time, r.late_check_out_time, r.expected_arrival_time, r.luggage_storage, r.bikes_requested,
         w.id, w.prepared_at,
         (select t.completed_at from public.housekeeping_tasks t where t.reservation_room_id = rr.id and t.type = 'clean' and t.status = 'done'),
         (select l.code from public.locker_assignments la join public.lockers l on l.id = la.locker_id where la.reservation_id = r.id and la.active),
         coalesce(case when w.id is not null then
                    (select jsonb_agg(jsonb_build_object('item_id', e->>'item_id', 'qty', (e->>'qty')::numeric,
                             'name_th', i.name_th, 'name_en', i.name_en, 'unit_th', i.unit_th, 'unit_en', i.unit_en) order by i.name_th)
                       from jsonb_array_elements(w.snapshot) e join public.inventory_items i on i.id = (e->>'item_id')::uuid)
                  else
                    (select jsonb_agg(jsonb_build_object('item_id', n.item_id, 'qty', n.qty,
                             'name_th', i.name_th, 'name_en', i.name_en, 'unit_th', i.unit_th, 'unit_en', i.unit_en) order by i.name_th)
                       from public.welcome_needs n join public.inventory_items i on i.id = n.item_id
                      where n.reservation_room_id = rr.id and n.qty > 0) end, '[]'::jsonb)
  from public.reservation_rooms rr
  join public.reservations r on r.id = rr.reservation_id
  join public.rooms rm on rm.id = rr.room_id
  left join public.welcome_preparations w on w.reservation_room_id = rr.id and w.reversed_at is null
  where rr.property_id = p_property and private.is_member(p_property)
    and r.status in ('confirmed', 'checked_in', 'checked_out')
    and rr.check_out_date >= p_from and rr.check_in_date <= p_to
  order by rr.check_in_date, rm.code
$$;


-- Room cleaned after the guest left (any member). One clean task per room-stay.
create or replace function public.mark_room_cleaned(p_reservation_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare rr record;
begin
  select rr2.*, r.status into rr from public.reservation_rooms rr2 join public.reservations r on r.id = rr2.reservation_id
   where rr2.id = p_reservation_room;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(rr.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if rr.check_out_date > (now() at time zone 'Asia/Bangkok')::date and rr.status <> 'checked_out' then
    raise exception 'guest has not checked out yet' using errcode = 'P0001'; end if;
  insert into public.housekeeping_tasks(property_id, room_id, reservation_room_id, type, due_at, status, completed_by, completed_at)
  values (rr.property_id, rr.room_id, rr.id, 'clean', (rr.check_out_date + time '12:00') at time zone 'Asia/Bangkok', 'done', auth.uid(), now())
  on conflict (reservation_room_id, type) do update set status = 'done', completed_by = auth.uid(), completed_at = now();
  perform private.audit(rr.property_id, 'room_cleaned', 'reservation_rooms', rr.id::text, null, null);
end $$;

-- One-off extra items for one stay, without touching the standard rules. Only before preparation.
create or replace function public.add_welcome_extra(p_reservation_room uuid, p_item uuid, p_qty numeric, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rr record; eid uuid;
begin
  select * into rr from public.reservation_rooms where id = p_reservation_room;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(rr.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.welcome_preparations where reservation_room_id = rr.id and reversed_at is null) then
    raise exception 'already prepared' using errcode = 'P0001'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'quantity must be more than 0' using errcode = '22023'; end if;
  if not exists (select 1 from public.inventory_items where id = p_item and property_id = rr.property_id) then
    raise exception 'item not found' using errcode = 'P0002'; end if;
  insert into public.reservation_extras(property_id, reservation_room_id, item_id, qty, reason)
  values (rr.property_id, rr.id, p_item, round(p_qty, 2), nullif(btrim(p_reason), '')) returning id into eid;
  return eid;
end $$;

create or replace function public.remove_welcome_extra(p_extra uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare e record;
begin
  select * into e from public.reservation_extras where id = p_extra;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(e.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.welcome_preparations where reservation_room_id = e.reservation_room_id and reversed_at is null) then
    raise exception 'already prepared' using errcode = 'P0001'; end if;
  delete from public.reservation_extras where id = e.id;
end $$;

-- ---------------------------------------------------------------------
-- Lockers: 1 booking = 1 locker, code changed per booking, stored encrypted.
-- ---------------------------------------------------------------------
create or replace function public.assign_locker(p_reservation uuid, p_locker uuid, p_pin text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; aid uuid;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'locker_pin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status not in ('confirmed', 'checked_in') then raise exception 'booking is not active' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.lockers where id = p_locker and property_id = r.property_id) then
    raise exception 'locker not found' using errcode = 'P0002'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{3,8}$' then raise exception 'invalid code' using errcode = '22023'; end if;
  delete from public.locker_assignments where reservation_id = r.id;      -- re-assign = replace (1 booking = 1 locker)
  insert into public.locker_assignments(property_id, locker_id, reservation_id, valid_from, valid_to, pin_enc)
  values (r.property_id, p_locker, r.id, r.check_in_date, r.check_out_date, private.enc(p_pin)) returning id into aid;
  perform private.audit(r.property_id, 'assign_locker', 'locker_assignments', aid::text, null, jsonb_build_object('locker', p_locker));
  return aid;
end $$;

-- After the guest leaves, the dial is turned to a new code: record that it was done.
create or replace function public.confirm_locker_reset(p_assignment uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  select * into a from public.locker_assignments where id = p_assignment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(a.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.locker_assignments set code_reset_confirmed_at = now(), active = false, pin_enc = null where id = a.id;
  perform private.audit(a.property_id, 'locker_reset', 'locker_assignments', a.id::text, null, null);
end $$;

-- Cancelled / no-show bookings release their locker.
create or replace function private.release_locker()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('cancelled', 'no_show') and old.status is distinct from new.status then
    update public.locker_assignments set active = false where reservation_id = new.id;
    update public.bicycle_loans set returned_at = now() where reservation_id = new.id and returned_at is null;
  end if;
  return new;
end $$;
drop trigger if exists reservations_release_locker on public.reservations;
create trigger reservations_release_locker after update of status on public.reservations
  for each row execute function private.release_locker();

-- ---------------------------------------------------------------------
-- Bicycles (free for guests): lend and return.
-- ---------------------------------------------------------------------
create or replace function public.lend_bicycle(p_reservation uuid, p_bicycle uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; lid uuid;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'checked_in' then raise exception 'lend bicycles to checked-in guests only' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.bicycles where id = p_bicycle and property_id = r.property_id) then
    raise exception 'bicycle not found' using errcode = 'P0002'; end if;
  insert into public.bicycle_loans(property_id, bicycle_id, reservation_id) values (r.property_id, p_bicycle, r.id) returning id into lid;
  return lid;
exception when unique_violation then
  raise exception 'this bicycle is already out' using errcode = 'P0001';
end $$;

create or replace function public.return_bicycle(p_loan uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.bicycle_loans where id = p_loan;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(l.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.bicycle_loans set returned_at = now() where id = l.id and returned_at is null;
end $$;

-- Bicycles and lockers overview for every member (no codes, no names).
create or replace function public.equipment_status(p_property uuid)
returns table (kind text, id uuid, label text, in_use boolean, room_code text, loan_id uuid, assignment_id uuid, reset_pending boolean)
language sql stable security definer set search_path = '' as $$
  select 'bicycle', b.id, b.name, l.id is not null,
         (select rm.code from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = l.reservation_id limit 1),
         l.id, null::uuid, false
    from public.bicycles b left join public.bicycle_loans l on l.bicycle_id = b.id and l.returned_at is null
   where b.property_id = p_property and private.is_member(p_property)
  union all
  select 'locker', k.id, k.code, a.id is not null,
         (select rm.code from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = a.reservation_id limit 1),
         null, a.id,
         a.id is not null and exists (select 1 from public.reservations r where r.id = a.reservation_id and r.status = 'checked_out')
    from public.lockers k
    left join lateral (select * from public.locker_assignments a2
                        where a2.locker_id = k.id and a2.active and a2.valid_from <= (now() at time zone 'Asia/Bangkok')::date
                        order by a2.valid_from desc limit 1) a on true
   where k.property_id = p_property and private.is_member(p_property)
  order by 1, 3
$$;

-- ---------------------------------------------------------------------
-- Private Storage bucket for purchase receipt photos: <property_id>/<file>
-- ---------------------------------------------------------------------
create or replace function private.try_uuid(p text) returns uuid language plpgsql immutable as $$
begin return p::uuid; exception when others then return null; end $$;
revoke all on function private.try_uuid(text) from public, anon;
grant execute on function private.try_uuid(text) to authenticated;

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
    values ('receipts', 'receipts', false, 8388608, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
    on conflict (id) do nothing;
    execute 'drop policy if exists hf_receipts_read on storage.objects';
    execute 'drop policy if exists hf_receipts_write on storage.objects';
    execute $p$create policy hf_receipts_read on storage.objects for select to authenticated using (
      bucket_id = 'receipts' and (private.can(private.try_uuid(split_part(name, '/', 1)), 'inventory_edit')
                                  or private.can(private.try_uuid(split_part(name, '/', 1)), 'finance_view')))$p$;
    execute $p$create policy hf_receipts_write on storage.objects for insert to authenticated with check (
      bucket_id = 'receipts' and private.can(private.try_uuid(split_part(name, '/', 1)), 'inventory_edit'))$p$;
  end if;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.submit_stock_count(uuid, boolean, jsonb, text)', 'public.set_purchase_photo(uuid, text)',
    'public.work_board(uuid, date, date)', 'public.mark_room_cleaned(uuid)', 'public.add_welcome_extra(uuid, uuid, numeric, text)',
    'public.remove_welcome_extra(uuid)', 'public.assign_locker(uuid, uuid, text)', 'public.confirm_locker_reset(uuid)',
    'public.lend_bicycle(uuid, uuid)', 'public.return_bicycle(uuid)', 'public.equipment_status(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

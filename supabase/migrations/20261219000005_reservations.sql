-- HostFlow · Phase 1D · bookings, guests, status changes and Airbnb iCal import
-- All multi-step changes run inside one function so they either fully succeed or change nothing.

alter table public.reservations
  add column if not exists guest_count_confirmed boolean not null default true;  -- false = imported from iCal, count unknown

-- ---------------------------------------------------------------------
-- Create or update a booking (one room per booking in Phase 1; the tables already allow several).
-- p: {id?, channel, room_id, check_in_date, check_out_date, adults, children, expected_arrival_time,
--     early_check_in_time, late_check_out_time, luggage_storage, bikes_requested, gross_amount,
--     channel_fee, notes, external_uid, primary_guest: {full_name, nationality, phone}}
-- ---------------------------------------------------------------------
create or replace function public.save_reservation(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  rid uuid := nullif(p ->> 'id', '')::uuid;
  room uuid := nullif(p ->> 'room_id', '')::uuid;
  ci date := (p ->> 'check_in_date')::date;
  co date := (p ->> 'check_out_date')::date;
  ad int := coalesce((p ->> 'adults')::int, 1);
  ch int := coalesce((p ->> 'children')::int, 0);
  chan public.booking_channel := coalesce(nullif(p ->> 'channel', ''), 'direct')::public.booking_channel;
  gross numeric(12,2) := round(nullif(p ->> 'gross_amount', '')::numeric, 2);
  fee numeric(12,2) := round(nullif(p ->> 'channel_fee', '')::numeric, 2);
  pct numeric(5,2);
  g jsonb := p -> 'primary_guest';
  gid uuid;
  cur record;
begin
  if not private.can(p_property, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if ci is null or co is null or co <= ci then raise exception 'check-out must be after check-in' using errcode = '22023'; end if;
  if room is null or not exists (select 1 from public.rooms where id = room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if ad + ch < 1 then raise exception 'at least one guest' using errcode = '22023'; end if;
  if ad + ch > (select max_guests from public.rooms where id = room) then
    raise exception 'too many guests for this room' using errcode = '22023'; end if;
  if fee is null then
    select default_airbnb_fee_pct into pct from public.properties where id = p_property;
    fee := case when chan = 'airbnb' and gross is not null then round(gross * pct / 100, 2) else 0 end;
  end if;

  if rid is null then
    insert into public.reservations(property_id, channel, external_uid, check_in_date, check_out_date,
        expected_arrival_time, early_check_in_time, late_check_out_time, luggage_storage, bikes_requested,
        adults, children, gross_amount, channel_fee, notes)
    values (p_property, chan, nullif(p ->> 'external_uid', ''), ci, co,
        nullif(p ->> 'expected_arrival_time', '')::time, nullif(p ->> 'early_check_in_time', '')::time,
        nullif(p ->> 'late_check_out_time', '')::time, coalesce((p ->> 'luggage_storage')::boolean, false),
        coalesce((p ->> 'bikes_requested')::int, 0), ad, ch, gross, fee, nullif(p ->> 'notes', ''))
    returning id into rid;
    insert into public.reservation_rooms(property_id, reservation_id, room_id, check_in_date, check_out_date, guests_count)
    values (p_property, rid, room, ci, co, ad + ch);
  else
    select * into cur from public.reservations where id = rid and property_id = p_property for update;
    if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
    if cur.status in ('cancelled', 'no_show', 'checked_out') then
      raise exception 'this booking is closed and cannot be edited' using errcode = 'P0001'; end if;
    update public.reservations set
        channel = chan, check_in_date = ci, check_out_date = co,
        expected_arrival_time = nullif(p ->> 'expected_arrival_time', '')::time,
        early_check_in_time = nullif(p ->> 'early_check_in_time', '')::time,
        late_check_out_time = nullif(p ->> 'late_check_out_time', '')::time,
        luggage_storage = coalesce((p ->> 'luggage_storage')::boolean, false),
        bikes_requested = coalesce((p ->> 'bikes_requested')::int, 0),
        adults = ad, children = ch, guest_count_confirmed = true,
        gross_amount = gross, channel_fee = fee, notes = nullif(p ->> 'notes', '')
     where id = rid;
    update public.reservation_rooms set room_id = room, check_in_date = ci, check_out_date = co, guests_count = ad + ch
     where reservation_id = rid;
  end if;

  if g is not null and coalesce(btrim(g ->> 'full_name'), '') <> '' then
    if not private.can(p_property, 'guests') then raise exception 'forbidden: guest details' using errcode = '42501'; end if;
    select rg.guest_id into gid from public.reservation_guests rg where rg.reservation_id = rid and rg.is_primary;
    if gid is null then
      insert into public.guests(property_id, full_name, nationality, phone)
      values (p_property, btrim(g ->> 'full_name'), nullif(upper(btrim(g ->> 'nationality')), ''), nullif(btrim(g ->> 'phone'), ''))
      returning id into gid;
      insert into public.reservation_guests(property_id, reservation_id, guest_id, is_primary) values (p_property, rid, gid, true);
    else
      update public.guests set full_name = btrim(g ->> 'full_name'),
             nationality = nullif(upper(btrim(g ->> 'nationality')), ''), phone = nullif(btrim(g ->> 'phone'), '')
       where id = gid;
    end if;
  end if;
  return rid;
end $$;

-- Extra guests in the same booking (co-guests). Each foreign guest gets their own TM.30 line.
create or replace function public.add_co_guest(p_reservation uuid, p_full_name text, p_nationality text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; gid uuid;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_full_name), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  insert into public.guests(property_id, full_name, nationality)
  values (r.property_id, btrim(p_full_name), nullif(upper(btrim(p_nationality)), '')) returning id into gid;
  insert into public.reservation_guests(property_id, reservation_id, guest_id, is_primary)
  values (r.property_id, p_reservation, gid, not exists (select 1 from public.reservation_guests where reservation_id = p_reservation and is_primary));
  return gid;
end $$;

create or replace function public.remove_co_guest(p_reservation uuid, p_guest uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.tm30_reports where reservation_id = p_reservation and guest_id = p_guest) then
    raise exception 'this guest already has a TM.30 record' using errcode = 'P0001'; end if;
  delete from public.reservation_guests where reservation_id = p_reservation and guest_id = p_guest and not is_primary;
  if not found then raise exception 'cannot remove the primary guest' using errcode = 'P0001'; end if;
end $$;

-- Status changes: check_in, check_out, no_show, cancel, undo_check_in
create or replace function public.set_reservation_status(p_reservation uuid, p_action text, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  select * into r from public.reservations where id = p_reservation for update;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  case p_action
    when 'check_in' then
      if r.status <> 'confirmed' then raise exception 'only a confirmed booking can be checked in' using errcode = 'P0001'; end if;
      if r.check_in_date > today then raise exception 'check-in date has not arrived yet' using errcode = 'P0001'; end if;
      update public.reservations set status = 'checked_in', actual_check_in_at = now() where id = p_reservation;
    when 'undo_check_in' then
      if r.status <> 'checked_in' then raise exception 'not checked in' using errcode = 'P0001'; end if;
      if exists (select 1 from public.tm30_reports where reservation_id = p_reservation and confirmed_at is not null) then
        raise exception 'TM.30 already confirmed for this stay' using errcode = 'P0001'; end if;
      update public.reservations set status = 'confirmed', actual_check_in_at = null where id = p_reservation;
    when 'check_out' then
      if r.status <> 'checked_in' then raise exception 'only a checked-in booking can be checked out' using errcode = 'P0001'; end if;
      update public.reservations set status = 'checked_out', actual_check_out_at = now() where id = p_reservation;
    when 'no_show' then
      if r.status <> 'confirmed' then raise exception 'only a confirmed booking can be a no-show' using errcode = 'P0001'; end if;
      if r.check_in_date > today then raise exception 'check-in date has not arrived yet' using errcode = 'P0001'; end if;
      update public.reservations set status = 'no_show' where id = p_reservation;
    when 'cancel' then
      if r.status not in ('confirmed') then raise exception 'only a confirmed booking can be cancelled' using errcode = 'P0001'; end if;
      if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = '22023'; end if;
      update public.reservations set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p_reservation;
    else raise exception 'unknown action' using errcode = '22023';
  end case;
  perform private.audit(r.property_id, 'booking_' || p_action, 'reservations', p_reservation::text, null,
                        jsonb_build_object('reason', p_reason));
end $$;

-- ---------------------------------------------------------------------
-- Airbnb iCal. The feed URL is a private link: only people with the settings permission
-- can read it, and only to run a sync; each read is written to the audit log.
-- ---------------------------------------------------------------------
create or replace function public.ical_feeds_for_sync(p_property uuid)
returns table (feed_id uuid, room_id uuid, url text)
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(p_property, 'ical_sync_read_urls', 'ical_feeds', null, null, null);
  return query select f.id, f.room_id, private.dec(f.url_enc)
    from public.ical_feeds f where f.property_id = p_property and f.url_enc is not null;
end $$;

-- p_events: [{uid, start (date), end (date), blocked (bool)}]. Blocked = owner's "not available" days.
create or replace function public.apply_ical_events(p_feed uuid, p_events jsonb, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f record; e jsonb; r record; rid uuid;
  n_new int := 0; n_upd int := 0; n_gone int := 0; conflicts jsonb := '[]'::jsonb;
  today date := (now() at time zone 'Asia/Bangkok')::date;
  uids text[] := '{}';
begin
  select * into f from public.ical_feeds where id = p_feed;
  if not found then raise exception 'feed not found' using errcode = 'P0002'; end if;
  if not private.can(f.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;

  if p_error is not null then
    update public.ical_feeds set last_synced_at = now(), last_status = 'error', last_error = left(p_error, 300) where id = p_feed;
    return jsonb_build_object('error', p_error);
  end if;

  for e in select * from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) loop
    continue when coalesce((e ->> 'blocked')::boolean, false);
    continue when (e ->> 'end')::date < today;           -- past stays are not imported
    uids := uids || (e ->> 'uid');
    select * into r from public.reservations
     where property_id = f.property_id and channel = 'airbnb' and external_uid = e ->> 'uid';
    begin
      if not found then
        insert into public.reservations(property_id, channel, external_uid, check_in_date, check_out_date, adults, guest_count_confirmed, notes)
        values (f.property_id, 'airbnb', e ->> 'uid', (e ->> 'start')::date, (e ->> 'end')::date, 1, false, 'Imported from Airbnb iCal')
        returning id into rid;
        insert into public.reservation_rooms(property_id, reservation_id, room_id, check_in_date, check_out_date, guests_count)
        values (f.property_id, rid, f.room_id, (e ->> 'start')::date, (e ->> 'end')::date, 1);
        n_new := n_new + 1;
      elsif r.status = 'confirmed' and (r.check_in_date <> (e ->> 'start')::date or r.check_out_date <> (e ->> 'end')::date) then
        update public.reservations set check_in_date = (e ->> 'start')::date, check_out_date = (e ->> 'end')::date where id = r.id;
        n_upd := n_upd + 1;
      end if;
    exception when exclusion_violation then
      conflicts := conflicts || jsonb_build_object('uid', e ->> 'uid', 'start', e ->> 'start', 'end', e ->> 'end');
    end;
  end loop;

  -- A future Airbnb booking that disappeared from the feed was cancelled on Airbnb.
  -- Only when the feed returned at least one stay, so an empty/broken feed never cancels anything.
  if array_length(uids, 1) is not null then
    for r in select res.* from public.reservations res
              join public.reservation_rooms rr on rr.reservation_id = res.id
             where res.property_id = f.property_id and res.channel = 'airbnb' and res.status = 'confirmed'
               and rr.room_id = f.room_id and res.external_uid is not null and res.check_in_date >= today
               and not (res.external_uid = any (uids)) loop
      update public.reservations set status = 'cancelled', cancelled_at = now(),
             cancel_reason = 'No longer in the Airbnb calendar (iCal)' where id = r.id;
      n_gone := n_gone + 1;
    end loop;
  end if;

  update public.ical_feeds set last_synced_at = now(), last_status = 'ok', last_error = null,
         last_event_count = jsonb_array_length(coalesce(p_events, '[]'::jsonb)) where id = p_feed;
  perform private.audit(f.property_id, 'ical_sync', 'ical_feeds', p_feed::text, null,
          jsonb_build_object('new', n_new, 'updated', n_upd, 'cancelled', n_gone, 'conflicts', conflicts));
  return jsonb_build_object('new', n_new, 'updated', n_upd, 'cancelled', n_gone, 'conflicts', conflicts);
end $$;

revoke all on function public.save_reservation(uuid, jsonb) from public, anon;
revoke all on function public.add_co_guest(uuid, text, text) from public, anon;
revoke all on function public.remove_co_guest(uuid, uuid) from public, anon;
revoke all on function public.set_reservation_status(uuid, text, text) from public, anon;
revoke all on function public.ical_feeds_for_sync(uuid) from public, anon;
revoke all on function public.apply_ical_events(uuid, jsonb, text) from public, anon;
grant execute on function public.save_reservation(uuid, jsonb) to authenticated;
grant execute on function public.add_co_guest(uuid, text, text) to authenticated;
grant execute on function public.remove_co_guest(uuid, uuid) to authenticated;
grant execute on function public.set_reservation_status(uuid, text, text) to authenticated;
grant execute on function public.ical_feeds_for_sync(uuid) to authenticated;
grant execute on function public.apply_ical_events(uuid, jsonb, text) to authenticated;

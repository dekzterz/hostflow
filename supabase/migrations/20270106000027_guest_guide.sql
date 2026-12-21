-- Guest guide: a short owner-written guide (how to find the room, Wi-Fi name, parking, nearby food...) shown on the
-- online check-in link next to the times and house rules. No codes: the link can be forwarded, so locker and door
-- codes stay out of it (the settings page says so).
alter table public.properties add column if not exists guest_guide_th text check (guest_guide_th is null or length(guest_guide_th) <= 4000);
alter table public.properties add column if not exists guest_guide_en text check (guest_guide_en is null or length(guest_guide_en) <= 4000);

create or replace function public.checkin_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; v jsonb; ci date; co date; room text;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions;
  if not found then return jsonb_build_object('ok', false); end if;
  update public.checkin_links set opened_at = coalesce(opened_at, now()) where id = l.id;
  if l.reservation_id is not null then
    select r.check_in_date, r.check_out_date, (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = r.id)
      into ci, co, room from public.reservations r where r.id = l.reservation_id;
  else
    select ls.start_date, coalesce(ls.move_out_date, ls.end_date), rm.code into ci, co, room
      from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id;
  end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'expected_guests', l.expected_guests,
           'kind', case when l.lease_id is null then 'daily' else 'monthly' end,
           'room', room, 'check_in', ci, 'check_out', co,
           'check_in_time', to_char(p.check_in_time, 'HH24:MI'), 'check_out_time', to_char(p.check_out_time, 'HH24:MI'),
           'house_rules_th', p.house_rules_th, 'house_rules_en', p.house_rules_en,
           'guide_th', p.guest_guide_th, 'guide_en', p.guest_guide_en,
           'already_sent', l.submissions)
    into v from public.properties p where p.id = l.property_id;
  return v;
end $$;

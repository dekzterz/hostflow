-- =====================================================================
-- HostFlow · TM.30 by nationality, person by person (2026-12-21)
--   Rule: TM.30 is decided for each person from that person's own nationality,
--   never from the main booker. Same rule for Airbnb, direct bookings and
--   monthly tenants.
--     THA            -> no TM.30 item, no TM.30 alert
--     other ISO-3    -> TM.30 item with the 24-hour deadline (unchanged)
--     not known yet  -> NEW status 'need_nationality': listed separately so the
--                       owner confirms the nationality. It is not counted as a
--                       TM.30 report or as overdue, and HostFlow never guesses it.
--   Adds set_guest_nationality() so the owner can confirm many people at once.
-- Nothing here changes or deletes stored guests, bills or reports.
-- =====================================================================

create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA')
union all
select g.property_id, null::uuid, g.id, t.id, l.moved_in_at, (l.moved_in_at + interval '24 hours'),
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null then 'waiting_info'
         else 'ready'
       end,
       l.id
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

-- Confirm the nationality of one or more people of this property (e.g. tick 10 tenants -> "Thai").
-- Needs 'guests' or 'tm30'. Every person must belong to the property. Audited per person.
create or replace function public.set_guest_nationality(p_property uuid, p_guests uuid[], p_nationality text)
returns int language plpgsql security definer set search_path = '' as $$
declare nat text := upper(btrim(coalesce(p_nationality, ''))); n int := 0; g record;
begin
  if not (private.can(p_property, 'guests') or private.can(p_property, 'tm30')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if p_guests is null or cardinality(p_guests) = 0 or cardinality(p_guests) > 200 then
    raise exception 'please choose at least one person' using errcode = 'P0001'; end if;
  if exists (select 1 from unnest(p_guests) x(id) where not exists
              (select 1 from public.guests gu where gu.id = x.id and gu.property_id = p_property)) then
    raise exception 'guest not found' using errcode = 'P0002'; end if;
  for g in select id, nationality from public.guests where property_id = p_property and id = any(p_guests) loop
    if g.nationality is distinct from nat then
      update public.guests set nationality = nat where id = g.id;
      perform private.audit(p_property, 'set_guest_nationality', 'guests', g.id::text,
        jsonb_build_object('nationality', g.nationality), jsonb_build_object('nationality', nat));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

revoke all on function public.set_guest_nationality(uuid, uuid[], text) from public, anon;
grant execute on function public.set_guest_nationality(uuid, uuid[], text) to authenticated;

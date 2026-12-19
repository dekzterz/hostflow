-- =====================================================================
-- HostFlow · Phase 2B.1 · rules the owner confirmed (2026-12-19)
--   * Storage rooms are never billed, never counted as vacant or as rent income.
--   * A room cannot become storage while it has a tenant or an upcoming stay.
--   * A monthly bill that charges water per person cannot be issued until the
--     number of occupants is known (nothing is guessed).
--   * rent_roll(): current rent per month, rentable / occupied / vacant / storage rooms.
-- The values themselves (due day 5, water 100 per person) are settings, not code:
-- they are saved per property in Settings.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Storage rooms
-- ---------------------------------------------------------------------
create or replace function private.room_mode_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.rental_mode = 'storage' and old.rental_mode is distinct from 'storage' then
    if exists (select 1 from public.leases where room_id = new.id and status in ('active','notice')) then
      raise exception 'this room has a tenant' using errcode = 'P0001'; end if;
    if exists (select 1 from public.room_occupancies where room_id = new.id and upper(period) > private.today_at(new.property_id)) then
      raise exception 'this room has an upcoming stay' using errcode = 'P0001'; end if;
    new.status := 'inactive';          -- a storage room is not offered for rent
  elsif old.rental_mode = 'storage' and new.rental_mode <> 'storage' and new.status = 'inactive' and old.status = 'inactive' then
    new.status := 'active';            -- back to a rentable room
  end if;
  return new;
end $$;
drop trigger if exists room_mode_guard on public.rooms;
create trigger room_mode_guard before update of rental_mode on public.rooms
  for each row execute function private.room_mode_guard();

-- Monthly bills skip leases in storage rooms (defensive: a storage room cannot get a lease).
create or replace function public.generate_bills(p_property uuid, p_month date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; l record; iid uuid; made int := 0; skipped int := 0; review int := 0; bf date;
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  select monthly_billing_from into bf from public.properties where id = p_property;
  if bf is not null and m0 < bf then
    raise exception 'months before % were billed in the old system; HostFlow does not bill them again', to_char(bf, 'YYYY-MM')
      using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  for l in select ls.* from public.leases ls join public.rooms r on r.id = ls.room_id
           where ls.property_id = p_property and ls.status in ('active','notice','ended')
             and ls.start_date < m1 and coalesce(ls.move_out_date, m1) > m0
             and r.rental_mode <> 'storage'
           order by ls.lease_no
  loop
    if exists (select 1 from public.invoices where lease_id = l.id and period_month = m0 and kind = 'monthly' and status <> 'void') then
      skipped := skipped + 1; continue;
    end if;
    insert into public.invoices(property_id, lease_id, kind, period_month)
    values (p_property, l.id, 'monthly', m0) returning id into iid;
    perform private.bill_lines_for(iid);
    made := made + 1;
    if (select needs_review from public.invoices where id = iid) is not null then review := review + 1; end if;
  end loop;
  perform private.audit(p_property, 'generate_bills', 'invoices', to_char(m0, 'YYYY-MM'), null,
    jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review));
  return jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review);
end $$;

-- ---------------------------------------------------------------------
-- 2. Water per person: no bill goes out with the water left off because the head count is unknown
-- ---------------------------------------------------------------------
create or replace function private.invoice_issue_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'draft' and new.status = 'issued' and new.kind = 'monthly' and new.source = 'hostflow' and new.lease_id is not null
     and (private.lease_rules(new.lease_id)->>'water_mode') = 'per_person'
     and (private.lease_rules(new.lease_id)->>'occupants') is null then
    raise exception 'set the number of occupants first' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists invoice_issue_guard on public.invoices;
create trigger invoice_issue_guard before update of status on public.invoices
  for each row execute function private.invoice_issue_guard();

-- ---------------------------------------------------------------------
-- 3. Rent roll (numbers only): storage rooms are listed apart and never counted
-- ---------------------------------------------------------------------
create or replace function public.rent_roll(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare today date;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  today := private.today_at(p_property);
  return (
    with rentable as (
      select r.id, r.code from public.rooms r
      where r.property_id = p_property and r.rental_mode in ('monthly','flex') and r.status = 'active'),
    cur as (
      select distinct on (l.room_id) l.room_id, l.monthly_rent from public.leases l join rentable x on x.id = l.room_id
      where l.status in ('active','notice') order by l.room_id, l.start_date desc)
    select jsonb_build_object(
      'rentable', (select count(*) from rentable),
      'occupied', (select count(*) from cur),
      'vacant', (select count(*) from rentable) - (select count(*) from cur),
      'monthly_rent_total', (select coalesce(sum(monthly_rent), 0) from cur),
      'storage', coalesce((select jsonb_agg(code order by code) from public.rooms
                           where property_id = p_property and rental_mode = 'storage'), '[]'::jsonb),
      'as_of', today));
end $$;

revoke all on function private.room_mode_guard() from public, anon;
revoke all on function private.invoice_issue_guard() from public, anon;
revoke all on function public.rent_roll(uuid) from public, anon;
grant execute on function public.rent_roll(uuid) to authenticated;

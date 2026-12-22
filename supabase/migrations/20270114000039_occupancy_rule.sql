-- HostFlow · One way to count occupied rooms (2026-12-23, asked by the owner)
-- The dashboard counted a room as empty once its contract end date passed, while the room board (and reality) still had the
-- tenant living there waiting to renew (rooms 307 and 309: 21/23 vs 23/23). Occupied monthly rooms now come from the same rule
-- as the room board: an active or notice lease that has started and whose tenant has not moved out. Expired-but-living leases
-- are counted separately as "waiting to renew", never as empty. Nothing else changes; no data is modified.

create or replace function public.building_overview(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; today date; days int; res jsonb; fm jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date; days := m1 - m0; today := private.today_at(p_property);
  fm := public.finance_month(p_property, m0);
  select jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'rooms', jsonb_build_object(
      'total', (select count(*) from public.rooms where property_id = p_property and rental_mode <> 'storage' and status <> 'inactive'),
      'daily', (select count(*) from public.rooms where property_id = p_property and rental_mode in ('daily','flex') and status <> 'inactive'),
      'monthly', (select count(*) from public.rooms where property_id = p_property and rental_mode = 'monthly' and status <> 'inactive'),
      'occupied_today', (select count(distinct x.room_id) from (
          select room_id from public.room_occupancies where property_id = p_property and reservation_room_id is not null and period @> today
          union select room_id from public.leases where property_id = p_property and status in ('active','notice')
            and start_date <= today and (move_out_date is null or move_out_date > today)) x),
      -- a tenant still living in the room counts even when the contract end date has passed (waiting to renew)
      'monthly_occupied', (select count(distinct room_id) from public.leases where property_id = p_property and status in ('active','notice')
            and start_date <= today and (move_out_date is null or move_out_date > today)),
      'daily_occupied', (select count(distinct room_id) from public.room_occupancies where property_id = p_property and reservation_room_id is not null and period @> today)),
    'income', jsonb_build_object(
      'monthly', (select coalesce(sum(total), 0) from public.invoices where property_id = p_property and kind = 'monthly'
                  and status not in ('draft','void') and period_month = m0),
      'daily', (fm->'stays'->>'gross')::numeric,
      'daily_channel_fee', (fm->'stays'->>'channel_fee')::numeric,
      'other', (select coalesce(sum(amount), 0) from public.transactions where property_id = p_property and type = 'income'
                and voided_at is null and occurred_on >= m0 and occurred_on < m1)),
    'expenses', (fm->'cash'->>'expenses')::numeric,
    'expenses_by_category', fm->'expenses_by_category',
    'cash_in', jsonb_build_object(
      'monthly', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and lease_id is not null
                  and kind = 'payment' and not deposit_offset and voided_at is null and received_on >= m0 and received_on < m1),
      'daily', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and reservation_id is not null
                  and kind in ('payment','deposit','channel_payout') and voided_at is null and received_on >= m0 and received_on < m1),
      'deposits_received', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and lease_id is not null
                  and kind = 'deposit' and voided_at is null and received_on >= m0 and received_on < m1),
      'refunds', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property
                  and kind = 'refund' and voided_at is null and received_on >= m0 and received_on < m1)),
    'receivable', jsonb_build_object(
      'monthly', (select coalesce(sum(total - paid), 0) from public.invoices where property_id = p_property and kind <> 'daily' and status in ('issued','partial')),
      'monthly_overdue', (select coalesce(sum(total - paid), 0) from public.invoices where property_id = p_property and kind <> 'daily'
                          and status in ('issued','partial') and due_date < today),
      'overdue_bills', (select count(*) from public.invoices where property_id = p_property and kind <> 'daily' and status in ('issued','partial') and due_date < today),
      'daily', (select coalesce(sum(b.outstanding), 0) from public.reservation_balances b join public.reservations r on r.id = b.reservation_id
                where b.property_id = p_property and r.status in ('checked_in','checked_out') and b.outstanding > 0)),
    'unconfirmed_import', jsonb_build_object(
      'bills', (select count(*) from public.invoices where property_id = p_property and source = 'import' and status = 'draft'),
      'total', (select coalesce(sum(total), 0) from public.invoices where property_id = p_property and source = 'import' and status = 'draft')),
    'drafts', (select count(*) from public.invoices where property_id = p_property and source = 'hostflow' and status = 'draft'),
    'deposits_held', (select coalesce(sum(delta), 0) from public.deposit_ledger where property_id = p_property),
    'todo', jsonb_build_object(
      'slips', (select count(*) from public.payment_slips where property_id = p_property and status = 'pending'),
      'checkins', (select count(*) from public.checkin_submissions where property_id = p_property and status = 'submitted'),
      'tm30_overdue', (select count(*) from public.tm30_status where property_id = p_property and status = 'overdue'),
      'leases_ending', (select count(*) from public.leases where property_id = p_property and status in ('active','notice')
                        and coalesce(move_out_date, end_date) between today and today + 30),
      'leases_expired', (select count(*) from public.leases where property_id = p_property and status in ('active','notice')
                        and move_out_date is null and end_date < today)),
    'occupancy_pct', fm->'stays'->'occupancy_pct'
  ) into res;
  return res;
end $$;

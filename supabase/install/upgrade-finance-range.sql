-- HostFlow รายงานตามช่วงวันที่: อัปเกรดฐานข้อมูลที่ติดตั้ง UAT fixes แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0015* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261225000015_finance_range.sql =====
-- =====================================================================
-- HostFlow · Financial report for any date range (2026-12-20)
-- One read-only function. Nothing is stored and no money is changed.
--
-- public.finance_range(property, from, to, group)
--   group = 'day' | 'week' (Monday start) | 'month' | 'year'
--   Each period has two kinds of numbers that are never mixed:
--   CASH  (money that really moved, by the date it moved)
--     cash_airbnb    booking payments / payouts of Airbnb bookings
--     cash_direct    booking payments of direct / other bookings
--     cash_monthly   rent and bills paid by monthly tenants (bills paid from a deposit are left out: no cash moved)
--     cash_other     other income entered as cash (deposit charges / forfeits are left out: that money came in as a deposit)
--     refunds        money given back to guests / tenants (not deposits)
--     deposits_in    tenant deposits received   (not income)
--     deposits_out   tenant deposits given back (not income)
--     expenses       expenses
--     net            everything above, in minus out
--   EARNED / BILLED (not cash)
--     airbnb_gross, airbnb_fee  Airbnb bookings, split by the nights that fall in the period
--     direct_gross              direct / other bookings, by night
--     monthly_billed            bills issued to monthly tenants, by issue date
--     other_income              other income incl. cleaning / damage kept from deposits
-- =====================================================================

create or replace function public.finance_range(p_property uuid, p_from date, p_to date, p_group text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare res jsonb; step interval;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 3660 then
    raise exception 'invalid date range' using errcode = 'P0001'; end if;
  if p_group is null or p_group not in ('day','week','month','year') then
    raise exception 'invalid date range' using errcode = 'P0001'; end if;
  if p_group = 'day' and p_to - p_from > 366 then
    raise exception 'too many days: choose weekly or monthly' using errcode = 'P0001'; end if;
  step := ('1 ' || p_group)::interval;

  with b as (
    select greatest(g::date, p_from) as k
      from generate_series(date_trunc(p_group, p_from::timestamp), p_to::timestamp, step) g
  ), pay as (
    select greatest(date_trunc(p_group, p.received_on::timestamp)::date, p_from) as k, p.kind, p.amount,
           p.lease_id, p.reservation_id, r.channel,
           (p.lease_id is not null and (p.kind = 'deposit'
              or exists (select 1 from public.deposit_ledger dl where dl.payment_id = p.id and dl.entry = 'refund'))) as is_deposit
      from public.payments p
      left join public.reservations r on r.id = p.reservation_id
     where p.property_id = p_property and p.voided_at is null and not p.deposit_offset
       and p.received_on between p_from and p_to
  ), nights as (
    -- one row per booked night inside the range; price and fee spread evenly over the nights
    select greatest(date_trunc(p_group, n::timestamp)::date, p_from) as k, r.channel,
           r.gross_amount / (r.check_out_date - r.check_in_date) as gross,
           r.channel_fee / (r.check_out_date - r.check_in_date) as fee
      from public.reservations r
      cross join lateral generate_series(greatest(r.check_in_date, p_from)::timestamp,
                                         (least(r.check_out_date, p_to + 1) - 1)::timestamp, interval '1 day') n
     where r.property_id = p_property and r.status <> 'cancelled' and r.gross_amount is not null
       and r.check_in_date <= p_to and r.check_out_date > p_from
  ), items as (
    select k, 'cash_airbnb' m, amount a from pay where reservation_id is not null and kind <> 'refund' and channel = 'airbnb'
    union all select k, 'cash_direct', amount from pay where reservation_id is not null and kind <> 'refund' and channel <> 'airbnb'
    union all select k, 'cash_monthly', amount from pay where lease_id is not null and kind <> 'refund' and not is_deposit
    union all select k, 'refunds', amount from pay where kind = 'refund' and not is_deposit
    union all select k, 'deposits_in', amount from pay where kind <> 'refund' and is_deposit
    union all select k, 'deposits_out', amount from pay where kind = 'refund' and is_deposit
    union all
    select greatest(date_trunc(p_group, t.occurred_on::timestamp)::date, p_from),
           case when t.type = 'expense' then 'expenses' else 'other_income' end, t.amount
      from public.transactions t
     where t.property_id = p_property and t.voided_at is null and t.occurred_on between p_from and p_to
    union all
    select greatest(date_trunc(p_group, t.occurred_on::timestamp)::date, p_from), 'cash_other', t.amount
      from public.transactions t
     where t.property_id = p_property and t.voided_at is null and t.type = 'income'
       and t.category not in ('deposit_forfeit','deposit_charge') and t.occurred_on between p_from and p_to
    union all select k, 'airbnb_gross', gross from nights where channel = 'airbnb'
    union all select k, 'airbnb_fee', fee from nights where channel = 'airbnb'
    union all select k, 'direct_gross', gross - fee from nights where channel <> 'airbnb'
    union all
    select greatest(date_trunc(p_group, i.issue_date::timestamp)::date, p_from), 'monthly_billed', i.total
      from public.invoices i
     where i.property_id = p_property and i.lease_id is not null and i.status not in ('draft','void')
       and i.issue_date between p_from and p_to
  ), per as (
    select k, m, round(sum(a), 2) v from items group by k, m
  ), tot as (
    select m, round(sum(a), 2) v from items group by m
  ), row_json as (
    select b.k, coalesce((select jsonb_object_agg(per.m, per.v) from per where per.k = b.k), '{}'::jsonb) as v from b
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'group', p_group,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('start', k) || v order by k) from row_json), '[]'::jsonb),
    'totals', coalesce((select jsonb_object_agg(m, v) from tot), '{}'::jsonb),
    'missing_price', (select count(*) from public.reservations r
                       where r.property_id = p_property and r.status not in ('cancelled','no_show') and r.gross_amount is null
                         and r.check_in_date <= p_to and r.check_out_date > p_from)
  ) into res;
  return res;
end $$;

revoke all on function public.finance_range(uuid, date, date, text) from public, anon;
grant execute on function public.finance_range(uuid, date, date, text) to authenticated;
commit;
select 'HostFlow date-range report upgrade OK' as result;

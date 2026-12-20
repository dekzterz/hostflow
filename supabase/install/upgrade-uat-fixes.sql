-- HostFlow UAT fixes: อัปเกรดฐานข้อมูลที่ติดตั้ง Phase 2B แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0014* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261224000014_uat_fixes.sql =====
-- =====================================================================
-- HostFlow · UAT round 1 fixes (2026-12-20)
--   1. TM.30: the TDAC / TM.6 number is optional on the check-in form, so a
--      daily guest without it is "ready", not "waiting for guest info"
--      (same rule as monthly tenants already had).
--   2. Deposit: a cleaning / damage charge can be taken from the deposit
--      without a bill. It is kept as other income (category deposit_charge),
--      and deposit_balances shows it as a deduction.
--   3. finance_month: cash received no longer mixes in lease deposits; deposits
--      in / out are shown on their own lines. A bill paid from the deposit is
--      not counted as cash again. Occupancy counts only rooms that take daily
--      stays.
--   4. Bill line wording for one person ("1 person", not "1 persons").
-- Nothing here changes stored money or bills.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TM.30 status: TDAC / TM.6 number not required
-- ---------------------------------------------------------------------
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or g.nationality is null then 'waiting_info'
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
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or g.nationality is null then 'waiting_info'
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

-- ---------------------------------------------------------------------
-- 2. Deposit: charge (cleaning / damage) without a bill
--    p.charge = true  -> income category 'deposit_charge'
--    otherwise        -> 'deposit_forfeit' (unchanged behaviour)
-- ---------------------------------------------------------------------
create or replace function public.deposit_forfeit(p_lease uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; amt numeric; d date; did uuid; k text := coalesce(nullif(p->>'kind',''), 'security'); why text := nullif(btrim(p->>'note'), '');
        cat text := case when coalesce((p->>'charge')::boolean, false) then 'deposit_charge' else 'deposit_forfeit' end;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := coalesce(nullif(p->>'entry_date',''), private.today_at(l.property_id)::text)::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d > private.today_at(l.property_id) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  if (select coalesce(sum(delta), 0) from public.deposit_ledger where lease_id = l.id and kind = k) < amt then
    raise exception 'deposit balance cannot go below zero' using errcode = 'P0001'; end if;
  insert into public.deposit_ledger(property_id, lease_id, kind, entry, delta, entry_date, note)
  values (l.property_id, l.id, k, 'forfeit', -amt, d, why) returning id into did;
  insert into public.transactions(property_id, type, category, amount, occurred_on, note, idempotency_key)
  values (l.property_id, 'income', cat, amt, d, why, gen_random_uuid());
  perform private.audit(l.property_id, 'deposit_forfeit', 'deposit_ledger', did::text, null,
    jsonb_build_object('amount', amt, 'reason', why, 'category', cat));
  return did;
end $$;

-- forfeited / charged money is shown as a deduction (new column at the end)
create or replace view public.deposit_balances with (security_invoker = true) as
  select l.property_id, l.id as lease_id, d.kind, sum(d.delta)::numeric(12,2) as balance,
         sum(d.delta) filter (where d.entry = 'received')::numeric(12,2) as received,
         (-coalesce(sum(d.delta) filter (where d.entry = 'deduct'), 0))::numeric(12,2) as deducted,
         (-coalesce(sum(d.delta) filter (where d.entry = 'refund'), 0))::numeric(12,2) as refunded,
         (-coalesce(sum(d.delta) filter (where d.entry = 'forfeit'), 0))::numeric(12,2) as forfeited
  from public.leases l join public.deposit_ledger d on d.lease_id = l.id
  group by l.property_id, l.id, d.kind;

-- ---------------------------------------------------------------------
-- 3. Monthly money summary
-- ---------------------------------------------------------------------
create or replace function public.finance_month(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; days int; rooms int; res jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  -- only rooms that take daily stays can sell room-nights (monthly and storage rooms are left out)
  select count(*) into rooms from public.rooms
   where property_id = p_property and status = 'active' and rental_mode in ('daily','flex');

  with pay as (
    select p.kind, p.amount,
           (p.lease_id is not null and (p.kind = 'deposit'
              or exists (select 1 from public.deposit_ledger dl where dl.payment_id = p.id and dl.entry = 'refund'))) as is_deposit
      from public.payments p
     where p.property_id = p_property and p.voided_at is null and p.received_on >= m0 and p.received_on < m1
       and not p.deposit_offset   -- a bill paid from the deposit moves no cash
  ), exp as (
    select category, amount from public.transactions
     where property_id = p_property and voided_at is null and type = 'expense' and occurred_on >= m0 and occurred_on < m1
  ), stay as (
    select r.id, r.channel, r.status, r.check_in_date, r.check_out_date, coalesce(r.gross_amount, 0) gross, r.gross_amount is null as no_price,
           r.channel_fee fee, (r.check_out_date - r.check_in_date) as nights_total,
           (least(r.check_out_date, m1) - greatest(r.check_in_date, m0)) as nights_in
      from public.reservations r
     where r.property_id = p_property and r.status not in ('cancelled')
       and r.check_in_date < m1 and r.check_out_date > m0
  ), room_nights as (
    select coalesce(sum(least(rr.check_out_date, m1) - greatest(rr.check_in_date, m0)), 0) n
      from public.reservation_rooms rr join public.reservations r on r.id = rr.reservation_id
     where rr.property_id = p_property and rr.active and r.status in ('confirmed','checked_in','checked_out')
       and rr.check_in_date < m1 and rr.check_out_date > m0
  )
  select jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'cash', jsonb_build_object(
      -- rent, bills and bookings only (no deposits)
      'received', (select coalesce(sum(amount), 0) from pay where kind <> 'refund' and not is_deposit),
      'refunded', (select coalesce(sum(amount), 0) from pay where kind = 'refund' and not is_deposit),
      'deposits_in', (select coalesce(sum(amount), 0) from pay where kind <> 'refund' and is_deposit),
      'deposits_out', (select coalesce(sum(amount), 0) from pay where kind = 'refund' and is_deposit),
      'expenses', (select coalesce(sum(amount), 0) from exp),
      -- real cash movement, deposits included
      'net', (select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) from pay)
             - (select coalesce(sum(amount), 0) from exp)),
    'expenses_by_category', coalesce((select jsonb_object_agg(category, total) from
             (select category, sum(amount) total from exp group by category) x), '{}'::jsonb),
    'stays', jsonb_build_object(
      'bookings', (select count(*) from stay where status <> 'no_show'),
      'no_show', (select count(*) from stay where status = 'no_show'),
      'missing_price', (select count(*) from stay where no_price and status <> 'no_show'),
      'room_nights', (select n from room_nights),
      'available_room_nights', rooms * days,
      'occupancy_pct', case when rooms * days = 0 then 0 else round((select n from room_nights) * 100.0 / (rooms * days), 1) end,
      'gross', (select coalesce(round(sum(gross * nights_in / nights_total), 2), 0) from stay),
      'channel_fee', (select coalesce(round(sum(fee * nights_in / nights_total), 2), 0) from stay),
      'expected_net', (select coalesce(round(sum((gross - fee) * nights_in / nights_total), 2), 0) from stay),
      'by_channel', coalesce((select jsonb_object_agg(channel, n) from
             (select channel, count(*) n from stay where status <> 'no_show' group by channel) x), '{}'::jsonb))
  ) into res;
  return res;
end $$;


-- ---------------------------------------------------------------------
-- 4. Bill wording: "Water (1 person)" / "Water (2 people)".
--    Same as 0012 except that one description; amounts are unchanged and
--    bills already issued keep their text.
-- ---------------------------------------------------------------------
create or replace function private.bill_lines_for(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  i record; l record; ru jsonb; m0 date; m1 date; days int; from_d date; to_d date; used int; rent numeric; rate numeric;
  k text; mid uuid; c_id uuid; c_val numeric; c_type text; prev numeric; price numeric; base numeric; fee numeric;
  factor numeric := 1; partial boolean; wmode text; pmode text; warn text[] := '{}'; occ int; fees text;
begin
  select * into i from public.invoices where id = p_invoice;
  select * into l from public.leases where id = i.lease_id;
  ru := private.lease_rules(l.id);
  delete from public.invoice_lines where invoice_id = i.id;
  m0 := i.period_month; m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  from_d := greatest(m0, l.start_date);
  -- an active lease keeps being billed after its contract end date (month to month) until a move-out is recorded
  to_d := least(m1, coalesce(l.move_out_date, m1));
  used := greatest(0, to_d - from_d);
  partial := used < days;
  pmode := ru->>'prorate_mode';
  wmode := ru->>'water_mode';
  fees := ru->>'partial_month_fees';

  -- rent
  if partial and pmode = 'daily_rate' then
    rate := (ru->>'prorate_daily_rate')::numeric;
    if rate is null then
      warn := warn || 'ยังไม่ได้ตั้งค่าเช่ารายวันสำหรับเศษเดือน (คิดตามสัดส่วนวันแทน)'::text;
      pmode := 'days';
    else
      rent := least(l.monthly_rent, round(rate * used, 2));
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || ' วัน × ' || rate || ' · Rent ' || used || ' days', used, rate, rent);
    end if;
  end if;
  if not (partial and pmode = 'daily_rate') then
    if partial and pmode = 'days' then
      rent := round(l.monthly_rent * used / days, 2);
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || '/' || days || ' วัน · Rent', 1, rent, rent);
    else
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า · Rent', 1, l.monthly_rent, l.monthly_rent);
    end if;
  end if;

  -- metered electricity (and water when metered)
  foreach k in array array['electric','water'] loop
    if k = 'water' and wmode <> 'metered' then continue; end if;
    price := case k when 'electric' then (ru->>'electric_unit_price')::numeric else (ru->>'water_unit_price')::numeric end;
    select id into mid from public.meters where room_id = l.room_id and kind = k and active;
    c_id := null; c_val := null;
    c_type := case when l.move_out_date is not null and l.move_out_date < m1 then 'move_out' else 'regular' end;
    if mid is not null then
      select r.id, r.reading into c_id, c_val from public.meter_readings_current r
       where r.meter_id = mid and r.period_month = m0 and r.read_type = c_type;
    end if;
    if c_id is null then
      warn := warn || (case k when 'electric' then 'ไม่มีเลขมิเตอร์ไฟ' else 'ไม่มีเลขมิเตอร์น้ำ' end);
      continue;
    end if;
    prev := private.prev_reading(mid, m0, c_type);
    if prev is null then warn := warn || ('ไม่มีเลขมิเตอร์ก่อนหน้า (' || k || ')'); continue; end if;
    if price is null then warn := warn || ('ยังไม่ได้ตั้งราคาต่อหน่วย (' || k || ')'); continue; end if;
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount,
                                     meter_reading_id, prev_reading, curr_reading)
    values (i.property_id, i.id, case k when 'electric' then 2 else 3 end, k,
            case k when 'electric' then 'ค่าไฟฟ้า · Electricity' else 'ค่าน้ำ · Water' end,
            c_val - prev, price, round((c_val - prev) * price, 2), c_id, prev, c_val);
  end loop;

  -- part-month factor for fixed fees
  if partial then
    factor := case fees when 'full' then 1 when 'half' then 0.5 when 'days' then used::numeric / days else 0 end;
  end if;

  if wmode = 'flat' then
    base := (ru->>'water_flat')::numeric;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำเหมาจ่าย'::text;
    elsif round(base * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ (เหมาจ่าย) · Water (flat)' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              1, round(base * factor, 2), round(base * factor, 2));
    end if;
  elsif wmode = 'per_person' then
    base := (ru->>'water_per_person')::numeric; occ := (ru->>'occupants')::int;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำต่อคน'::text;
    elsif occ is null then warn := warn || 'ยังไม่ระบุจำนวนผู้พัก (ค่าน้ำต่อคน)'::text;
    elsif round(base * occ * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ ' || occ || ' คน · Water (' || occ || case when occ = 1 then ' person)' else ' people)' end || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              occ, round(base * factor, 2), round(base * occ * factor, 2));
    end if;
  end if;

  fee := (ru->>'common_fee')::numeric;
  if fee is not null and round(fee * factor, 2) > 0 then
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
    values (i.property_id, i.id, 4, 'common',
            'ค่าส่วนกลาง · Common fee' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
            1, round(fee * factor, 2), round(fee * factor, 2));
  end if;
  update public.invoices set needs_review = nullif(array_to_string(warn, ', '), '') where id = i.id;
end $$;
commit;
select 'HostFlow UAT fixes upgrade OK' as result;

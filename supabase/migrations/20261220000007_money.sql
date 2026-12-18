-- =====================================================================
-- HostFlow · Phase 1F · money: payments, receipts, expenses, monthly report
-- Every money write goes through a function that checks permission,
-- validates the amount (2 decimals), blocks duplicates and writes the audit log.
-- =====================================================================

alter table public.transactions add column if not exists void_reason text;

-- One receipt number per payment. Thai and English are two printings of the same receipt.
drop index if exists public.one_live_receipt_per_payment;
create unique index one_live_receipt_per_payment on public.receipts (payment_id) where voided_at is null;

-- Expense categories (kept fixed so monthly reports group cleanly).
create or replace function private.expense_categories()
returns text[] language sql immutable as $$
  select array['supplies','utilities','internet','cleaning','laundry','repair','platform_fee','tax','other']
$$;

create or replace function private.today_at(p_property uuid)
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce((select timezone from public.properties where id = p_property), 'Asia/Bangkok'))::date
$$;

create or replace function private.check_money(p numeric)
returns numeric language plpgsql immutable as $$
begin
  if p is null or p <= 0 or p <> round(p, 2) or p >= 10000000000 then
    raise exception 'invalid amount' using errcode = 'P0001'; end if;
  return p;
end $$;

-- ---------------------------------------------------------------------
-- Payments for a booking
-- p: {kind, method, amount, received_on, reference, note, idempotency_key, allow_duplicate}
-- ---------------------------------------------------------------------
create or replace function public.record_payment(p_reservation uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; pid uuid; amt numeric; k public.payment_kind; m public.payment_method; d date; idem uuid; got numeric;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;

  idem := private.try_uuid(p->>'idempotency_key');
  if idem is null then raise exception 'missing idempotency key' using errcode = 'P0001'; end if;
  select id into pid from public.payments where property_id = r.property_id and idempotency_key = idem;
  if found then return pid; end if;

  begin
    k := (p->>'kind')::public.payment_kind;
    m := (p->>'method')::public.payment_method;
    d := (p->>'received_on')::date;
    amt := (p->>'amount')::numeric;
  exception when others then raise exception 'invalid payment' using errcode = 'P0001'; end;
  if k is null or m is null or d is null then raise exception 'invalid payment' using errcode = 'P0001'; end if;
  perform private.check_money(amt);
  if d > private.today_at(r.property_id) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  if k = 'channel_payout' and r.channel <> 'airbnb' then
    raise exception 'payouts are for Airbnb bookings only' using errcode = 'P0001'; end if;

  select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) into got
    from public.payments where reservation_id = r.id and voided_at is null;
  if k = 'refund' and amt > got then
    raise exception 'refund is more than the money received' using errcode = 'P0001'; end if;

  if not coalesce((p->>'allow_duplicate')::boolean, false) and exists (
    select 1 from public.payments x where x.reservation_id = r.id and x.voided_at is null
       and x.kind = k and x.amount = amt and x.received_on = d) then
    raise exception 'possible duplicate payment' using errcode = 'P0001'; end if;

  insert into public.payments(property_id, reservation_id, kind, method, amount, received_on, reference, note, idempotency_key)
  values (r.property_id, r.id, k, m, amt, d, nullif(trim(p->>'reference'), ''), nullif(trim(p->>'note'), ''), idem)
  returning id into pid;
  perform private.audit(r.property_id, 'record', 'payments', pid::text, null,
    jsonb_build_object('reservation_id', r.id, 'kind', k, 'method', m, 'amount', amt, 'received_on', d));
  return pid;
end $$;

-- A mistaken payment is voided (kept in history), never deleted. Its receipt is voided with it.
create or replace function public.void_payment(p_payment uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare p record; left_after numeric;
begin
  select * into p from public.payments where id = p_payment for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  if p.kind <> 'refund' then
    select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) - p.amount into left_after
      from public.payments where reservation_id = p.reservation_id and voided_at is null;
    if left_after < 0 then raise exception 'void the refund first' using errcode = 'P0001'; end if;
  end if;
  update public.payments set voided_at = now(), void_reason = trim(p_reason) where id = p.id;
  update public.receipts set voided_at = now(), void_reason = 'payment voided: ' || trim(p_reason)
   where payment_id = p.id and voided_at is null;
  perform private.audit(p.property_id, 'void', 'payments', p.id::text, to_jsonb(p), jsonb_build_object('reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------
-- Receipts: one number per payment, gap-free per property per year,
-- content frozen at issue (snapshot). TH/EN only changes the printed labels.
-- ---------------------------------------------------------------------
create or replace function public.issue_receipt(p_payment uuid, p_lang text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare p record; prop record; r record; g text; rooms text; yr int; seq int; rid uuid; num text;
begin
  select * into p from public.payments where id = p_payment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p.voided_at is not null or p.kind not in ('deposit','payment') then
    raise exception 'receipts are issued for deposits and payments only' using errcode = 'P0001'; end if;
  if p_lang not in ('th','en') then raise exception 'invalid language' using errcode = 'P0001'; end if;
  perform 1 from public.payments where id = p.id for update;   -- one issuer at a time per payment
  select id into rid from public.receipts where payment_id = p.id and voided_at is null;
  if found then return rid; end if;

  select * into prop from public.properties where id = p.property_id;
  select * into r from public.reservations where id = p.reservation_id;
  select gu.full_name into g from public.reservation_guests rg join public.guests gu on gu.id = rg.guest_id
   where rg.reservation_id = p.reservation_id and rg.is_primary;
  select string_agg(rm.code, ', ' order by rm.code) into rooms
    from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = p.reservation_id;

  yr := extract(year from (now() at time zone prop.timezone))::int;
  insert into public.receipt_sequences(property_id, year, last_value) values (p.property_id, yr, 1)
  on conflict (property_id, year) do update set last_value = public.receipt_sequences.last_value + 1
  returning last_value into seq;
  num := prop.receipt_prefix || yr || '-' || lpad(seq::text, 4, '0');

  insert into public.receipts(property_id, payment_id, number, language, snapshot)
  values (p.property_id, p.id, num, p_lang, jsonb_build_object(
    'number', num,
    'issued_on', (now() at time zone prop.timezone)::date,
    'property', jsonb_build_object('name', prop.name, 'legal_name', coalesce(prop.legal_name, prop.name), 'address', prop.address,
                                   'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name),
    'guest_name', g,
    'stay', case when r.id is null then null else jsonb_build_object(
              'rooms', rooms, 'check_in', r.check_in_date, 'check_out', r.check_out_date,
              'nights', r.check_out_date - r.check_in_date) end,
    'kind', p.kind, 'method', p.method, 'amount', p.amount, 'currency', prop.currency,
    'received_on', p.received_on, 'reference', p.reference))
  returning id into rid;
  perform private.audit(p.property_id, 'issue', 'receipts', rid::text, null, jsonb_build_object('number', num, 'payment_id', p.id));
  return rid;
end $$;

create or replace function public.void_receipt(p_receipt uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare rc record;
begin
  select * into rc from public.receipts where id = p_receipt for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(rc.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if rc.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.receipts set voided_at = now(), void_reason = trim(p_reason) where id = rc.id;
  perform private.audit(rc.property_id, 'void', 'receipts', rc.id::text, jsonb_build_object('number', rc.number),
    jsonb_build_object('reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------
-- Expenses not tied to a booking. p: {category, amount, occurred_on, note, idempotency_key}
-- ---------------------------------------------------------------------
create or replace function public.record_expense(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare tid uuid; idem uuid; amt numeric; d date; cat text := p->>'category'; note text := nullif(trim(p->>'note'), '');
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  idem := private.try_uuid(p->>'idempotency_key');
  if idem is null then raise exception 'missing idempotency key' using errcode = 'P0001'; end if;
  select id into tid from public.transactions where property_id = p_property and idempotency_key = idem;
  if found then return tid; end if;
  if cat is null or not (cat = any(private.expense_categories())) then raise exception 'invalid category' using errcode = 'P0001'; end if;
  if cat = 'other' and note is null then raise exception 'please describe the expense' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'occurred_on')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null then raise exception 'date_required' using errcode = 'P0001'; end if;
  if d > private.today_at(p_property) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;

  insert into public.transactions(property_id, type, category, amount, occurred_on, note, idempotency_key)
  values (p_property, 'expense', cat, amt, d, note, idem) returning id into tid;
  perform private.audit(p_property, 'record', 'transactions', tid::text, null,
    jsonb_build_object('category', cat, 'amount', amt, 'occurred_on', d));
  return tid;
end $$;

create or replace function public.void_expense(p_txn uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare t record;
begin
  select * into t from public.transactions where id = p_txn for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(t.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if t.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if t.purchase_id is not null then raise exception 'this expense comes from a stock purchase' using errcode = 'P0001'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.transactions set voided_at = now(), void_reason = trim(p_reason) where id = t.id;
  perform private.audit(t.property_id, 'void', 'transactions', t.id::text, to_jsonb(t), jsonb_build_object('reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------
-- Monthly report (one call, numbers only — no guest names).
-- cash: money that moved in the month (by date received / spent)
-- stays: bookings by nights that fall in the month (a stay over month end is split by night)
-- ---------------------------------------------------------------------
create or replace function public.finance_month(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; days int; rooms int; res jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  select count(*) into rooms from public.rooms where property_id = p_property and status = 'active';

  with pay as (
    select kind, amount from public.payments
     where property_id = p_property and voided_at is null and received_on >= m0 and received_on < m1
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
      'received', (select coalesce(sum(amount), 0) from pay where kind <> 'refund'),
      'refunded', (select coalesce(sum(amount), 0) from pay where kind = 'refund'),
      'expenses', (select coalesce(sum(amount), 0) from exp),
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
      -- money of each stay is split by the share of its nights in this month
      'gross', (select coalesce(round(sum(gross * nights_in / nights_total), 2), 0) from stay),
      'channel_fee', (select coalesce(round(sum(fee * nights_in / nights_total), 2), 0) from stay),
      'expected_net', (select coalesce(round(sum((gross - fee) * nights_in / nights_total), 2), 0) from stay),
      'by_channel', coalesce((select jsonb_object_agg(channel, n) from
             (select channel, count(*) n from stay where status <> 'no_show' group by channel) x), '{}'::jsonb))
  ) into res;
  return res;
end $$;

-- ---------------------------------------------------------------------
-- Privileges: money tables are written only through the functions above.
-- ---------------------------------------------------------------------
revoke insert, update, delete on public.payments, public.transactions from authenticated, anon;
revoke update on public.receipts from authenticated, anon;

revoke all on function private.expense_categories(), private.today_at(uuid), private.check_money(numeric) from public, anon;
revoke all on function public.record_payment(uuid, jsonb), public.void_payment(uuid, text), public.issue_receipt(uuid, text),
  public.void_receipt(uuid, text), public.record_expense(uuid, jsonb), public.void_expense(uuid, text),
  public.finance_month(uuid, date) from public, anon;
grant execute on function public.record_payment(uuid, jsonb), public.void_payment(uuid, text), public.issue_receipt(uuid, text),
  public.void_receipt(uuid, text), public.record_expense(uuid, jsonb), public.void_expense(uuid, text),
  public.finance_month(uuid, date) to authenticated;

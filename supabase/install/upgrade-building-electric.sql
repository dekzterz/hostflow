-- HostFlow จดมิเตอร์ทั้งอาคารและต้นทุนค่าไฟ: อัปเกรดฐานข้อมูลที่ติดตั้งจดมิเตอร์ผ่านมือถือแล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0017* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261227000017_building_electric.sql =====
-- =====================================================================
-- HostFlow · Whole-building electricity
--   * every room can have a meter round (monthly, daily / Airbnb, storage), separate from billing
--   * a room says on its own whether it is read and whether it is billed (no room numbers in code)
--   * first number of a meter = opening number (no units, nothing invented)
--   * readings in the middle of a month (check readings) never touch bills
--   * electricity COST rate (what the business pays) kept apart from the rate charged to tenants
--   * the utility (PEA) bill: main meter units + amount = the actual cost; otherwise an estimate rate, always labelled
--   * expenses can name a room (cleaning, laundry...) for per-room profit
--   * reports: electricity overview of the building, and daily-room (Airbnb) cost and profit per room
-- =====================================================================

-- 1. Per-room switches (default: read every room; bill only monthly rooms with a lease, as before)
alter table public.rooms
  add column if not exists meter_enabled   boolean not null default true,
  add column if not exists billing_enabled boolean not null default true;

-- 2. Cost of electricity for the business (estimate, per unit). Actual cost comes from the utility bill.
alter table public.properties
  add column if not exists electric_cost_rate numeric(12,4) check (electric_cost_rate is null or electric_cost_rate >= 0);

-- 3. Utility bill from the electricity authority (main meter). One live bill per month.
create table if not exists public.utility_bills (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  kind          text not null default 'electric' check (kind in ('electric','water')),
  period_month  date not null check (extract(day from period_month) = 1),
  period_from   date,
  period_to     date,
  units         numeric(12,2) check (units is null or units >= 0),
  amount        numeric(12,2) not null check (amount >= 0),
  main_reading  numeric(12,2) check (main_reading is null or main_reading >= 0),
  note          text,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  voided_at     timestamptz,
  void_reason   text,
  check (period_to is null or period_from is null or period_to >= period_from),
  check (voided_at is null or length(btrim(coalesce(void_reason,''))) > 0),
  unique (property_id, id)
);
create unique index if not exists one_live_utility_bill on public.utility_bills (property_id, kind, period_month) where voided_at is null;
alter table public.utility_bills enable row level security;
alter table public.utility_bills force row level security;
drop policy if exists utility_bills_read on public.utility_bills;
create policy utility_bills_read on public.utility_bills for select to authenticated using (private.can(property_id, 'finance_view'));
revoke all on public.utility_bills from anon, authenticated;
grant select on public.utility_bills to authenticated;

-- 4. Check readings during the month (e.g. before / after a guest). Never used for bills.
create table if not exists public.meter_checks (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  meter_id     uuid not null,
  read_on      date not null,
  reading      numeric(12,2) not null check (reading >= 0),
  note         text,
  file_id      uuid,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  foreign key (property_id, meter_id) references public.meters(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id) on delete set null
);
create index if not exists meter_checks_meter on public.meter_checks (meter_id, read_on);
alter table public.meter_checks enable row level security;
alter table public.meter_checks force row level security;
drop policy if exists meter_checks_read on public.meter_checks;
create policy meter_checks_read on public.meter_checks for select to authenticated using (private.is_member(property_id));
revoke all on public.meter_checks from anon, authenticated;
grant select on public.meter_checks to authenticated;

-- 5. Expenses may name a room (for per-room cost); null = whole building
alter table public.transactions add column if not exists room_id uuid;
alter table public.transactions drop constraint if exists transactions_room_fk;
alter table public.transactions add constraint transactions_room_fk foreign key (property_id, room_id) references public.rooms(property_id, id);

create or replace function public.record_expense(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare tid uuid; idem uuid; amt numeric; d date; cat text := p->>'category'; note text := nullif(trim(p->>'note'), ''); rid uuid;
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
  if nullif(p->>'room_id', '') is not null then
    rid := private.try_uuid(p->>'room_id');
    if rid is null or not exists (select 1 from public.rooms where id = rid and property_id = p_property) then
      raise exception 'room not found' using errcode = 'P0002'; end if;
  end if;

  insert into public.transactions(property_id, type, category, amount, occurred_on, note, idempotency_key, room_id)
  values (p_property, 'expense', cat, amt, d, note, idem, rid) returning id into tid;
  perform private.audit(p_property, 'record', 'transactions', tid::text, null,
    jsonb_build_object('category', cat, 'amount', amt, 'occurred_on', d, 'room_id', rid));
  return tid;
end $$;

-- 6. Bills: a room switched off for billing never gets an automatic bill (storage was already skipped)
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
             and r.rental_mode in ('monthly','flex') and r.billing_enabled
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

-- 7. Electricity cost per unit for one month: actual (utility bill amount / units) or the estimate rate, always labelled
create or replace function private.electric_rate(p_property uuid, p_month date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when b.id is not null and coalesce(b.units, 0) > 0 then
      jsonb_build_object('rate', round(b.amount / b.units, 4), 'source', 'actual', 'bill_units', b.units, 'bill_amount', b.amount)
    when pr.electric_cost_rate is not null then
      jsonb_build_object('rate', pr.electric_cost_rate, 'source', 'estimate', 'bill_units', b.units, 'bill_amount', b.amount)
    else jsonb_build_object('rate', null, 'source', 'none', 'bill_units', b.units, 'bill_amount', b.amount) end
  from public.properties pr
  left join public.utility_bills b on b.property_id = pr.id and b.kind = 'electric'
       and b.period_month = date_trunc('month', p_month)::date and b.voided_at is null
  where pr.id = p_property
$$;

-- 8. Save / replace / void the utility bill of a month (finance staff). p: {month, period_from, period_to, units, amount, main_reading, note, reason}
create or replace function public.save_utility_bill(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare m0 date; old record; bid uuid; amt numeric; u numeric; mr numeric; pf date; pt date; why text := nullif(btrim(p->>'reason'), '');
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin
    m0 := date_trunc('month', (p->>'month')::date)::date;
    pf := nullif(p->>'period_from', '')::date; pt := nullif(p->>'period_to', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if m0 is null then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  amt := private.money_or_null(p->>'amount'); u := private.money_or_null(p->>'units'); mr := private.money_or_null(p->>'main_reading');
  if amt is null then raise exception 'invalid amount' using errcode = 'P0001'; end if;
  if pf is not null and pt is not null and pt < pf then raise exception 'invalid date range' using errcode = 'P0001'; end if;
  select * into old from public.utility_bills where property_id = p_property and kind = 'electric' and period_month = m0 and voided_at is null;
  if found then
    if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.utility_bills set voided_at = now(), void_reason = why where id = old.id;
  end if;
  insert into public.utility_bills(property_id, kind, period_month, period_from, period_to, units, amount, main_reading, note)
  values (p_property, 'electric', m0, pf, pt, u, amt, mr, nullif(btrim(left(coalesce(p->>'note',''), 300)), ''))
  returning id into bid;
  perform private.audit(p_property, 'save_utility_bill', 'utility_bills', bid::text,
    case when old.id is not null then jsonb_build_object('units', old.units, 'amount', old.amount) end,
    jsonb_build_object('month', to_char(m0, 'YYYY-MM'), 'units', u, 'amount', amt, 'reason', why));
  return bid;
end $$;

create or replace function public.void_utility_bill(p_bill uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.utility_bills where id = p_bill;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(b.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if b.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.utility_bills set voided_at = now(), void_reason = btrim(p_reason) where id = b.id;
  perform private.audit(b.property_id, 'void_utility_bill', 'utility_bills', b.id::text, null, jsonb_build_object('reason', p_reason));
end $$;

-- 9. Walk-round save: any room of the property (storage and daily rooms too)
create or replace function public.save_meter_reading(p_property uuid, p_month date, p_room uuid, p_kind text,
  p_reading numeric, p_reason text, p_replace jsonb, p_photo_mime text, p_photo_b64 text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m0 date := date_trunc('month', p_month)::date; mid uuid; cur record; has_cur boolean; prev numeric; why text;
  old_f numeric; new_s numeric; rid uuid; fid uuid; keep int; changed boolean;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where id = p_room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if p_reading is null or p_reading < 0 or p_reading > 9999999 then raise exception 'please enter the meter number' using errcode = 'P0001'; end if;
  why := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');

  select id into mid from public.meters where room_id = p_room and kind = p_kind and active;
  if mid is null then
    insert into public.meters(property_id, room_id, kind) values (p_property, p_room, p_kind) returning id into mid;
  end if;
  select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
  has_cur := found;
  prev := private.prev_reading(mid, m0, 'regular');

  if p_replace is not null and jsonb_typeof(p_replace) = 'object' then
    old_f := private.money_or_null(p_replace->>'old_final');
    new_s := coalesce(private.money_or_null(p_replace->>'new_start'), 0);
    if old_f is null then raise exception 'enter the last number on the old meter' using errcode = 'P0001'; end if;
    if prev is not null and old_f < prev then raise exception 'old meter last number is lower than last month' using errcode = 'P0001'; end if;
    if p_reading < new_s then raise exception 'reading is lower than the new meter start' using errcode = 'P0001'; end if;
    why := coalesce(why, 'เปลี่ยนมิเตอร์ · meter replaced');
  elsif prev is not null and p_reading < prev and why is null then
    raise exception 'reading is lower than last month' using errcode = 'P0001';
  end if;

  changed := not has_cur or cur.reading <> p_reading
             or cur.replaced_old_final is distinct from old_f or cur.replaced_new_start is distinct from new_s;
  if changed then
    if has_cur then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
    end if;
    insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason,
                                      replaced_old_final, replaced_new_start)
    values (p_property, mid, m0, 'regular', p_reading, case when has_cur then cur.id end, why, old_f, new_s)
    returning id into rid;
    perform private.refresh_room_drafts(p_room, m0);
  else
    rid := cur.id;
  end if;

  if nullif(p_photo_b64, '') is not null then
    select meter_photo_keep_months into keep from public.properties where id = p_property;
    fid := private.store_file(p_property, 'meter_photo', p_photo_mime, p_photo_b64, (m0 + make_interval(months => keep + 1))::date);
    insert into public.meter_photos(property_id, meter_id, period_month, reading_id, file_id)
    values (p_property, mid, m0, rid, fid);
  end if;

  perform private.audit(p_property, 'save_meter_reading', 'meter_readings', rid::text,
    case when has_cur then jsonb_build_object('reading', cur.reading) end,
    jsonb_build_object('room_id', p_room, 'kind', p_kind, 'month', to_char(m0, 'YYYY-MM'), 'reading', p_reading,
                       'replaced', old_f is not null, 'photo', fid is not null, 'changed', changed, 'opening', prev is null));
  return jsonb_build_object('reading_id', rid, 'changed', changed, 'photo', fid is not null, 'opening', prev is null,
                            'units', private.reading_units(rid));
end $$;

-- 10. Check reading during the month (not for bills). Any staff member of the property.
create or replace function public.save_meter_check(p_property uuid, p_room uuid, p_read_on date, p_reading numeric, p_note text,
  p_photo_mime text, p_photo_b64 text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare mid uuid; fid uuid; cid uuid; keep int;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where id = p_room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if p_read_on is null or p_read_on > private.today_at(p_property) then raise exception 'date cannot be in the future' using errcode = 'P0001'; end if;
  if p_reading is null or p_reading < 0 or p_reading > 9999999 then raise exception 'please enter the meter number' using errcode = 'P0001'; end if;
  select id into mid from public.meters where room_id = p_room and kind = 'electric' and active;
  if mid is null then
    insert into public.meters(property_id, room_id, kind) values (p_property, p_room, 'electric') returning id into mid;
  end if;
  if nullif(p_photo_b64, '') is not null then
    select meter_photo_keep_months into keep from public.properties where id = p_property;
    fid := private.store_file(p_property, 'meter_photo', p_photo_mime, p_photo_b64,
                              (date_trunc('month', p_read_on)::date + make_interval(months => keep + 1))::date);
  end if;
  insert into public.meter_checks(property_id, meter_id, read_on, reading, note, file_id)
  values (p_property, mid, p_read_on, p_reading, nullif(btrim(left(coalesce(p_note, ''), 200)), ''), fid) returning id into cid;
  perform private.audit(p_property, 'save_meter_check', 'meter_checks', cid::text, null,
    jsonb_build_object('room_id', p_room, 'read_on', p_read_on, 'reading', p_reading, 'photo', fid is not null));
  return cid;
end $$;

-- 11. The walk-round for the WHOLE building. Reading status is separate from billing status.
--     state: needs_opening (never read: the first number becomes the opening number) | todo | opening | done
create or replace function public.meter_round(p_property uuid, p_month date, p_kind text default 'electric')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; fin boolean; pr record; rows jsonb;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  fin := private.can(p_property, 'finance_view');
  select * into pr from public.properties where id = p_property;
  with rm as (
    select r.id, r.code, r.rental_mode::text mode, r.status::text rstatus, r.billing_enabled from public.rooms r
    where r.property_id = p_property and r.meter_enabled),
  ls as (
    select distinct on (l.room_id) l.room_id, l.id from public.leases l join rm on rm.id = l.room_id
    where l.status in ('active','notice','ended') and l.start_date < m1 and coalesce(l.move_out_date, m1) > m0
    order by l.room_id, l.start_date desc),
  base as (
    select rm.id room_id, rm.code, rm.mode, rm.rstatus,
           (rm.billing_enabled and rm.mode in ('monthly','flex') and ls.id is not null) billable,
           ls.id lease_id, mt.id meter_id,
           c.id reading_id, c.reading, c.read_at, c.replaced_old_final, c.replaced_new_start,
           case when mt.id is not null then private.prev_reading(mt.id, m0, 'regular') end prev,
           case when mt.id is not null then private.avg_units(mt.id, m0) end avg3,
           case when ls.id is not null then (private.lease_rules(ls.id)->>'electric_unit_price')::numeric end price
    from rm left join ls on ls.room_id = rm.id
    left join public.meters mt on mt.room_id = rm.id and mt.kind = p_kind and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular'),
  calc as (
    select b.*, case when b.reading_id is not null then private.reading_units(b.reading_id) end units,
           case when b.reading_id is not null and b.prev is null and b.replaced_new_start is null then 'opening'
                when b.reading_id is not null then 'done'
                when b.prev is null then 'needs_opening'
                else 'todo' end state
    from base b)
  select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', c.room_id, 'code', c.code, 'mode', c.mode, 'room_status', c.rstatus, 'billable', c.billable,
      'required', true, 'state', c.state, 'meter_id', c.meter_id,
      'reading_id', c.reading_id, 'reading', c.reading, 'read_at', c.read_at, 'prev', c.prev, 'avg3', c.avg3,
      'replaced', case when c.replaced_new_start is not null then jsonb_build_object('old_final', c.replaced_old_final, 'new_start', c.replaced_new_start) end,
      'units', c.units,
      'flag', private.meter_flag(p_property, c.units, c.avg3, c.lease_id is not null),
      'price', case when fin and c.billable then c.price end,
      'amount', case when fin and c.billable and c.units is not null and c.units >= 0 and c.price is not null then round(c.units * c.price, 2) end,
      'photos', coalesce((select jsonb_agg(jsonb_build_object('file_id', ph.file_id, 'taken_at', ph.taken_at) order by ph.taken_at desc)
                          from public.meter_photos ph where ph.meter_id = c.meter_id and ph.period_month = m0), '[]'::jsonb),
      'checks', coalesce((select jsonb_agg(jsonb_build_object('read_on', mc.read_on, 'reading', mc.reading, 'note', mc.note, 'file_id', mc.file_id)
                                           order by mc.read_on desc, mc.created_at desc)
                          from public.meter_checks mc where mc.meter_id = c.meter_id and mc.read_on >= m0 and mc.read_on < m1), '[]'::jsonb)
    ) order by c.code), '[]'::jsonb) into rows from calc c;

  return jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'), 'kind', p_kind,
    'today', private.today_at(p_property),
    'read_day', pr.meter_read_day, 'bill_day', coalesce(pr.utility_notice_day, 25), 'due_day', pr.bill_due_day,
    'billing_from', to_char(pr.monthly_billing_from, 'YYYY-MM'),
    'high_factor', pr.meter_high_factor, 'low_factor', pr.meter_low_factor, 'max_units', pr.meter_max_units,
    'rooms', rows,
    'required', jsonb_array_length(rows),
    'done', (select count(*) from jsonb_array_elements(rows) x where x->>'reading_id' is not null),
    'needs_opening', (select count(*) from jsonb_array_elements(rows) x where x->>'state' = 'needs_opening'),
    'billing_required', (select count(*) from jsonb_array_elements(rows) x where (x->>'billable')::boolean),
    'billing_done', (select count(*) from jsonb_array_elements(rows) x where (x->>'billable')::boolean and x->>'reading_id' is not null),
    'bills', case when fin then (
      select jsonb_build_object('draft', count(*) filter (where status = 'draft'),
                                'issued', count(*) filter (where status not in ('draft','void')),
                                'needs_review', count(*) filter (where status = 'draft' and needs_review is not null))
      from public.invoices where property_id = p_property and kind = 'monthly' and period_month = m0) end);
end $$;

-- 12. Electricity overview of the building for one month (finance staff)
create or replace function public.electricity_overview(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; rt jsonb; rate numeric; groups jsonb; billed jsonb; sub numeric; bu numeric; ba numeric;
        mcost numeric; mu numeric; complete boolean;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  rt := private.electric_rate(p_property, m0);
  rate := (rt->>'rate')::numeric;
  bu := (rt->>'bill_units')::numeric; ba := (rt->>'bill_amount')::numeric;
  with rm as (
    select r.id, case when r.rental_mode in ('monthly','flex') then 'monthly' else r.rental_mode::text end grp
    from public.rooms r where r.property_id = p_property and r.meter_enabled),
  u as (
    select rm.grp, c.id reading_id, case when c.id is not null then private.reading_units(c.id) end units
    from rm left join public.meters mt on mt.room_id = rm.id and mt.kind = 'electric' and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular')
  select jsonb_object_agg(grp, jsonb_build_object(
           'rooms', n, 'with_units', k, 'units', s,
           'cost', case when rate is not null then round(s * rate, 2) end))
  into groups from (
    select grp, count(*) n, count(*) filter (where units is not null and units >= 0) k,
           coalesce(sum(units) filter (where units is not null and units >= 0), 0) s
    from u group by grp) g;
  groups := coalesce(groups, '{}'::jsonb);
  select coalesce(sum(units), 0), bool_and(units is not null and units >= 0) into sub, complete from (
    select case when c.id is not null then private.reading_units(c.id) end units
    from public.rooms r left join public.meters mt on mt.room_id = r.id and mt.kind = 'electric' and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular'
    where r.property_id = p_property and r.meter_enabled) x;
  select jsonb_build_object(
      'issued', coalesce(sum(il.amount) filter (where i.status not in ('draft','void')), 0),
      'draft', coalesce(sum(il.amount) filter (where i.status = 'draft'), 0),
      'units', coalesce(sum(il.quantity) filter (where i.status <> 'void'), 0))
    into billed
  from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
  where i.property_id = p_property and i.kind = 'monthly' and i.period_month = m0 and il.kind = 'electric' and i.status <> 'void';
  mu := coalesce((groups->'monthly'->>'units')::numeric, 0);
  mcost := case when rate is not null then round(mu * rate, 2) end;
  return jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'rate', rt,
    'groups', groups,
    'sub_units', sub, 'sub_complete', coalesce(complete, false),
    'main_units', bu, 'main_amount', ba,
    'unmetered_units', case when bu is not null then bu - sub end,
    'unmetered_cost', case when bu is not null and rate is not null then round((bu - sub) * rate, 2) end,
    'charged_rate', (select electric_unit_price from public.properties where id = p_property),
    'billed', billed,
    'monthly_margin', case when mcost is not null then round((billed->>'issued')::numeric + (billed->>'draft')::numeric - mcost, 2) end,
    'building_margin', case when ba is not null then round((billed->>'issued')::numeric + (billed->>'draft')::numeric - ba, 2) end);
end $$;

-- 13. Daily (Airbnb / direct) rooms: nights, occupancy, income, electricity, welcome set, room expenses, profit per month
create or replace function public.daily_room_report(p_property uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m_from date := date_trunc('month', p_from)::date; m_to date := date_trunc('month', p_to)::date; res jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_from is null or p_to is null or m_to < m_from or m_to > m_from + interval '36 months' then
    raise exception 'invalid date range' using errcode = 'P0001'; end if;
  with months as (
    select g::date m0, (g + interval '1 month')::date m1 from generate_series(m_from, m_to, interval '1 month') g),
  rooms as (
    select r.id, r.code from public.rooms r where r.property_id = p_property and r.rental_mode = 'daily'),
  stays as (   -- each room-stay with the share of its booking's money (by room-nights)
    select rr.room_id, rr.check_in_date ci, rr.check_out_date co, rv.channel::text channel, rv.gross_amount, rv.expected_net,
           (rr.check_out_date - rr.check_in_date)::numeric
             / nullif(sum(rr.check_out_date - rr.check_in_date) over (partition by rr.reservation_id), 0) share
    from public.reservation_rooms rr join public.reservations rv on rv.id = rr.reservation_id
    where rr.property_id = p_property and rr.active and rv.status not in ('cancelled','no_show')),
  cells as (
    select ro.id room_id, ro.code, mo.m0, mo.m1, (mo.m1 - mo.m0) days,
      coalesce((select sum(greatest(0, least(s.co, mo.m1) - greatest(s.ci, mo.m0))) from stays s where s.room_id = ro.id), 0) nights,
      (select coalesce(sum(case when s.gross_amount is not null then s.expected_net * s.share * greatest(0, least(s.co, mo.m1) - greatest(s.ci, mo.m0)) / (s.co - s.ci) end), 0)
         from stays s where s.room_id = ro.id) income,
      (select coalesce(sum(case when s.gross_amount is not null and s.channel = 'airbnb' then s.expected_net * s.share * greatest(0, least(s.co, mo.m1) - greatest(s.ci, mo.m0)) / (s.co - s.ci) end), 0)
         from stays s where s.room_id = ro.id) income_airbnb,
      (select count(*) from stays s where s.room_id = ro.id and s.gross_amount is null and s.ci < mo.m1 and s.co > mo.m0) missing_price,
      (select case when c.id is not null then private.reading_units(c.id) end
         from public.meters mt join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = mo.m0 and c.read_type = 'regular'
         where mt.room_id = ro.id and mt.kind = 'electric' and mt.active limit 1) units,
      private.electric_rate(p_property, mo.m0) rate,
      (select coalesce(sum(-sm.qty * coalesce(ii.avg_unit_cost, 0)), 0)
         from public.welcome_preparations wp join public.reservation_rooms rr on rr.id = wp.reservation_room_id
         join public.stock_movements sm on sm.preparation_id = wp.id and sm.type = 'consume'
         join public.inventory_items ii on ii.id = sm.item_id
         where rr.room_id = ro.id and wp.reversed_at is null and rr.check_in_date >= mo.m0 and rr.check_in_date < mo.m1) welcome,
      (select coalesce(jsonb_object_agg(category, amt), '{}'::jsonb) from (
         select t.category, sum(t.amount) amt from public.transactions t
         where t.property_id = p_property and t.room_id = ro.id and t.type = 'expense' and t.voided_at is null
           and t.occurred_on >= mo.m0 and t.occurred_on < mo.m1 group by t.category) e) expenses
    from rooms ro cross join months mo),
  rows as (
    select c.*, (c.rate->>'rate')::numeric rt,
      case when c.units is not null and c.units >= 0 and (c.rate->>'rate') is not null then round(c.units * (c.rate->>'rate')::numeric, 2) end elec,
      (select coalesce(sum(v::numeric), 0) from jsonb_each_text(c.expenses) x(k, v)) exp_total
    from cells c)
  select jsonb_build_object(
    'from', to_char(m_from, 'YYYY-MM'), 'to', to_char(m_to, 'YYYY-MM'),
    'rows', coalesce(jsonb_agg(jsonb_build_object(
       'room_id', room_id, 'code', code, 'month', to_char(m0, 'YYYY-MM'), 'days', days, 'nights', nights,
       'occupancy', round(nights::numeric / days, 4),
       'income', round(income, 2), 'income_airbnb', round(income_airbnb, 2), 'missing_price', missing_price,
       'units', units, 'rate', rt, 'rate_source', rate->>'source', 'electric', elec,
       'electric_per_night', case when elec is not null and nights > 0 then round(elec / nights, 2) end,
       'welcome', round(welcome, 2), 'expenses', expenses, 'expenses_total', exp_total,
       'profit', round(income - coalesce(elec, 0) - welcome - exp_total, 2),
       'profit_complete', elec is not null and missing_price = 0
     ) order by code, m0), '[]'::jsonb),
    'unassigned_expenses', (select coalesce(jsonb_object_agg(category, amt), '{}'::jsonb) from (
       select t.category, sum(t.amount) amt from public.transactions t
       where t.property_id = p_property and t.room_id is null and t.type = 'expense' and t.voided_at is null
         and t.category in ('cleaning','laundry','supplies') and t.occurred_on >= m_from and t.occurred_on < (m_to + interval '1 month')::date
       group by t.category) e))
  into res from rows;
  return res;
end $$;

drop trigger if exists audit_utility_bills on public.utility_bills;
create trigger audit_utility_bills after insert or update or delete on public.utility_bills
  for each row execute function private.audit_row();
drop trigger if exists audit_meter_checks on public.meter_checks;
create trigger audit_meter_checks after insert or update or delete on public.meter_checks
  for each row execute function private.audit_row();

revoke all on function private.electric_rate(uuid, date) from public, anon, authenticated;
revoke all on function public.save_utility_bill(uuid, jsonb), public.void_utility_bill(uuid, text),
  public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.save_meter_check(uuid, uuid, date, numeric, text, text, text),
  public.meter_round(uuid, date, text), public.electricity_overview(uuid, date), public.daily_room_report(uuid, date, date),
  public.record_expense(uuid, jsonb), public.generate_bills(uuid, date) from public, anon;
grant execute on function public.save_utility_bill(uuid, jsonb), public.void_utility_bill(uuid, text),
  public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.save_meter_check(uuid, uuid, date, numeric, text, text, text),
  public.meter_round(uuid, date, text), public.electricity_overview(uuid, date), public.daily_room_report(uuid, date, date),
  public.record_expense(uuid, jsonb), public.generate_bills(uuid, date) to authenticated;
commit;
select 'HostFlow building electric upgrade OK' as result;

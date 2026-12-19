-- HostFlow Phase 2B: อัปเกรดฐานข้อมูลที่ติดตั้ง Phase 2A แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0012* และ *0013* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261222000012_phase2b.sql =====
-- =====================================================================
-- HostFlow · Phase 2B: billing rules per room / per lease, contract terms and documents,
-- signed contract files, data reconciliation, Excel import (bill history + opening meters),
-- late-fee suggestions and deposit deduction presets.
--
-- Safety rules kept from earlier phases:
--   * nothing here charges a late fee or deducts a deposit by itself (owner confirms every step)
--   * old bills from Excel go to legacy_bills: they are NEVER receivables or income
--   * opening meter readings never create a bill; months before monthly_billing_from cannot be billed
--   * every change is audited; files are encrypted inside the database
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Billing rules: building default -> room -> lease (the most specific wins)
-- ---------------------------------------------------------------------
alter table public.properties
  add column water_mode_default   text not null default 'flat' check (water_mode_default in ('flat','metered','per_person','none')),
  add column water_per_person     numeric(12,2) check (water_per_person is null or water_per_person >= 0),
  add column prorate_mode         text not null default 'days' check (prorate_mode in ('days','daily_rate','none')),
  add column prorate_daily_rate   numeric(12,2) check (prorate_daily_rate is null or prorate_daily_rate >= 0),
  -- water / common fee in a part month: full, half (what the Excel file did), by days, or not charged
  add column partial_month_fees   text not null default 'full' check (partial_month_fees in ('full','half','days','none')),
  -- first month HostFlow may bill monthly tenants (months before it were billed in the old system)
  add column monthly_billing_from date check (monthly_billing_from is null or extract(day from monthly_billing_from) = 1),
  -- late fee: off, or "suggest" (shows a suggested amount; the owner adds it by hand). There is no automatic mode yet.
  add column late_fee_mode        text not null default 'off' check (late_fee_mode in ('off','suggest')),
  add column late_fee_per_day     numeric(12,2) check (late_fee_per_day is null or late_fee_per_day >= 0),
  add column late_fee_grace_days  int not null default 0 check (late_fee_grace_days between 0 and 60),
  add column late_fee_max         numeric(12,2) check (late_fee_max is null or late_fee_max >= 0),
  -- contract template values (printed on the lease contract)
  add column contract_landlord_name    text,
  add column contract_landlord_address text,
  add column contract_place            text,
  add column contract_term_months      int not null default 3 check (contract_term_months between 1 and 60),
  add column contract_notice_days      int not null default 30 check (contract_notice_days between 0 and 365),
  add column utility_notice_day        int check (utility_notice_day is null or utility_notice_day between 1 and 31),
  -- only a warning on the move-out screen; nothing is forfeited automatically
  add column early_exit_forfeit        boolean not null default true;

alter table public.rooms
  add column water_mode          text check (water_mode is null or water_mode in ('flat','metered','per_person','none')),
  add column water_flat          numeric(12,2) check (water_flat is null or water_flat >= 0),
  add column water_per_person    numeric(12,2) check (water_per_person is null or water_per_person >= 0),
  add column electric_unit_price numeric(12,2) check (electric_unit_price is null or electric_unit_price >= 0),
  add column common_fee          numeric(12,2) check (common_fee is null or common_fee >= 0),
  add column due_day             int check (due_day is null or due_day between 1 and 28),
  add column prorate_mode        text check (prorate_mode is null or prorate_mode in ('days','daily_rate','none')),
  add column prorate_daily_rate  numeric(12,2) check (prorate_daily_rate is null or prorate_daily_rate >= 0);

alter table public.leases drop constraint if exists leases_water_mode_check;
alter table public.leases alter column water_mode drop not null, alter column water_mode drop default;
alter table public.leases
  add constraint leases_water_mode_check check (water_mode is null or water_mode in ('flat','metered','per_person','none')),
  add column water_per_person   numeric(12,2) check (water_per_person is null or water_per_person >= 0),
  add column prorate_mode       text check (prorate_mode is null or prorate_mode in ('days','daily_rate','none')),
  add column prorate_daily_rate numeric(12,2) check (prorate_daily_rate is null or prorate_daily_rate >= 0),
  add column occupants          int check (occupants is null or occupants between 1 and 20),
  -- fields still waiting for the owner to confirm (shown as "รอยืนยัน" instead of a value)
  add column pending_fields     text[] not null default '{}';

-- Leases imported from the old web system used a placeholder start date and no deposit: mark them pending.
update public.leases set pending_fields = array['start_date','deposit_amount','deposit_received','occupants']
 where note = 'นำเข้าจากระบบเดิม' and pending_fields = '{}';

-- Effective rules for one lease, with where each value came from.
create or replace function private.lease_rules(p_lease uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'water_mode',          coalesce(l.water_mode, r.water_mode, p.water_mode_default),
    'water_mode_src',      case when l.water_mode is not null then 'lease' when r.water_mode is not null then 'room' else 'property' end,
    'water_flat',          coalesce(l.water_flat, r.water_flat, p.water_flat_fee),
    'water_per_person',    coalesce(l.water_per_person, r.water_per_person, p.water_per_person),
    'water_unit_price',    coalesce(l.water_unit_price, p.water_unit_price),
    'electric_unit_price', coalesce(l.electric_unit_price, r.electric_unit_price, p.electric_unit_price),
    'electric_src',        case when l.electric_unit_price is not null then 'lease' when r.electric_unit_price is not null then 'room' else 'property' end,
    'common_fee',          coalesce(l.common_fee, r.common_fee, p.common_fee),
    'common_src',          case when l.common_fee is not null then 'lease' when r.common_fee is not null then 'room' else 'property' end,
    'prorate_mode',        coalesce(l.prorate_mode, case when not l.prorate then 'none' end, r.prorate_mode, p.prorate_mode),
    'prorate_src',         case when l.prorate_mode is not null or not l.prorate then 'lease' when r.prorate_mode is not null then 'room' else 'property' end,
    'prorate_daily_rate',  coalesce(l.prorate_daily_rate, r.prorate_daily_rate, p.prorate_daily_rate),
    'partial_month_fees',  p.partial_month_fees,
    'due_day',             l.due_day,
    'occupants',           l.occupants)
  from public.leases l join public.rooms r on r.id = l.room_id join public.properties p on p.id = l.property_id
  where l.id = p_lease
$$;

create or replace function public.lease_rules(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pid uuid;
begin
  select property_id into pid from public.leases where id = p_lease;
  if pid is null then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(pid, 'guests') or private.can(pid, 'finance_view')) then raise exception 'forbidden' using errcode = '42501'; end if;
  return private.lease_rules(p_lease);
end $$;

-- Bill lines, now using the effective rules (per-person water, daily-rate part months, part-month fees).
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
              'ค่าน้ำ ' || occ || ' คน · Water (' || occ || ' persons)' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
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

-- Billing start guard: months already billed in the old system cannot be billed again here.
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
  for l in select * from public.leases
           where property_id = p_property and status in ('active','notice','ended')
             and start_date < m1 and coalesce(move_out_date, m1) > m0
           order by lease_no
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

-- Create lease: water mode and due day now follow the room / building unless the lease sets them.
create or replace function public.create_lease(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  room uuid := private.try_uuid(p->>'room_id');
  rm record; lid uuid; gid uuid; yr int; seq int; t jsonb := p->'tenant'; c jsonb; m0 date; mid uuid; v numeric; k text;
  sd date; ed date; rent numeric; dep numeric;
begin
  if not (private.can(p_property, 'guests') and private.can(p_property, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  select * into rm from public.rooms where id = room and property_id = p_property;
  if not found then raise exception 'room not found' using errcode = 'P0002'; end if;
  if rm.rental_mode = 'storage' then raise exception 'this room is not rentable' using errcode = 'P0001'; end if;
  if coalesce(btrim(t->>'full_name'), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  begin sd := (p->>'start_date')::date; ed := nullif(p->>'end_date','')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if sd is null then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if ed is not null and ed <= sd then raise exception 'end date must be after start date' using errcode = 'P0001'; end if;
  rent := private.money_or_null(p->>'monthly_rent');
  if rent is null then raise exception 'rent is required' using errcode = 'P0001'; end if;
  dep := coalesce(private.money_or_null(p->>'deposit_amount'), 0);

  yr := extract(year from sd)::int;
  insert into public.lease_sequences(property_id, year, last_value) values (p_property, yr, 1)
  on conflict (property_id, year) do update set last_value = public.lease_sequences.last_value + 1 returning last_value into seq;

  insert into public.leases(property_id, room_id, lease_no, status, start_date, end_date, monthly_rent, deposit_amount,
      due_day, water_mode, water_flat, water_unit_price, electric_unit_price, common_fee, prorate, note, moved_in_at)
  values (p_property, room, 'L' || yr || '-' || lpad(seq::text, 3, '0'), 'active', sd, ed, rent, dep,
      coalesce(nullif(p->>'due_day','')::int, rm.due_day, (select bill_due_day from public.properties where id = p_property)),
      nullif(p->>'water_mode',''),   -- empty = follow the room / building default
      private.money_or_null(p->>'water_flat'), private.money_or_null(p->>'water_unit_price'),
      private.money_or_null(p->>'electric_unit_price'), private.money_or_null(p->>'common_fee'),
      coalesce((p->>'prorate')::boolean, true), nullif(btrim(p->>'note'), ''),
      case when sd <= private.today_at(p_property) then now() end)
  returning id into lid;

  insert into public.guests(property_id, full_name, nationality, phone)
  values (p_property, btrim(t->>'full_name'), nullif(upper(btrim(t->>'nationality')), ''), nullif(btrim(t->>'phone'), ''))
  returning id into gid;
  insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary) values (p_property, lid, gid, true);
  for c in select * from jsonb_array_elements(coalesce(p->'co_tenants', '[]'::jsonb)) loop
    if coalesce(btrim(c->>'full_name'), '') <> '' then
      insert into public.guests(property_id, full_name, nationality)
      values (p_property, btrim(c->>'full_name'), nullif(upper(btrim(c->>'nationality')), '')) returning id into gid;
      insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary) values (p_property, lid, gid, false);
    end if;
  end loop;

  -- move-in meter readings
  m0 := date_trunc('month', sd)::date;
  foreach k in array array['electric','water'] loop
    v := private.money_or_null(p->'move_in_readings'->>k);
    if v is not null then
      select id into mid from public.meters where room_id = room and kind = k and active;
      if mid is null then
        insert into public.meters(property_id, room_id, kind) values (p_property, room, k) returning id into mid;
      end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading)
      values (p_property, mid, m0, 'move_in', v);
    end if;
  end loop;

  if p ? 'deposit_received' and private.money_or_null(p->'deposit_received'->>'amount') is not null then
    perform public.deposit_receive(lid, p->'deposit_received');
  end if;
  update public.rooms set rental_mode = 'monthly' where id = room and rental_mode = 'daily'
    and not exists (select 1 from public.reservation_rooms rr where rr.room_id = room and rr.active and rr.check_out_date > sd);
  perform private.audit(p_property, 'create_lease', 'leases', lid::text, null,
    jsonb_build_object('room', rm.code, 'start_date', sd, 'end_date', ed, 'monthly_rent', rent, 'deposit_amount', dep));
  return lid;
end $$;

-- Change a lease's own rules / facts. p keys present = changed ('' = back to the room/building default).
-- Confirming a pending field removes it from pending_fields.
create or replace function public.update_lease_rules(p_lease uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare l record; nl record; k text; pend text[];
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(l.property_id, 'guests') and private.can(l.property_id, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if p ? 'water_mode' and nullif(p->>'water_mode','') is not null and p->>'water_mode' not in ('flat','metered','per_person','none') then
    raise exception 'invalid water mode' using errcode = 'P0001'; end if;
  if p ? 'prorate_mode' and nullif(p->>'prorate_mode','') is not null and p->>'prorate_mode' not in ('days','daily_rate','none') then
    raise exception 'invalid prorate mode' using errcode = 'P0001'; end if;
  update public.leases set
    water_mode         = case when p ? 'water_mode' then nullif(p->>'water_mode','') else water_mode end,
    water_flat         = case when p ? 'water_flat' then private.money_or_null(p->>'water_flat') else water_flat end,
    water_per_person   = case when p ? 'water_per_person' then private.money_or_null(p->>'water_per_person') else water_per_person end,
    electric_unit_price= case when p ? 'electric_unit_price' then private.money_or_null(p->>'electric_unit_price') else electric_unit_price end,
    common_fee         = case when p ? 'common_fee' then private.money_or_null(p->>'common_fee') else common_fee end,
    prorate_mode       = case when p ? 'prorate_mode' then nullif(p->>'prorate_mode','') else prorate_mode end,
    prorate            = case when p ? 'prorate_mode' then true else prorate end,
    prorate_daily_rate = case when p ? 'prorate_daily_rate' then private.money_or_null(p->>'prorate_daily_rate') else prorate_daily_rate end,
    occupants          = case when p ? 'occupants' then nullif(p->>'occupants','')::int else occupants end,
    due_day            = case when p ? 'due_day' and nullif(p->>'due_day','') is not null then (p->>'due_day')::int else due_day end
  where id = l.id returning * into nl;
  -- confirmations
  pend := l.pending_fields;
  for k in select jsonb_array_elements_text(coalesce(p->'confirm', '[]'::jsonb)) loop
    pend := array_remove(pend, k);
  end loop;
  if p ? 'occupants' and nl.occupants is not null then pend := array_remove(pend, 'occupants'); end if;
  if pend is distinct from l.pending_fields then update public.leases set pending_fields = pend where id = l.id; end if;
  perform private.audit(l.property_id, 'update_lease_rules', 'leases', l.id::text,
    to_jsonb(l) - 'note', to_jsonb(nl) - 'note' || jsonb_build_object('pending_fields', pend));
exception when invalid_text_representation then raise exception 'invalid number' using errcode = 'P0001';
end $$;

-- Owner-confirmed correction of the lease facts that the import guessed (start date, rent, end date, deposit).
create or replace function public.correct_lease_facts(p_lease uuid, p jsonb, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare l record; nl record; sd date; ed date; pend text[];
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(l.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  if l.status not in ('active','notice') then raise exception 'this lease is not active' using errcode = 'P0001'; end if;
  begin
    sd := case when p ? 'start_date' then (p->>'start_date')::date else l.start_date end;
    ed := case when p ? 'end_date' then nullif(p->>'end_date','')::date else l.end_date end;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if ed is not null and ed <= sd then raise exception 'end date must be after start date' using errcode = 'P0001'; end if;
  if p ? 'start_date' and exists (select 1 from public.invoices where lease_id = l.id and status not in ('draft','void') and period_month < date_trunc('month', sd)) then
    raise exception 'there are issued bills before the new start date; void them first' using errcode = 'P0001'; end if;
  update public.leases set start_date = sd, end_date = ed,
         monthly_rent = case when p ? 'monthly_rent' then coalesce(private.money_or_null(p->>'monthly_rent'), monthly_rent) else monthly_rent end,
         deposit_amount = case when p ? 'deposit_amount' then coalesce(private.money_or_null(p->>'deposit_amount'), deposit_amount) else deposit_amount end
   where id = l.id returning * into nl;
  pend := l.pending_fields;
  if p ? 'start_date' then pend := array_remove(pend, 'start_date'); end if;
  if p ? 'deposit_amount' then pend := array_remove(pend, 'deposit_amount'); end if;
  update public.leases set pending_fields = pend where id = l.id;
  -- the first contract term follows the corrected facts
  update public.lease_terms set start_date = sd, end_date = ed, monthly_rent = nl.monthly_rent, deposit_amount = nl.deposit_amount
   where lease_id = l.id and term_no = (select max(term_no) from public.lease_terms where lease_id = l.id) and kind = 'original';
  perform private.audit(l.property_id, 'correct_lease_facts', 'leases', l.id::text,
    jsonb_build_object('start_date', l.start_date, 'end_date', l.end_date, 'monthly_rent', l.monthly_rent, 'deposit_amount', l.deposit_amount),
    jsonb_build_object('start_date', sd, 'end_date', ed, 'monthly_rent', nl.monthly_rent, 'deposit_amount', nl.deposit_amount, 'reason', p_reason));
end $$;

-- ---------------------------------------------------------------------
-- 2. Contract terms (first contract + each renewal) and signed contract files
-- ---------------------------------------------------------------------
create table public.lease_terms (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  lease_id        uuid not null,
  term_no         int not null,
  kind            text not null check (kind in ('original','renewal')),
  start_date      date not null,
  end_date        date,
  monthly_rent    numeric(12,2) not null check (monthly_rent >= 0),
  deposit_amount  numeric(12,2) not null default 0 check (deposit_amount >= 0),
  signed_on       date,
  note            text,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  check (end_date is null or end_date > start_date),
  unique (lease_id, term_no),
  unique (property_id, id)
);

insert into public.lease_terms(property_id, lease_id, term_no, kind, start_date, end_date, monthly_rent, deposit_amount, created_by, created_at)
select property_id, id, 1, 'original', start_date, end_date, monthly_rent, deposit_amount, created_by, created_at from public.leases;

create or replace function private.lease_first_term()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.lease_terms(property_id, lease_id, term_no, kind, start_date, end_date, monthly_rent, deposit_amount)
  values (new.property_id, new.id, 1, 'original', new.start_date, new.end_date, new.monthly_rent, new.deposit_amount);
  return null;
end $$;
create trigger lease_first_term after insert on public.leases for each row execute function private.lease_first_term();

-- Renew: also records the new term so the renewal contract can be printed and signed.
create or replace function public.renew_lease(p_lease uuid, p_end date, p_rent numeric, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare l record; n int;
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(l.property_id, 'guests') and private.can(l.property_id, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if l.status not in ('active','notice') then raise exception 'only an active lease can be renewed' using errcode = 'P0001'; end if;
  if p_end is not null and p_end <= greatest(l.start_date, coalesce(l.end_date, l.start_date)) then
    raise exception 'new end date must be after the current one' using errcode = 'P0001'; end if;
  if p_rent is not null then perform private.check_money(p_rent); end if;
  update public.leases set end_date = p_end, monthly_rent = coalesce(p_rent, monthly_rent), status = 'active', move_out_date = null,
         note = coalesce(nullif(btrim(p_note), ''), note)
   where id = l.id;
  select coalesce(max(term_no), 0) + 1 into n from public.lease_terms where lease_id = l.id;
  insert into public.lease_terms(property_id, lease_id, term_no, kind, start_date, end_date, monthly_rent, deposit_amount, note)
  values (l.property_id, l.id, n, 'renewal',
          coalesce(l.end_date + 1, private.today_at(l.property_id)), p_end, coalesce(p_rent, l.monthly_rent), l.deposit_amount,
          nullif(btrim(p_note), ''));
  perform private.audit(l.property_id, 'renew_lease', 'leases', l.id::text,
    jsonb_build_object('end_date', l.end_date, 'monthly_rent', l.monthly_rent),
    jsonb_build_object('end_date', p_end, 'monthly_rent', coalesce(p_rent, l.monthly_rent), 'note', p_note, 'term_no', n));
end $$;

-- Signed contracts: encrypted file in secure_files, readable by the owner or an admin given the "contracts" flag.
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check check (kind in ('slip','id_photo','contract'));
alter table public.secure_files drop constraint if exists secure_files_size_bytes_check;
alter table public.secure_files add constraint secure_files_size_bytes_check
  check (size_bytes between 1 and case when kind = 'contract' then 10485760 else 3145728 end);

create or replace function private.store_file(p_property uuid, p_kind text, p_mime text, p_b64 text, p_purge date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare raw bytea; fid uuid;
begin
  if p_b64 is null or p_b64 = '' then return null; end if;
  begin raw := decode(p_b64, 'base64'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if length(raw) > (case when p_kind = 'contract' then 10485760 else 3145728 end) then raise exception 'file is too large' using errcode = 'P0001'; end if;
  if p_mime not in ('image/jpeg','image/png','image/webp','application/pdf') then raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc, purge_after)
  values (p_property, p_kind, p_mime, length(raw), extensions.digest(raw, 'sha256'),
          extensions.pgp_sym_encrypt_bytea(raw, private.data_key()), p_purge)
  returning id into fid;
  return fid;
end $$;

create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

create table public.lease_files (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  lease_id      uuid not null,
  term_id       uuid,
  file_id       uuid not null,
  label         text not null default 'signed_contract' check (label in ('signed_contract','other')),
  file_name     text,
  uploaded_by   uuid default auth.uid(),
  uploaded_at   timestamptz not null default now(),
  removed_at    timestamptz,
  removed_reason text,
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, term_id) references public.lease_terms(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id),
  check (removed_at is null or length(btrim(coalesce(removed_reason,''))) > 0)
);

create or replace function public.attach_lease_file(p_lease uuid, p_term uuid, p_mime text, p_b64 text, p_file_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; fid uuid; lfid uuid;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'contracts') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_term is not null and not exists (select 1 from public.lease_terms where id = p_term and lease_id = l.id) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  fid := private.store_file(l.property_id, 'contract', p_mime, p_b64, null);
  if fid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.lease_files(property_id, lease_id, term_id, file_id, file_name)
  values (l.property_id, l.id, p_term, fid, left(nullif(btrim(p_file_name), ''), 120)) returning id into lfid;
  perform private.audit(l.property_id, 'attach_lease_file', 'lease_files', lfid::text, null,
    jsonb_build_object('lease', l.lease_no, 'term', p_term));
  return lfid;
end $$;

-- Files are never deleted from here: hidden with a reason (kept for the audit trail).
create or replace function public.remove_lease_file(p_file uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare f record;
begin
  select * into f from public.lease_files where id = p_file for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(f.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.lease_files set removed_at = now(), removed_reason = btrim(p_reason) where id = f.id and removed_at is null;
  perform private.audit(f.property_id, 'remove_lease_file', 'lease_files', f.id::text, null, jsonb_build_object('reason', p_reason));
end $$;

-- Tenant address (needed on the contract): stored encrypted.
alter table public.guests add column address_enc bytea;

create or replace function public.set_tenant_address(p_guest uuid, p_address text)
returns void language plpgsql security definer set search_path = '' as $$
declare g record;
begin
  select * into g from public.guests where id = p_guest;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(g.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(coalesce(p_address, '')) > 400 then raise exception 'address is too long' using errcode = 'P0001'; end if;
  update public.guests set address_enc = case when nullif(btrim(p_address), '') is null then null
         else extensions.pgp_sym_encrypt(btrim(p_address), private.data_key()) end where id = g.id;
  perform private.audit(g.property_id, 'set_tenant_address', 'guests', g.id::text, null, jsonb_build_object('has_address', nullif(btrim(p_address), '') is not null));
end $$;

-- Everything a contract / renewal needs, for one term. Reading the address is logged.
create or replace function public.lease_doc(p_term uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t record; l record; pr record; rm record; g record; addr text; co jsonb;
begin
  select * into t from public.lease_terms where id = p_term;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(t.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into l from public.leases where id = t.lease_id;
  select * into pr from public.properties where id = t.property_id;
  select * into rm from public.rooms where id = l.room_id;
  select gg.* into g from public.lease_occupants o join public.guests gg on gg.id = o.guest_id where o.lease_id = l.id and o.is_primary;
  if g.address_enc is not null then addr := extensions.pgp_sym_decrypt(g.address_enc, private.data_key()); end if;
  select coalesce(jsonb_agg(gg.full_name order by gg.full_name), '[]'::jsonb) into co
    from public.lease_occupants o join public.guests gg on gg.id = o.guest_id where o.lease_id = l.id and not o.is_primary;
  perform private.audit(t.property_id, 'print_lease', 'lease_terms', t.id::text, null, jsonb_build_object('lease', l.lease_no));
  return jsonb_build_object(
    'term', to_jsonb(t), 'lease_no', l.lease_no, 'room', rm.code, 'floor', rm.floor,
    'tenant', jsonb_build_object('full_name', g.full_name, 'address', addr, 'nationality', g.nationality),
    'co_tenants', co, 'rules', private.lease_rules(l.id),
    'property', jsonb_build_object('name', pr.name, 'legal_name', pr.legal_name, 'address', pr.address, 'phone', pr.phone,
       'landlord_name', pr.contract_landlord_name, 'landlord_address', pr.contract_landlord_address,
       'place', pr.contract_place, 'notice_days', pr.contract_notice_days, 'utility_notice_day', pr.utility_notice_day,
       'early_exit_forfeit', pr.early_exit_forfeit, 'house_rules_th', pr.house_rules_th, 'house_rules_en', pr.house_rules_en,
       'late_fee_mode', pr.late_fee_mode, 'late_fee_per_day', pr.late_fee_per_day));
end $$;

-- Deposit refund statement for a lease (what was received, each deduction, what was paid back).
create or replace function public.deposit_doc(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare l record; pr record;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into pr from public.properties where id = l.property_id;
  return jsonb_build_object(
    'lease_no', l.lease_no, 'room', (select code from public.rooms where id = l.room_id),
    'tenant', private.lease_tenant_name(l.id), 'start_date', l.start_date, 'move_out_date', l.move_out_date,
    'deposit_amount', l.deposit_amount, 'status', l.status,
    'property', jsonb_build_object('name', pr.name, 'legal_name', pr.legal_name, 'address', pr.address, 'phone', pr.phone,
       'payee', pr.receipt_payee_name),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('entry', d.entry, 'kind', d.kind, 'delta', d.delta, 'date', d.entry_date,
                 'note', d.note, 'reversed', exists (select 1 from public.deposit_ledger x where x.reverses_id = d.id)) order by d.entry_date, d.created_at)
               from public.deposit_ledger d where d.lease_id = l.id and d.entry <> 'reversal'), '[]'::jsonb),
    'balance', coalesce((select sum(delta) from public.deposit_ledger where lease_id = l.id), 0));
end $$;

-- ---------------------------------------------------------------------
-- 3. Deposit deduction presets (editable list; picking one only fills the form)
-- ---------------------------------------------------------------------
create table public.deposit_deduction_presets (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  name_th      text not null check (length(btrim(name_th)) between 1 and 80),
  name_en      text,
  amount       numeric(12,2) not null check (amount >= 0),
  active       boolean not null default true,
  sort         int not null default 0,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4. Late fee suggestions (nothing is charged here)
-- ---------------------------------------------------------------------
create or replace function public.late_fee_suggestions(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pr record; today date;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into pr from public.properties where id = p_property;
  today := private.today_at(p_property);
  if pr.late_fee_mode <> 'suggest' or pr.late_fee_per_day is null then
    return jsonb_build_object('mode', pr.late_fee_mode, 'rows', '[]'::jsonb);
  end if;
  return jsonb_build_object('mode', pr.late_fee_mode, 'per_day', pr.late_fee_per_day, 'grace', pr.late_fee_grace_days, 'max', pr.late_fee_max,
    'rows', coalesce((select jsonb_agg(x order by x->>'due_date') from (
      select jsonb_build_object('invoice_id', b.invoice_id, 'invoice_no', b.invoice_no, 'lease_id', b.lease_id,
        'room', (select r.code from public.leases l join public.rooms r on r.id = l.room_id where l.id = b.lease_id),
        'due_date', b.due_date, 'balance', b.balance,
        'days_late', today - b.due_date - pr.late_fee_grace_days,
        'suggested', case when pr.late_fee_max is null then (today - b.due_date - pr.late_fee_grace_days) * pr.late_fee_per_day
                          else least(pr.late_fee_max, (today - b.due_date - pr.late_fee_grace_days) * pr.late_fee_per_day) end) x
      from public.invoice_balances b
      where b.property_id = p_property and b.kind = 'monthly' and b.status in ('issued','partial') and b.source = 'hostflow'
        and b.balance > 0 and today - b.due_date - pr.late_fee_grace_days > 0) s), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 5. Old bills from Excel: history only, never income or receivables
-- ---------------------------------------------------------------------
create table public.legacy_bills (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  room_code        text not null,
  period_month     date not null check (extract(day from period_month) = 1),
  rent             numeric(12,2),
  water            numeric(12,2),
  electric_prev    numeric(12,2),
  electric_curr    numeric(12,2),
  electric_amount  numeric(12,2),
  common_fee       numeric(12,2),
  total            numeric(12,2),
  occupied         boolean not null default true,
  legacy_note      text,
  status           text not null default 'unverified' check (status in ('unverified','confirmed_paid','confirmed_unpaid','ignored')),
  status_note      text,
  status_by        uuid,
  status_at        timestamptz,
  import_job_id    uuid,
  file_name        text,
  created_at       timestamptz not null default now(),
  foreign key (property_id, import_job_id) references public.import_jobs(property_id, id),
  unique (property_id, room_code, period_month)
);

create or replace function public.legacy_bill_set_status(p_bill uuid, p_status text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.legacy_bills where id = p_bill for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(b.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('unverified','confirmed_paid','confirmed_unpaid','ignored') then raise exception 'invalid status' using errcode = 'P0001'; end if;
  if p_status in ('confirmed_paid','confirmed_unpaid') and length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'please say what the evidence is' using errcode = 'P0001'; end if;
  update public.legacy_bills set status = p_status, status_note = nullif(btrim(p_note), ''), status_by = auth.uid(), status_at = now() where id = b.id;
  perform private.audit(b.property_id, 'legacy_bill_status', 'legacy_bills', b.id::text,
    jsonb_build_object('status', b.status), jsonb_build_object('status', p_status, 'note', p_note));
end $$;

-- Meter readings carried over from the old system are marked so they never look like HostFlow bills.
alter table public.meter_readings add column source text not null default 'hostflow' check (source in ('hostflow','opening_import'));
create or replace view public.meter_readings_current with (security_invoker = true) as
  select r.* from public.meter_readings r
  where not exists (select 1 from public.meter_readings s where s.supersedes_id = r.id);

-- ---------------------------------------------------------------------
-- 6. Reconciliation evidence (what each source says per room) and owner decisions
-- ---------------------------------------------------------------------
create table public.recon_evidence (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  room_code     text not null,
  source        text not null check (source in ('excel','contract')),
  ref           text not null,                  -- file name (no path)
  as_of         date,                           -- Excel month, or contract start date
  data          jsonb not null,                 -- {tenant_name, monthly_rent, start_date, end_date, deposit_amount, ...}
  import_job_id uuid,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  foreign key (property_id, import_job_id) references public.import_jobs(property_id, id),
  unique (property_id, room_code, source, ref)
);

create table public.recon_decisions (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  room_code    text not null,
  field        text not null check (field in ('tenant','monthly_rent','start_date','end_date','occupants','deposit_amount',
                                                'deposit_received','meter','room_status','other')),
  choice       text not null check (choice in ('hostflow','excel','contract','custom','later')),
  value        text,
  note         text,
  applied_at   timestamptz,
  decided_by   uuid default auth.uid(),
  decided_at   timestamptz not null default now()
);
create index on public.recon_decisions (property_id, room_code, field, decided_at desc);

-- Owner saves contract facts as evidence (e.g. typed from a signed contract). Not a change to the lease.
create or replace function public.recon_add_evidence(p_property uuid, p_room text, p_source text, p_ref text, p_as_of date, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare eid uuid;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_source not in ('excel','contract') then raise exception 'invalid source' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = btrim(p_room)) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  insert into public.recon_evidence(property_id, room_code, source, ref, as_of, data)
  values (p_property, btrim(p_room), p_source, left(btrim(p_ref), 200), p_as_of, coalesce(p_data, '{}'::jsonb))
  on conflict (property_id, room_code, source, ref) do update set as_of = excluded.as_of, data = excluded.data
  returning id into eid;
  perform private.audit(p_property, 'recon_evidence', 'recon_evidence', eid::text, null,
    jsonb_build_object('room', p_room, 'source', p_source, 'ref', p_ref));
  return eid;
end $$;

-- One row per room: HostFlow now + what Excel / contracts say + decisions. The app works out the differences.
create or replace function public.reconciliation(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(row order by sort_key) from (
    select r.sort_order * 10000 + coalesce(nullif(regexp_replace(r.code, '\D', '', 'g'), '')::int, 0) as sort_key,
      jsonb_build_object(
        'room', r.code, 'room_id', r.id, 'floor', r.floor, 'rental_mode', r.rental_mode, 'room_status', r.status, 'room_rent', r.monthly_rent,
        'lease', (select jsonb_build_object('id', l.id, 'lease_no', l.lease_no, 'status', l.status, 'tenant_name', private.lease_tenant_name(l.id),
                    'monthly_rent', l.monthly_rent, 'start_date', l.start_date, 'end_date', l.end_date, 'occupants', l.occupants,
                    'people', (select count(*) from public.lease_occupants o where o.lease_id = l.id),
                    'deposit_amount', l.deposit_amount,
                    'deposit_received', (select coalesce(sum(d.delta) filter (where d.entry = 'received'), 0) from public.deposit_ledger d
                                          where d.lease_id = l.id and d.kind = 'security'),
                    'pending', to_jsonb(l.pending_fields))
                  from public.leases l where l.room_id = r.id and l.status in ('active','notice') order by l.start_date desc limit 1),
        'meter', (select jsonb_build_object('reading', mr.reading, 'month', mr.period_month, 'source', mr.source)
                  from public.meters m join public.meter_readings_current mr on mr.meter_id = m.id
                  where m.room_id = r.id and m.kind = 'electric' and m.active
                  order by private.read_order(mr.period_month, mr.read_type) desc limit 1),
        'excel', (select jsonb_build_object('ref', e.ref, 'as_of', e.as_of) || e.data from public.recon_evidence e
                  where e.property_id = r.property_id and e.room_code = r.code and e.source = 'excel' order by e.as_of desc nulls last limit 1),
        'contracts', coalesce((select jsonb_agg(jsonb_build_object('ref', e.ref, 'as_of', e.as_of) || e.data order by e.as_of desc nulls last)
                  from public.recon_evidence e where e.property_id = r.property_id and e.room_code = r.code and e.source = 'contract'), '[]'::jsonb),
        'decisions', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'field', d.field, 'choice', d.choice, 'value', d.value,
                    'note', d.note, 'applied_at', d.applied_at, 'decided_at', d.decided_at) order by d.decided_at desc)
                  from public.recon_decisions d where d.property_id = r.property_id and d.room_code = r.code), '[]'::jsonb)
      ) as row
    from public.rooms r where r.property_id = p_property) x), '[]'::jsonb);
end $$;

-- Owner decision for one field of one room. Recording a decision changes nothing else.
create or replace function public.recon_decide(p_property uuid, p_room text, p_field text, p_choice text, p_value text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare did uuid;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = btrim(p_room)) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  insert into public.recon_decisions(property_id, room_code, field, choice, value, note)
  values (p_property, btrim(p_room), p_field, p_choice, nullif(btrim(p_value), ''), nullif(btrim(p_note), '')) returning id into did;
  perform private.audit(p_property, 'recon_decide', 'recon_decisions', did::text, null,
    jsonb_build_object('room', p_room, 'field', p_field, 'choice', p_choice, 'value', p_value));
  return did;
end $$;

-- Apply a decision to the active lease. Only simple facts are applied here; a different tenant or a
-- deposit payment is done on its own screen (move-out / new lease / deposit) so each has its own record.
create or replace function public.recon_apply(p_decision uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare d record; lid uuid;
begin
  select * into d from public.recon_decisions where id = p_decision for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if d.applied_at is not null then raise exception 'already applied' using errcode = 'P0001'; end if;
  if d.choice = 'later' then raise exception 'nothing to apply' using errcode = 'P0001'; end if;
  if d.field not in ('monthly_rent','start_date','end_date','occupants','deposit_amount') then
    raise exception 'this item is changed on its own screen' using errcode = 'P0001'; end if;
  select l.id into lid from public.leases l join public.rooms r on r.id = l.room_id
   where r.property_id = d.property_id and r.code = d.room_code and l.status in ('active','notice') order by l.start_date desc limit 1;
  if lid is null then raise exception 'no active lease in this room' using errcode = 'P0001'; end if;
  if d.choice <> 'hostflow' then
    if d.value is null and d.field <> 'end_date' then raise exception 'no value to apply' using errcode = 'P0001'; end if;
    if d.field = 'occupants' then
      perform public.update_lease_rules(lid, jsonb_build_object('occupants', d.value));
    else
      perform public.correct_lease_facts(lid, jsonb_build_object(d.field, coalesce(d.value, '')),
        'ตรวจทานข้อมูล: ' || d.choice || coalesce(' · ' || d.note, ''));
    end if;
  else
    -- keep what HostFlow has: just confirm it
    perform public.update_lease_rules(lid, jsonb_build_object('confirm', jsonb_build_array(d.field)));
  end if;
  update public.recon_decisions set applied_at = now() where id = d.id;
end $$;

-- ---------------------------------------------------------------------
-- 7. Excel import (monthly workbook): history + reconciliation evidence + optional opening meters
--    row data: {month, room, floor?, tenant_name?, rent?, water?, e_prev?, e_curr?, e_amount?, common?, total?, note?, file}
--    job.expected: {opening_meters: bool, opening_month: 'YYYY-MM-01', billing_from: 'YYYY-MM-01', recon: bool}
-- ---------------------------------------------------------------------
alter table public.import_jobs drop constraint if exists import_jobs_source_check;
alter table public.import_jobs add constraint import_jobs_source_check
  check (source in ('rooms','tenants','bookings','bills','excel_month'));

create or replace function private.excel_row_check(p_property uuid, d jsonb, p_seen text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k text; m date; n numeric; parts numeric; msg text[] := '{}';
begin
  begin m := (d->>'month')::date; exception when others then m := null; end;
  if m is null then return jsonb_build_object('action','error','message','ไม่รู้ว่าเป็นไฟล์ของเดือนไหน'); end if;
  k := btrim(coalesce(d->>'room','')) || '|' || to_char(m, 'YYYY-MM');
  if btrim(coalesce(d->>'room','')) = '' then return jsonb_build_object('action','error','message','ไม่มีเลขห้อง'); end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = btrim(d->>'room')) then
    return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง ' || (d->>'room') || ' ใน HostFlow'); end if;
  if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','ห้องเดียวกันเดือนเดียวกันซ้ำในไฟล์ที่เลือก'); end if;
  begin
    perform nullif(d->>'rent','')::numeric, nullif(d->>'water','')::numeric, nullif(d->>'e_prev','')::numeric,
            nullif(d->>'e_curr','')::numeric, nullif(d->>'e_amount','')::numeric, nullif(d->>'common','')::numeric, nullif(d->>'total','')::numeric;
  exception when others then return jsonb_build_object('action','error','key',k,'message','มีช่องที่ไม่ใช่ตัวเลข'); end;
  if nullif(d->>'e_curr','')::numeric < nullif(d->>'e_prev','')::numeric then
    msg := msg || 'เลขมิเตอร์ครั้งนี้น้อยกว่าครั้งก่อน'::text; end if;
  n := nullif(d->>'total','')::numeric;
  parts := coalesce(nullif(d->>'rent','')::numeric,0) + coalesce(nullif(d->>'water','')::numeric,0)
         + coalesce(nullif(d->>'e_amount','')::numeric,0) + coalesce(nullif(d->>'common','')::numeric,0);
  if n is not null and abs(n - parts) > 0.005 then msg := msg || ('ยอดรวมในไฟล์ ' || n || ' ไม่เท่ากับผลรวมรายการ ' || parts)::text; end if;
  if n is null and parts > 0 and coalesce(btrim(d->>'tenant_name'),'') = '' then msg := msg || 'มีค่าเช่าแต่ไม่มีชื่อผู้เช่าและไม่มียอดรวม'::text; end if;
  if exists (select 1 from public.legacy_bills where property_id = p_property and room_code = btrim(d->>'room') and period_month = m) then
    return jsonb_build_object('action','skip_duplicate','key',k,'message','มีประวัติบิลห้องนี้เดือนนี้แล้ว (นำเข้าไปก่อนหน้า)'); end if;
  return jsonb_build_object('action','create','key',k,'message', nullif(array_to_string(msg, ' · '), ''));
end $$;

-- Keep the Phase 2A checks as they are; route Excel rows to their own check.
alter function private.import_check(uuid, text, jsonb, text[]) rename to import_check_2a;
create or replace function private.import_check(p_property uuid, p_source text, d jsonb, p_seen text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_source = 'excel_month' then return private.excel_row_check(p_property, d, p_seen); end if;
  return private.import_check_2a(p_property, p_source, d, p_seen);
end $$;

-- Reconcile summary now also knows Excel totals, months and opening-meter plans.
create or replace function public.import_reconcile(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; s jsonb;
begin
  select * into j from public.import_jobs where id = p_job;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_build_object(
    'rows', count(*),
    'create', count(*) filter (where action = 'create'),
    'update', count(*) filter (where action = 'update'),
    'skip_duplicate', count(*) filter (where action = 'skip_duplicate'),
    'error', count(*) filter (where action = 'error'),
    'warnings', count(*) filter (where action = 'create' and message is not null),
    'file_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'excel_month' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end), 0),
    'create_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'excel_month' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end) filter (where action in ('create','update')), 0),
    'expected_rows', nullif(j.expected->>'rows','')::int,
    'expected_total', nullif(j.expected->>'total','')::numeric,
    'by_mode', case when j.source = 'rooms' then (select jsonb_object_agg(m, n) from (select coalesce(nullif(data->>'rental_mode',''),'monthly') m, count(*) n
                    from public.import_rows where job_id = j.id group by 1) x) end,
    'by_month', case when j.source = 'excel_month' then (select jsonb_object_agg(m, jsonb_build_object('rows', n, 'total', t)) from (
                    select left(data->>'month', 7) m, count(*) n, coalesce(sum(nullif(data->>'total','')::numeric), 0) t
                    from public.import_rows where job_id = j.id group by 1) x) end,
    'deposit_total', case when j.source = 'tenants' then coalesce(sum(nullif(data->>'deposit_amount','')::numeric), 0) end,
    'legacy_status', case when j.source = 'bills' then (select jsonb_object_agg(st, n) from (select coalesce(nullif(data->>'legacy_status',''),'-') st, count(*) n
                    from public.import_rows where job_id = j.id group by 1) x) end)
  into s from public.import_rows where job_id = j.id;
  s := s || jsonb_build_object(
    'rows_match', case when s->>'expected_rows' is null then null else (s->>'rows')::int = (s->>'expected_rows')::int end,
    'total_match', case when s->>'expected_total' is null then null else (s->>'file_total')::numeric = (s->>'expected_total')::numeric end);
  update public.import_jobs set summary = s where id = j.id;
  return s;
end $$;

-- Writes one Excel row: history (no names), evidence for the newest month, and the opening meter reading if asked.
create or replace function private.excel_row_commit(j record, r record)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d jsonb := r.data; m date := (d->>'month')::date; rm record; bid uuid; newest date; om date; mid uuid; v numeric; cur record;
begin
  select * into rm from public.rooms where property_id = j.property_id and code = btrim(d->>'room');
  insert into public.legacy_bills(property_id, room_code, period_month, rent, water, electric_prev, electric_curr, electric_amount,
                                  common_fee, total, occupied, legacy_note, import_job_id, file_name)
  values (j.property_id, rm.code, m, nullif(d->>'rent','')::numeric, nullif(d->>'water','')::numeric,
          nullif(d->>'e_prev','')::numeric, nullif(d->>'e_curr','')::numeric, nullif(d->>'e_amount','')::numeric,
          nullif(d->>'common','')::numeric, nullif(d->>'total','')::numeric,
          coalesce(btrim(d->>'tenant_name'), '') <> '' or nullif(d->>'total','') is not null,
          nullif(btrim(d->>'note'), ''), j.id, left(nullif(d->>'file',''), 200))
  returning id into bid;

  select max((x.data->>'month')::date) into newest from public.import_rows x where x.job_id = j.id and x.action = 'create';
  if m = newest and coalesce((j.expected->>'recon')::boolean, true) then
    delete from public.recon_evidence where property_id = j.property_id and room_code = rm.code and source = 'excel' and as_of <= m;
    insert into public.recon_evidence(property_id, room_code, source, ref, as_of, data, import_job_id)
    values (j.property_id, rm.code, 'excel', left(coalesce(nullif(d->>'file',''), j.file_name), 200), m,
            jsonb_strip_nulls(jsonb_build_object('tenant_name', nullif(btrim(d->>'tenant_name'), ''),
              'monthly_rent', nullif(d->>'rent','')::numeric, 'water', nullif(d->>'water','')::numeric,
              'common_fee', nullif(d->>'common','')::numeric, 'meter_prev', nullif(d->>'e_prev','')::numeric,
              'meter_curr', nullif(d->>'e_curr','')::numeric, 'total', nullif(d->>'total','')::numeric,
              'note', nullif(btrim(d->>'note'), ''))), j.id)
    on conflict (property_id, room_code, source, ref) do update set as_of = excluded.as_of, data = excluded.data, import_job_id = excluded.import_job_id;
  end if;

  if coalesce((j.expected->>'opening_meters')::boolean, false) and m = newest then
    om := date_trunc('month', coalesce(nullif(j.expected->>'opening_month','')::date, m))::date;
    v := nullif(d->>'e_curr','')::numeric;
    if v is not null then
      select id into mid from public.meters where room_id = rm.id and kind = 'electric' and active;
      if mid is null then insert into public.meters(property_id, room_id, kind) values (j.property_id, rm.id, 'electric') returning id into mid; end if;
      select * into cur from public.meter_readings_current where meter_id = mid and period_month = om and read_type = 'regular';
      if not found then
        insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, reason, source)
        values (j.property_id, mid, om, 'regular', v, 'ยกมาจาก Excel: ' || left(coalesce(nullif(d->>'file',''), j.file_name), 120), 'opening_import');
      end if;   -- a reading already in HostFlow for that month is kept as it is (shown as a difference)
    end if;
  end if;
  return bid;
end $$;

-- Phase 2A commit is kept for rooms / tenants / bookings / bills; Excel rows are written here.
alter function public.import_commit(uuid) rename to import_commit_2a;
revoke all on function public.import_commit_2a(uuid) from public, anon, authenticated;
create or replace function public.import_commit(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; r record; c jsonb; seen text[] := '{}'; tid uuid; n int := 0; bf date; res jsonb;
begin
  select * into j from public.import_jobs where id = p_job for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if j.source <> 'excel_month' then
    res := public.import_commit_2a(p_job);
    -- tenants from the old system: facts without proof stay "pending" until the owner confirms them
    if j.source = 'tenants' then
      update public.leases l set pending_fields = array_remove(array['start_date','deposit_amount','deposit_received','occupants'],
               case when nullif(r2.data->>'deposit_received','') is not null then 'deposit_received' end)
        from public.import_rows r2 where r2.job_id = j.id and r2.target_id = l.id;
    end if;
    return res;
  end if;
  if j.status <> 'preview' then raise exception 'this import is already finished' using errcode = 'P0001'; end if;
  for r in select * from public.import_rows where job_id = j.id order by row_no loop
    c := private.import_check(j.property_id, j.source, r.data, seen);
    if c->>'action' is distinct from r.action then
      raise exception 'data changed since preview (row %); make a new preview', r.row_no using errcode = 'P0001'; end if;
    if c->>'key' is not null and c->>'action' <> 'error' then seen := seen || (c->>'key'); end if;
    if r.action <> 'create' then continue; end if;
    tid := private.excel_row_commit(j, r);
    update public.import_rows set target_id = tid where id = r.id;
    n := n + 1;
  end loop;
  -- the first month HostFlow bills (only moves forward, never back)
  if nullif(j.expected->>'billing_from','') is not null then
    bf := date_trunc('month', (j.expected->>'billing_from')::date)::date;
    update public.properties set monthly_billing_from = bf
     where id = j.property_id and (monthly_billing_from is null or monthly_billing_from < bf);
  end if;
  update public.import_jobs set status = 'committed', committed_at = now() where id = j.id;
  perform private.audit(j.property_id, 'import_commit', 'import_jobs', j.id::text, null,
    jsonb_build_object('source', j.source, 'written', n, 'file', j.file_name));
  return jsonb_build_object('written', n);
end $$;

-- Excel rows carry tenant names: once committed, keep only room/month/amounts in import_rows.
create or replace function public.import_forget_names(p_job uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare j record;
begin
  select * into j from public.import_jobs where id = p_job;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.import_rows set data = data - 'tenant_name' - 'address' where job_id = j.id and j.status = 'committed';
end $$;

-- ---------------------------------------------------------------------
-- RLS / privileges
-- ---------------------------------------------------------------------
alter table public.lease_terms enable row level security;               alter table public.lease_terms force row level security;
alter table public.lease_files enable row level security;               alter table public.lease_files force row level security;
alter table public.deposit_deduction_presets enable row level security; alter table public.deposit_deduction_presets force row level security;
alter table public.legacy_bills enable row level security;              alter table public.legacy_bills force row level security;
alter table public.recon_evidence enable row level security;            alter table public.recon_evidence force row level security;
alter table public.recon_decisions enable row level security;           alter table public.recon_decisions force row level security;

create policy lt_read on public.lease_terms for select to authenticated using (private.can(property_id,'guests') or private.can(property_id,'finance_view'));
create policy lf_read on public.lease_files for select to authenticated using (private.can(property_id,'contracts'));
create policy ddp_read on public.deposit_deduction_presets for select to authenticated using (private.can(property_id,'finance_view'));
create policy ddp_write on public.deposit_deduction_presets for all to authenticated
  using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy lb_read on public.legacy_bills for select to authenticated using (private.is_owner(property_id));
create policy re_read on public.recon_evidence for select to authenticated using (private.is_owner(property_id));
create policy rd_read on public.recon_decisions for select to authenticated using (private.is_owner(property_id));

revoke insert, update, delete on public.lease_terms, public.lease_files, public.legacy_bills, public.recon_evidence, public.recon_decisions
  from authenticated, anon;
revoke all on public.lease_terms, public.lease_files, public.deposit_deduction_presets, public.legacy_bills,
  public.recon_evidence, public.recon_decisions from anon;

create trigger audit_lease_terms after insert or update or delete on public.lease_terms for each row execute function private.audit_row();
create trigger audit_ddp after insert or update or delete on public.deposit_deduction_presets for each row execute function private.audit_row();
create trigger audit_legacy_bills after insert or update or delete on public.legacy_bills for each row execute function private.audit_row();

revoke all on function private.lease_rules(uuid) from public, anon;
revoke all on function private.import_check_2a(uuid, text, jsonb, text[]) from public, anon;
revoke all on function private.excel_row_check(uuid, jsonb, text[]) from public, anon;
revoke all on function private.excel_row_commit(record, record) from public, anon;
revoke all on function private.lease_first_term() from public, anon;
do $$
declare f text;
begin
  foreach f in array array['public.lease_rules(uuid)','public.update_lease_rules(uuid, jsonb)','public.correct_lease_facts(uuid, jsonb, text)',
    'public.renew_lease(uuid, date, numeric, text)','public.attach_lease_file(uuid, uuid, text, text, text)','public.remove_lease_file(uuid, text)',
    'public.set_tenant_address(uuid, text)','public.lease_doc(uuid)','public.deposit_doc(uuid)','public.late_fee_suggestions(uuid)',
    'public.legacy_bill_set_status(uuid, text, text)','public.recon_add_evidence(uuid, text, text, text, date, jsonb)',
    'public.reconciliation(uuid)','public.recon_decide(uuid, text, text, text, text, text)','public.recon_apply(uuid)',
    'public.import_commit(uuid)','public.import_reconcile(uuid)','public.import_forget_names(uuid)','public.generate_bills(uuid, date)',
    'public.file_get(uuid)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ===== 20261223000013_confirmed_rules.sql =====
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
commit;
select 'HostFlow Phase 2B upgrade OK' as result;

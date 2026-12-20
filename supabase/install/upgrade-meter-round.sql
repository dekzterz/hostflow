-- HostFlow จดมิเตอร์ผ่านมือถือ: อัปเกรดฐานข้อมูลที่ติดตั้งรายงานตามช่วงวันที่แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0016* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261226000016_meter_round.sql =====
-- =====================================================================
-- HostFlow · Smart Meter Reading (manual entry, photo evidence)
--   * a meter photo is kept (encrypted) per room and month as evidence
--   * meter replacement: last number of the old meter + start of the new one, units add up correctly
--   * abnormal-use check against the last 3 months (limits editable in settings)
--   * one call for the walk-round screen: rooms, last month, units, progress, bills of the month
--   * a changed reading refreshes that room's draft bill (never an issued one)
-- AI reading is NOT part of this step (owner chose manual entry). Nothing here calls an outside service.
-- =====================================================================

-- 1. Settings (each property edits its own; no code change needed)
alter table public.properties
  add column if not exists meter_read_day          int not null default 24 check (meter_read_day between 1 and 28),
  add column if not exists meter_high_factor       numeric(5,2) not null default 2 check (meter_high_factor > 1),
  add column if not exists meter_low_factor        numeric(5,2) not null default 0.3 check (meter_low_factor >= 0 and meter_low_factor < 1),
  add column if not exists meter_max_units         int not null default 2000 check (meter_max_units > 0),
  add column if not exists meter_photo_keep_months int not null default 24 check (meter_photo_keep_months between 1 and 120);

-- 2. Meter replacement on a reading (both set, or neither)
alter table public.meter_readings
  add column if not exists replaced_old_final numeric(12,2) check (replaced_old_final is null or replaced_old_final >= 0),
  add column if not exists replaced_new_start numeric(12,2) check (replaced_new_start is null or replaced_new_start >= 0);
alter table public.meter_readings drop constraint if exists meter_replace_pair;
alter table public.meter_readings add constraint meter_replace_pair
  check ((replaced_old_final is null) = (replaced_new_start is null)
         and (replaced_new_start is null or (reading >= replaced_new_start and length(btrim(coalesce(reason,''))) > 0)));

-- the "current numbers" view lists columns fixed when it was made: rebuild it so it shows the new ones too
create or replace view public.meter_readings_current with (security_invoker = true) as
  select r.* from public.meter_readings r
  where not exists (select 1 from public.meter_readings s where s.supersedes_id = r.id);

-- 3. Meter photos (evidence). Kept per meter + month, so a corrected number keeps its photos.
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check check (kind in ('slip','id_photo','contract','meter_photo'));

create table if not exists public.meter_photos (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  meter_id      uuid not null,
  period_month  date not null check (extract(day from period_month) = 1),
  reading_id    uuid,
  file_id       uuid not null,
  taken_by      uuid default auth.uid(),
  taken_at      timestamptz not null default now(),
  foreign key (property_id, meter_id) references public.meters(property_id, id),
  foreign key (property_id, reading_id) references public.meter_readings(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id) on delete cascade
);
create index if not exists meter_photos_month on public.meter_photos (property_id, period_month);
alter table public.meter_photos enable row level security;
alter table public.meter_photos force row level security;
drop policy if exists meter_photos_read on public.meter_photos;
create policy meter_photos_read on public.meter_photos for select to authenticated using (private.is_member(property_id));
revoke all on public.meter_photos from anon;
grant select on public.meter_photos to authenticated;

create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    when 'meter_photo' then private.is_member(f.property_id)
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- 4. Units used by one reading (null when there is no earlier number)
create or replace function private.reading_units(p_reading uuid)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare r record; prev numeric;
begin
  select * into r from public.meter_readings where id = p_reading;
  if not found then return null; end if;
  prev := private.prev_reading(r.meter_id, r.period_month, r.read_type);
  if r.replaced_new_start is not null then
    return coalesce(r.replaced_old_final - prev, 0) + (r.reading - r.replaced_new_start);
  end if;
  if prev is null then return null; end if;
  return r.reading - prev;
end $$;

-- Average units of the 3 months before p_month (regular readings with a known start), null if none
create or replace function private.avg_units(p_meter uuid, p_month date)
returns numeric language sql stable security definer set search_path = '' as $$
  select round(avg(u), 2) from (
    select private.reading_units(r.id) u from public.meter_readings_current r
    where r.meter_id = p_meter and r.read_type = 'regular'
      and r.period_month >= (p_month - interval '3 months')::date and r.period_month < p_month) x
  where u is not null and u >= 0
$$;

-- 'lower' | 'zero' | 'high' | 'low' | null
create or replace function private.meter_flag(p_property uuid, p_units numeric, p_avg numeric, p_required boolean)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when p_units is null then null
    when p_units < 0 then 'lower'
    when p_units = 0 and p_required then 'zero'
    when p_avg is not null and p_avg > 0 and p_units > p_avg * pr.meter_high_factor then 'high'
    when p_avg is not null and p_avg > 0 and p_units > 0 and p_units < p_avg * pr.meter_low_factor then 'low'
    when p_avg is null and p_units > pr.meter_max_units then 'high'
    else null end
  from public.properties pr where pr.id = p_property
$$;

-- 4b. Bills: units come from private.reading_units (meter replacement aware); a lower number never makes a negative line
create or replace function private.bill_lines_for(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  i record; l record; ru jsonb; m0 date; m1 date; days int; from_d date; to_d date; used int; rent numeric; rate numeric;
  k text; mid uuid; c_id uuid; c_val numeric; c_type text; prev numeric; price numeric; base numeric; fee numeric;
  factor numeric := 1; units numeric; repl boolean; partial boolean; wmode text; pmode text; warn text[] := '{}'; occ int; fees text;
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
    -- meter replaced this month: units = (old meter last number - last month) + (new meter now - new meter start)
    units := private.reading_units(c_id);
    repl := exists (select 1 from public.meter_readings where id = c_id and replaced_new_start is not null);
    if units is null or units < 0 then
      warn := warn || (case k when 'electric' then 'เลขมิเตอร์ไฟน้อยกว่าเดือนก่อน (ตรวจเลข หรือบันทึกเปลี่ยนมิเตอร์)' else 'เลขมิเตอร์น้ำน้อยกว่าเดือนก่อน (ตรวจเลข หรือบันทึกเปลี่ยนมิเตอร์)' end);
      continue;
    end if;
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount,
                                     meter_reading_id, prev_reading, curr_reading)
    values (i.property_id, i.id, case k when 'electric' then 2 else 3 end, k,
            case k when 'electric' then 'ค่าไฟฟ้า · Electricity' else 'ค่าน้ำ · Water' end
              || case when repl then ' (เปลี่ยนมิเตอร์ · meter replaced)' else '' end,
            units, price, round(units * price, 2), c_id, prev, c_val);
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

-- 5. Refresh the draft bill (if any) of whoever rents this room in that month. Issued bills are never touched.
create or replace function private.refresh_room_drafts(p_room uuid, p_month date)
returns void language plpgsql security definer set search_path = '' as $$
declare iid uuid;
begin
  for iid in select i.id from public.invoices i join public.leases l on l.id = i.lease_id
             where l.room_id = p_room and i.period_month = p_month and i.kind = 'monthly' and i.status = 'draft'
  loop perform private.bill_lines_for(iid); end loop;
end $$;

-- 6. Table entry (old screen) keeps working; a correction keeps the meter-replacement numbers of the row it replaces.
create or replace function public.record_meter_readings(p_property uuid, p_month date, p jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare e jsonb; m0 date := date_trunc('month', p_month)::date; mid uuid; v numeric; cur record; prev numeric; why text; n int := 0; k text; rid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  for e in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    k := e->>'kind';
    if k not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
    v := private.money_or_null(e->>'reading');
    if v is null then continue; end if;
    why := nullif(btrim(e->>'reason'), '');
    if not exists (select 1 from public.rooms where id = private.try_uuid(e->>'room_id') and property_id = p_property) then
      raise exception 'room not found' using errcode = 'P0002'; end if;
    select id into mid from public.meters where room_id = (e->>'room_id')::uuid and kind = k and active;
    if mid is null then
      insert into public.meters(property_id, room_id, kind) values (p_property, (e->>'room_id')::uuid, k) returning id into mid;
    end if;
    select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
    if found and cur.reading = v then continue; end if;
    prev := private.prev_reading(mid, m0, 'regular');
    if prev is not null and v < prev and why is null and not (found and cur.replaced_new_start is not null) then
      raise exception 'reading is lower than last month' using errcode = 'P0001'; end if;
    if found then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
      if cur.replaced_new_start is not null and v < cur.replaced_new_start then
        raise exception 'reading is lower than the new meter start' using errcode = 'P0001'; end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason,
                                        replaced_old_final, replaced_new_start)
      values (p_property, mid, m0, 'regular', v, cur.id, why, cur.replaced_old_final, cur.replaced_new_start) returning id into rid;
    else
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, reason)
      values (p_property, mid, m0, 'regular', v, why) returning id into rid;
    end if;
    perform private.refresh_room_drafts((e->>'room_id')::uuid, m0);
    n := n + 1;
  end loop;
  return n;
end $$;

-- 7. Walk-round save: one room, one meter. Optional photo (stored encrypted) and optional meter replacement
--    p_replace = {"old_final": <last number on the old meter>, "new_start": <first number on the new meter, usually 0>}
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
  if not exists (select 1 from public.rooms where id = p_room and property_id = p_property and rental_mode <> 'storage') then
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
                       'replaced', old_f is not null, 'photo', fid is not null, 'changed', changed));
  return jsonb_build_object('reading_id', rid, 'changed', changed, 'photo', fid is not null,
                            'units', private.reading_units(rid));
end $$;

-- 8. The walk-round: every rentable room of the month, what was read, units, warnings, progress, bills.
--    A room counts toward "done" when someone rents it in that month (vacant rooms are optional).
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
    select r.id, r.code from public.rooms r
    where r.property_id = p_property and r.status = 'active' and r.rental_mode in ('monthly','flex')),
  ls as (
    select distinct on (l.room_id) l.room_id, l.id from public.leases l join rm on rm.id = l.room_id
    where l.status in ('active','notice','ended') and l.start_date < m1 and coalesce(l.move_out_date, m1) > m0
    order by l.room_id, l.start_date desc),
  base as (
    select rm.id room_id, rm.code, ls.id lease_id, mt.id meter_id,
           c.id reading_id, c.reading, c.read_at, c.replaced_old_final, c.replaced_new_start,
           case when mt.id is not null then private.prev_reading(mt.id, m0, 'regular') end prev,
           case when mt.id is not null then private.avg_units(mt.id, m0) end avg3,
           case when ls.id is not null then (private.lease_rules(ls.id)->>'electric_unit_price')::numeric else pr.electric_unit_price end price
    from rm left join ls on ls.room_id = rm.id
    left join public.meters mt on mt.room_id = rm.id and mt.kind = p_kind and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular'),
  calc as (
    select b.*, case when b.reading_id is not null then private.reading_units(b.reading_id) end units from base b)
  select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', c.room_id, 'code', c.code, 'required', c.lease_id is not null, 'meter_id', c.meter_id,
      'reading_id', c.reading_id, 'reading', c.reading, 'read_at', c.read_at, 'prev', c.prev, 'avg3', c.avg3,
      'replaced', case when c.replaced_new_start is not null then jsonb_build_object('old_final', c.replaced_old_final, 'new_start', c.replaced_new_start) end,
      'units', c.units,
      'flag', private.meter_flag(p_property, c.units, c.avg3, c.lease_id is not null),
      'price', case when fin then c.price end,
      'amount', case when fin and c.units is not null and c.units >= 0 and c.price is not null then round(c.units * c.price, 2) end,
      'photos', coalesce((select jsonb_agg(jsonb_build_object('file_id', ph.file_id, 'taken_at', ph.taken_at) order by ph.taken_at desc)
                          from public.meter_photos ph where ph.meter_id = c.meter_id and ph.period_month = m0), '[]'::jsonb)
    ) order by c.code), '[]'::jsonb) into rows from calc c;

  return jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'), 'kind', p_kind,
    'today', private.today_at(p_property),
    'read_day', pr.meter_read_day, 'bill_day', coalesce(pr.utility_notice_day, 25), 'due_day', pr.bill_due_day,
    'billing_from', to_char(pr.monthly_billing_from, 'YYYY-MM'),
    'high_factor', pr.meter_high_factor, 'low_factor', pr.meter_low_factor, 'max_units', pr.meter_max_units,
    'rooms', rows,
    'required', (select count(*) from jsonb_array_elements(rows) x where (x->>'required')::boolean),
    'done', (select count(*) from jsonb_array_elements(rows) x where (x->>'required')::boolean and x->>'reading_id' is not null),
    'bills', case when fin then (
      select jsonb_build_object('draft', count(*) filter (where status = 'draft'),
                                'issued', count(*) filter (where status not in ('draft','void')),
                                'needs_review', count(*) filter (where status = 'draft' and needs_review is not null))
      from public.invoices where property_id = p_property and kind = 'monthly' and period_month = m0) end);
end $$;


drop trigger if exists audit_meter_photos on public.meter_photos;
create trigger audit_meter_photos after insert or update or delete on public.meter_photos
  for each row execute function private.audit_row();

revoke all on function private.reading_units(uuid), private.avg_units(uuid, date), private.meter_flag(uuid, numeric, numeric, boolean),
  private.refresh_room_drafts(uuid, date), private.bill_lines_for(uuid) from public, anon, authenticated;
revoke all on function public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.meter_round(uuid, date, text), public.record_meter_readings(uuid, date, jsonb), public.file_get(uuid) from public, anon;
grant execute on function public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.meter_round(uuid, date, text), public.record_meter_readings(uuid, date, jsonb), public.file_get(uuid) to authenticated;
commit;
select 'HostFlow meter round upgrade OK' as result;

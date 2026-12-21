-- Billing cycle like the Excel workbook (approved by the owner 22 Dec 2569):
--   the bill for month M uses the meters read on day 24 of month M-1, is issued on day 25 of month M-1
--   and is due on day 5 of month M.
-- Before: the bill for month M was due on day 5 of month M+1, and the next month could not be opened early.
-- Existing readings and the Excel history already follow this convention, so no data changes.

-- The month whose bills are being prepared now: from 3 days before the meter-read day, it is next month.
create or replace function private.cycle_month(p_property uuid)
returns date language sql stable security definer set search_path = '' as $$
  select (date_trunc('month', t.d) + case when extract(day from t.d) >= greatest(1, coalesce(p.meter_read_day, 24) - 3)
                                         then interval '1 month' else interval '0' end)::date
  from public.properties p cross join lateral (select private.today_at(p.id) d) t
  where p.id = p_property
$$;
revoke all on function private.cycle_month(uuid) from public, anon, authenticated;

create or replace function public.cycle_month(p_property uuid)
returns date language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return private.cycle_month(p_property);
end $$;
revoke all on function public.cycle_month(uuid) from public, anon;
grant execute on function public.cycle_month(uuid) to authenticated;

create or replace function public.record_meter_readings(p_property uuid, p_month date, p jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare e jsonb; m0 date := date_trunc('month', p_month)::date; mid uuid; v numeric; cur record; prev numeric; why text; n int := 0; k text; rid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > private.cycle_month(p_property) then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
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

create or replace function public.save_meter_reading(p_property uuid, p_month date, p_room uuid, p_kind text,
  p_reading numeric, p_reason text, p_replace jsonb, p_photo_mime text, p_photo_b64 text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m0 date := date_trunc('month', p_month)::date; mid uuid; cur record; has_cur boolean; prev numeric; why text;
  old_f numeric; new_s numeric; rid uuid; fid uuid; keep int; changed boolean;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > private.cycle_month(p_property) then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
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

create or replace function public.issue_invoice(p_invoice uuid, p_issue_date date default null, p_reason text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare i record; prop record; today date; d date; due date; num text; who text; room text; l record; r record; stay jsonb;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.status <> 'draft' then raise exception 'invoice already issued' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = i.id) or i.total <= 0 then
    raise exception 'bill has no amount' using errcode = 'P0001'; end if;
  select * into prop from public.properties where id = i.property_id;
  today := private.today_at(i.property_id);
  d := coalesce(p_issue_date, today);
  if d > today then raise exception 'issue date cannot be in the future' using errcode = 'P0001'; end if;
  if d < today and coalesce(btrim(p_reason), '') = '' then raise exception 'backdated document needs a reason' using errcode = 'P0001'; end if;
  if d < today - 400 then raise exception 'issue date is too far back' using errcode = 'P0001'; end if;

  if i.kind = 'monthly' then
    select * into l from public.leases where id = i.lease_id;
    due := i.period_month + (l.due_day - 1);  -- Excel cycle: the bill for month M is due on day N of month M
    who := private.lease_tenant_name(l.id);
    select code into room from public.rooms where id = l.room_id;
  elsif i.reservation_id is not null then
    select * into r from public.reservations where id = i.reservation_id;
    stay := jsonb_build_object('check_in', r.check_in_date, 'check_out', r.check_out_date);
    due := greatest(d, r.check_in_date);
    select g.full_name into who from public.reservation_guests rg join public.guests g on g.id = rg.guest_id
     where rg.reservation_id = r.id and rg.is_primary;
    select string_agg(rm.code, ', ' order by rm.code) into room from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id
     where rr.reservation_id = r.id;
  else
    due := d;
  end if;
  if i.lease_id is not null and i.kind <> 'monthly' then
    who := private.lease_tenant_name(i.lease_id);
    select rm.code into room from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = i.lease_id;
  end if;
  num := prop.invoice_prefix || extract(year from d)::int || '-' || lpad(private.next_doc_no(i.property_id, 'invoice', extract(year from d)::int)::text, 4, '0');

  update public.invoices set status = 'issued', invoice_no = num, issue_date = d, due_date = due,
         backdate_reason = case when d < today then btrim(p_reason) end, issued_at = now(), issued_by = auth.uid(),
         snapshot = jsonb_build_object(
           'number', num, 'issue_date', d, 'due_date', due, 'kind', i.kind, 'period_month', i.period_month,
           'property', jsonb_build_object('name', prop.name, 'legal_name', coalesce(prop.legal_name, prop.name), 'address', prop.address,
                                          'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name),
           'customer', who, 'room', room, 'pay_to', prop.pay_to, 'note', prop.bill_note,
           'stay', stay,
           'lines', (select jsonb_agg(jsonb_build_object('kind', kind, 'description', description, 'quantity', quantity,
                       'unit_price', unit_price, 'amount', amount, 'prev', prev_reading, 'curr', curr_reading) order by sort, description)
                     from public.invoice_lines where invoice_id = i.id),
           'total', i.total, 'currency', prop.currency, 'backdated', d < today)
   where id = i.id;
  perform private.audit(i.property_id, 'issue', 'invoices', i.id::text, null,
    jsonb_build_object('number', num, 'issue_date', d, 'total', i.total, 'backdate_reason', case when d < today then p_reason end));
  return num;
end $$;

create or replace function public.meter_round(p_property uuid, p_month date, p_kind text default 'electric')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', coalesce(p_month, private.cycle_month(p_property)))::date; m1 date; fin boolean; pr record; rows jsonb;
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
    'month', to_char(m0, 'YYYY-MM'), 'kind', p_kind, 'cycle_month', to_char(private.cycle_month(p_property), 'YYYY-MM'),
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

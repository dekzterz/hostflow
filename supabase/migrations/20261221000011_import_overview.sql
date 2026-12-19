-- =====================================================================
-- HostFlow · Phase 2A · part 3: data import with preview + reconciliation, building overview
--
-- Import rules:
--   * nothing is written to real tables until the owner presses "commit" on a preview
--   * every row gets an action (create / update / skip_duplicate / error) and a message
--   * imported old bills become DRAFT bills marked source = 'import': they are NOT receivables
--     until the owner checks each one and issues it (or voids it)
-- =====================================================================

create table public.import_jobs (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  source        text not null check (source in ('rooms','tenants','bookings','bills')),
  file_name     text not null,
  status        text not null default 'preview' check (status in ('preview','committed','discarded')),
  expected      jsonb not null default '{}'::jsonb,     -- what the owner expects: {rows, total}
  summary       jsonb not null default '{}'::jsonb,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  committed_at  timestamptz,
  unique (property_id, id)
);

create table public.import_rows (
  id            bigint generated always as identity primary key,
  property_id   uuid not null,
  job_id        uuid not null,
  row_no        int not null,
  data          jsonb not null,
  action        text not null check (action in ('create','update','skip_duplicate','error')),
  match_key     text,
  message       text,
  target_id     uuid,
  foreign key (property_id, job_id) references public.import_jobs(property_id, id) on delete cascade,
  unique (job_id, row_no)
);

-- Check one row against what is already in HostFlow. Returns {action, key, message}.
create or replace function private.import_check(p_property uuid, p_source text, d jsonb, p_seen text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k text; rid uuid; rm record; n numeric; ci date; co date; mode text;
begin
  if p_source = 'rooms' then
    k := btrim(coalesce(d->>'code', ''));
    if k = '' then return jsonb_build_object('action','error','message','ไม่มีเลขห้อง'); end if;
    if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','เลขห้องซ้ำในไฟล์'); end if;
    mode := coalesce(nullif(d->>'rental_mode',''), 'monthly');
    if mode not in ('daily','monthly','flex','storage') then return jsonb_build_object('action','error','key',k,'message','ประเภทห้องไม่ถูกต้อง: ' || mode); end if;
    begin n := nullif(d->>'monthly_rent','')::numeric; exception when others then return jsonb_build_object('action','error','key',k,'message','ค่าเช่าไม่ใช่ตัวเลข'); end;
    if mode = 'monthly' and n is null then return jsonb_build_object('action','error','key',k,'message','ห้องรายเดือนต้องมีค่าเช่า'); end if;
    if exists (select 1 from public.rooms where property_id = p_property and code = k) then
      return jsonb_build_object('action','update','key',k,'message','มีห้องนี้แล้ว จะอัปเดตประเภท/ค่าเช่า');
    end if;
    return jsonb_build_object('action','create','key',k);
  elsif p_source = 'tenants' then
    k := btrim(coalesce(d->>'room', ''));
    select * into rm from public.rooms where property_id = p_property and code = k;
    if not found then return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง ' || k || ' (นำเข้าห้องก่อน)'); end if;
    if coalesce(btrim(d->>'full_name'), '') = '' then return jsonb_build_object('action','error','key',k,'message','ไม่มีชื่อผู้เช่า'); end if;
    if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','ห้องนี้มีผู้เช่าซ้ำในไฟล์'); end if;
    begin ci := (d->>'start_date')::date; n := (d->>'monthly_rent')::numeric;
    exception when others then return jsonb_build_object('action','error','key',k,'message','วันที่เริ่มหรือค่าเช่าไม่ถูกต้อง'); end;
    if ci is null or n is null then return jsonb_build_object('action','error','key',k,'message','ต้องมีวันที่เริ่มและค่าเช่า'); end if;
    if exists (select 1 from public.leases where room_id = rm.id and status in ('active','notice')) then
      return jsonb_build_object('action','skip_duplicate','key',k,'message','ห้องนี้มีสัญญาอยู่แล้ว');
    end if;
    if exists (select 1 from public.room_occupancies o where o.room_id = rm.id and o.period && daterange(ci, null, '[)')) then
      return jsonb_build_object('action','error','key',k,'message','ห้องนี้มีการจองรายวันทับช่วงเวลา');
    end if;
    return jsonb_build_object('action','create','key',k);
  elsif p_source = 'bookings' then
    k := btrim(coalesce(d->>'external_uid', ''));
    select * into rm from public.rooms where property_id = p_property and code = btrim(coalesce(d->>'room',''));
    if not found then return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง ' || coalesce(d->>'room','')); end if;
    begin ci := (d->>'check_in_date')::date; co := (d->>'check_out_date')::date;
    exception when others then return jsonb_build_object('action','error','key',k,'message','วันที่ไม่ถูกต้อง'); end;
    if ci is null or co is null or co <= ci then return jsonb_build_object('action','error','key',k,'message','วันเช็กเอาต์ต้องหลังเช็กอิน'); end if;
    if k <> '' and k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','รหัสการจองซ้ำในไฟล์'); end if;
    if exists (select 1 from unnest(p_seen) x where split_part(x, '|', 1) = 'R' and split_part(x, '|', 2) = rm.code
               and daterange(split_part(x, '|', 3)::date, split_part(x, '|', 4)::date, '[)') && daterange(ci, co, '[)')) then
      return jsonb_build_object('action','error','key',k,'message','วันทับกับแถวอื่นในไฟล์เดียวกัน');
    end if;
    if k <> '' and exists (select 1 from public.reservations where property_id = p_property and external_uid = k
                           and channel = coalesce(nullif(d->>'channel',''), 'airbnb')::public.booking_channel) then
      return jsonb_build_object('action','skip_duplicate','key',k,'message','มีการจองนี้แล้ว');
    end if;
    if exists (select 1 from public.room_occupancies o where o.room_id = rm.id and o.period && daterange(ci, co, '[)')) then
      return jsonb_build_object('action','error','key',k,'message','วันทับกับการจองหรือสัญญาที่มีอยู่');
    end if;
    return jsonb_build_object('action','create','key',k,'span','R|' || rm.code || '|' || ci || '|' || co);
  elsif p_source = 'bills' then
    k := btrim(coalesce(d->>'room','')) || ' ' || coalesce(d->>'period_month','');
    select * into rm from public.rooms where property_id = p_property and code = btrim(coalesce(d->>'room',''));
    if not found then return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง'); end if;
    begin ci := date_trunc('month', (d->>'period_month')::date)::date; n := (d->>'total')::numeric;
    exception when others then return jsonb_build_object('action','error','key',k,'message','เดือนหรือยอดไม่ถูกต้อง'); end;
    if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','บิลห้องเดียวกันเดือนเดียวกันซ้ำในไฟล์'); end if;
    select l.id into rid from public.leases l where l.room_id = rm.id and l.start_date < (ci + interval '1 month')::date
       and coalesce(l.move_out_date, l.end_date, 'infinity'::date) > ci and l.status in ('active','notice','ended') limit 1;
    if rid is null then return jsonb_build_object('action','error','key',k,'message','ไม่พบสัญญาของห้องนี้ในเดือนนั้น (นำเข้าผู้เช่าก่อน)'); end if;
    if exists (select 1 from public.invoices where lease_id = rid and period_month = ci and kind = 'monthly' and status <> 'void') then
      return jsonb_build_object('action','skip_duplicate','key',k,'message','มีบิลเดือนนี้แล้ว');
    end if;
    if abs(coalesce((select sum((x->>'amount')::numeric) from jsonb_array_elements(coalesce(d->'lines','[]'::jsonb)) x), n) - n) > 0.005 then
      return jsonb_build_object('action','error','key',k,'message','ผลรวมรายการไม่เท่ากับยอดบิล');
    end if;
    return jsonb_build_object('action','create','key',k,'message','นำเข้าเป็นบิลร่าง รอตรวจ ไม่นับเป็นลูกหนี้');
  end if;
  return jsonb_build_object('action','error','message','unknown source');
end $$;

-- Stage a file. p_rows = array of objects already parsed from CSV by the app. Owner only.
create or replace function public.import_stage(p_property uuid, p_source text, p_file text, p_rows jsonb, p_expected jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare jid uuid; d jsonb; i int := 0; c jsonb; seen text[] := '{}';
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 2000 then
    raise exception 'file has no rows' using errcode = 'P0001'; end if;
  insert into public.import_jobs(property_id, source, file_name, expected)
  values (p_property, p_source, left(coalesce(p_file, 'file'), 200), coalesce(p_expected, '{}'::jsonb)) returning id into jid;
  for d in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    c := private.import_check(p_property, p_source, d, seen);
    if c->>'key' is not null and c->>'action' <> 'error' then seen := seen || (c->>'key'); end if;
    if c->>'span' is not null then seen := seen || (c->>'span'); end if;
    insert into public.import_rows(property_id, job_id, row_no, data, action, match_key, message)
    values (p_property, jid, i, d, c->>'action', c->>'key', c->>'message');
  end loop;
  perform public.import_reconcile(jid);
  return jid;
end $$;

-- Reconciliation: counts and money totals in the file vs what will be created vs what the owner expected.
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
    'file_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end), 0),
    'create_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end) filter (where action in ('create','update')), 0),
    'expected_rows', nullif(j.expected->>'rows','')::int,
    'expected_total', nullif(j.expected->>'total','')::numeric,
    'by_mode', case when j.source = 'rooms' then (select jsonb_object_agg(m, n) from (select coalesce(nullif(data->>'rental_mode',''),'monthly') m, count(*) n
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

-- Commit: re-checks every row (data may have changed since preview), then writes. All or nothing.
create or replace function public.import_commit(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; r record; c jsonb; seen text[] := '{}'; tid uuid; rmid uuid; lid uuid; iid uuid; ln jsonb; n int := 0;
begin
  select * into j from public.import_jobs where id = p_job for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if j.status <> 'preview' then raise exception 'this import is already finished' using errcode = 'P0001'; end if;
  for r in select * from public.import_rows where job_id = j.id order by row_no loop
    c := private.import_check(j.property_id, j.source, r.data, seen);
    if c->>'action' is distinct from r.action then
      raise exception 'data changed since preview (row %); make a new preview', r.row_no using errcode = 'P0001'; end if;
    if c->>'key' is not null and c->>'action' <> 'error' then seen := seen || (c->>'key'); end if;
    if c->>'span' is not null then seen := seen || (c->>'span'); end if;
    if r.action not in ('create','update') then continue; end if;
    tid := null;
    if j.source = 'rooms' then
      insert into public.rooms(property_id, code, name, max_guests, rental_mode, floor, monthly_rent, sort_order, status)
      values (j.property_id, btrim(r.data->>'code'), nullif(r.data->>'name',''), coalesce(nullif(r.data->>'max_guests','')::int, 2),
              coalesce(nullif(r.data->>'rental_mode',''), 'monthly')::public.rental_mode, nullif(r.data->>'floor','')::int,
              nullif(r.data->>'monthly_rent','')::numeric, r.row_no,
              case when r.data->>'rental_mode' = 'storage' then 'inactive'::public.room_status else 'active'::public.room_status end)
      on conflict (property_id, code) do update set rental_mode = excluded.rental_mode, floor = coalesce(excluded.floor, public.rooms.floor),
              monthly_rent = coalesce(excluded.monthly_rent, public.rooms.monthly_rent)
      returning id into tid;
    elsif j.source = 'tenants' then
      select id into rmid from public.rooms where property_id = j.property_id and code = btrim(r.data->>'room');
      tid := public.create_lease(j.property_id, jsonb_build_object(
        'room_id', rmid, 'start_date', r.data->>'start_date', 'end_date', nullif(r.data->>'end_date',''),
        'monthly_rent', r.data->>'monthly_rent', 'deposit_amount', coalesce(nullif(r.data->>'deposit_amount',''), '0'),
        'water_mode', coalesce(nullif(r.data->>'water_mode',''), 'flat'), 'note', 'นำเข้าจากระบบเดิม',
        'tenant', jsonb_build_object('full_name', r.data->>'full_name', 'phone', r.data->>'phone', 'nationality', r.data->>'nationality'),
        'deposit_received', case when nullif(r.data->>'deposit_received','') is not null then jsonb_build_object(
            'amount', r.data->>'deposit_received', 'received_on', coalesce(nullif(r.data->>'deposit_received_on',''), r.data->>'start_date'),
            'method', 'other', 'note', 'ยอดยกมาจากระบบเดิม') end));
    elsif j.source = 'bookings' then
      select id into rmid from public.rooms where property_id = j.property_id and code = btrim(r.data->>'room');
      tid := public.save_reservation(j.property_id, jsonb_build_object(
        'channel', coalesce(nullif(r.data->>'channel',''), 'airbnb'), 'room_id', rmid,
        'check_in_date', r.data->>'check_in_date', 'check_out_date', r.data->>'check_out_date',
        'adults', coalesce(nullif(r.data->>'adults',''), '1'), 'children', '0',
        'gross_amount', nullif(r.data->>'gross_amount',''), 'channel_fee', nullif(r.data->>'channel_fee',''),
        'external_uid', nullif(r.data->>'external_uid',''), 'notes', 'นำเข้าจากระบบเดิม',
        'primary_guest', case when coalesce(r.data->>'guest_name','') <> '' then jsonb_build_object('full_name', r.data->>'guest_name') end));
      update public.reservations set guest_count_confirmed = (r.data->>'adults') is not null where id = tid;
    elsif j.source = 'bills' then
      select l.id into lid from public.leases l join public.rooms rm on rm.id = l.room_id
       where rm.property_id = j.property_id and rm.code = btrim(r.data->>'room')
         and l.start_date < (date_trunc('month', (r.data->>'period_month')::date) + interval '1 month')::date
         and coalesce(l.move_out_date, l.end_date, 'infinity'::date) > date_trunc('month', (r.data->>'period_month')::date)::date
       limit 1;
      insert into public.invoices(property_id, lease_id, kind, period_month, source, legacy_ref, needs_review)
      values (j.property_id, lid, 'monthly', date_trunc('month', (r.data->>'period_month')::date)::date, 'import',
              nullif(r.data->>'legacy_status',''), 'นำเข้าจากระบบเดิม ยังไม่ยืนยันยอด')
      returning id into tid;
      if jsonb_array_length(coalesce(r.data->'lines', '[]'::jsonb)) > 0 then
        for ln in select * from jsonb_array_elements(r.data->'lines') loop
          insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
          values (j.property_id, tid, 5, coalesce(nullif(ln->>'kind',''), 'other'), coalesce(nullif(ln->>'description',''), 'รายการจากระบบเดิม'),
                  1, (ln->>'amount')::numeric, (ln->>'amount')::numeric);
        end loop;
      else
        insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
        values (j.property_id, tid, 5, 'other', 'ยอดบิลจากระบบเดิม', 1, (r.data->>'total')::numeric, (r.data->>'total')::numeric);
      end if;
    end if;
    update public.import_rows set target_id = tid where id = r.id;
    n := n + 1;
  end loop;
  update public.import_jobs set status = 'committed', committed_at = now() where id = j.id;
  perform private.audit(j.property_id, 'import_commit', 'import_jobs', j.id::text, null,
    jsonb_build_object('source', j.source, 'written', n, 'file', j.file_name));
  return jsonb_build_object('written', n);
end $$;

create or replace function public.import_discard(p_job uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare j record;
begin
  select * into j from public.import_jobs where id = p_job for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if j.status <> 'preview' then raise exception 'this import is already finished' using errcode = 'P0001'; end if;
  delete from public.import_rows where job_id = j.id;          -- personal data in the file is not kept
  update public.import_jobs set status = 'discarded' where id = j.id;
end $$;

-- ---------------------------------------------------------------------
-- Building overview for one month (numbers only, no names).
--   income      = earned in the month: monthly bills issued for the month + daily stays by night + other income
--   cash_in     = money actually received in the month (deposits shown separately, deposit offsets excluded)
--   receivable  = issued bills not yet paid (imported drafts excluded and shown on their own)
--   deposits    = money held for tenants right now (a liability, not income)
-- ---------------------------------------------------------------------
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
      'occupied_today', (select count(distinct room_id) from public.room_occupancies where property_id = p_property and period @> today),
      'monthly_occupied', (select count(distinct room_id) from public.room_occupancies where property_id = p_property and lease_id is not null and period @> today),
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
                        and coalesce(move_out_date, end_date) between today and today + 30)),
    'occupancy_pct', fm->'stays'->'occupancy_pct'
  ) into res;
  return res;
end $$;

-- Twelve months for the financial report (income earned, expenses, cash received).
create or replace function public.finance_year(p_property uuid, p_year int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m int; o jsonb; out jsonb := '[]'::jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_year not between 2020 and 2100 then raise exception 'invalid date' using errcode = 'P0001'; end if;
  for m in 1..12 loop
    o := public.building_overview(p_property, make_date(p_year, m, 1));
    out := out || jsonb_build_array(jsonb_build_object('month', o->>'month', 'income', o->'income', 'expenses', o->'expenses', 'cash_in', o->'cash_in'));
  end loop;
  return out;
end $$;

-- ---------------------------------------------------------------------
-- RLS / privileges
-- ---------------------------------------------------------------------
alter table public.import_jobs enable row level security;
alter table public.import_jobs force row level security;
alter table public.import_rows enable row level security;
alter table public.import_rows force row level security;
create policy ij_read on public.import_jobs for select to authenticated using (private.is_owner(property_id));
create policy ir_read on public.import_rows for select to authenticated using (private.is_owner(property_id));
revoke insert, update, delete on public.import_jobs, public.import_rows from authenticated, anon;
create trigger audit_import_jobs after insert or update or delete on public.import_jobs for each row execute function private.audit_row();

revoke all on function private.import_check(uuid, text, jsonb, text[]) from public, anon;
do $$
declare f text;
begin
  foreach f in array array['public.import_stage(uuid, text, text, jsonb, jsonb)','public.import_reconcile(uuid)',
    'public.import_commit(uuid)','public.import_discard(uuid)','public.building_overview(uuid, date)','public.finance_year(uuid, int)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

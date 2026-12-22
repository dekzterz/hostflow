-- HostFlow · Old bills from Excel: keep the tenant name and address written in that month's file (2026-12-22, asked by the owner)
--   so a month's old bills can be printed in the Excel "ใบแจ้งค่าเช่าห้องพัก" layout.
--   Owner-only like the rest of legacy_bills (policy lb_read). Never income, never money owed, never billed again.
alter table public.legacy_bills add column if not exists tenant_name text check (tenant_name is null or length(tenant_name) <= 200);
alter table public.legacy_bills add column if not exists tenant_address text check (tenant_address is null or length(tenant_address) <= 500);

-- Excel check: a month already imported is still skipped (amounts never change), but the preview says the name will be filled in.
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
    return jsonb_build_object('action','skip_duplicate','key',k,'message',
      case when coalesce(btrim(d->>'tenant_name'),'') <> '' and exists (select 1 from public.legacy_bills where property_id = p_property and room_code = btrim(d->>'room')
                and period_month = m and (tenant_name is null or (tenant_address is null and coalesce(btrim(d->>'address'),'') <> '')))
           then 'มีประวัติบิลห้องนี้เดือนนี้แล้ว · จะเติมชื่อและที่อยู่ผู้เช่าให้ (ยอดเงินไม่เปลี่ยน)'
           else 'มีประวัติบิลห้องนี้เดือนนี้แล้ว (นำเข้าไปก่อนหน้า)' end); end if;
  return jsonb_build_object('action','create','key',k,'message', nullif(array_to_string(msg, ' · '), ''));
end $$;


-- Excel write: the old-bill copy now keeps the name and address from that month's file.
create or replace function private.excel_row_commit(j record, r record)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d jsonb := r.data; m date := (d->>'month')::date; rm record; bid uuid; newest date; om date; mid uuid; v numeric; cur record;
begin
  select * into rm from public.rooms where property_id = j.property_id and code = btrim(d->>'room');
  insert into public.legacy_bills(property_id, room_code, period_month, rent, water, electric_prev, electric_curr, electric_amount,
                                  common_fee, total, occupied, legacy_note, import_job_id, file_name, tenant_name, tenant_address)
  values (j.property_id, rm.code, m, nullif(d->>'rent','')::numeric, nullif(d->>'water','')::numeric,
          nullif(d->>'e_prev','')::numeric, nullif(d->>'e_curr','')::numeric, nullif(d->>'e_amount','')::numeric,
          nullif(d->>'common','')::numeric, nullif(d->>'total','')::numeric,
          coalesce(btrim(d->>'tenant_name'), '') <> '' or nullif(d->>'total','') is not null,
          nullif(btrim(d->>'note'), ''), j.id, left(nullif(d->>'file',''), 200),
          left(nullif(btrim(d->>'tenant_name'), ''), 200), left(nullif(btrim(d->>'address'), ''), 500))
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


-- Excel import: rows already imported only get the missing name/address filled in; amounts stay as they were.
create or replace function public.import_commit(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; r record; c jsonb; seen text[] := '{}'; tid uuid; n int := 0; f int := 0; bf date; res jsonb;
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
    if r.action = 'skip_duplicate' and coalesce(btrim(r.data->>'tenant_name'),'') <> '' then
      update public.legacy_bills set tenant_name = coalesce(tenant_name, left(btrim(r.data->>'tenant_name'), 200)),
             tenant_address = coalesce(tenant_address, left(nullif(btrim(r.data->>'address'), ''), 500))
       where property_id = j.property_id and room_code = btrim(r.data->>'room') and period_month = (r.data->>'month')::date
         and (tenant_name is null or (tenant_address is null and coalesce(btrim(r.data->>'address'),'') <> ''));
      if found then f := f + 1; end if;
    end if;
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
    jsonb_build_object('source', j.source, 'written', n, 'names_filled', f, 'file', j.file_name));
  return jsonb_build_object('written', n, 'names_filled', f);
end $$;


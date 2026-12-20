-- Smart meter walk-round (manual entry + photo evidence), checked on TEST data only.
--   progress per month, last month / units / 3-month average, abnormal-use flags, photo kept and readable by staff only,
--   meter replacement adds up both meters, corrections need a reason, a lower number never makes a negative bill line,
--   draft bills refresh when a number changes, permissions and property separation.
-- Runs after 43_finance_range_tests.sql in the same database.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

do $$
declare P uuid := '20000000-0000-0000-0000-00000000000a'; m0 date; lid uuid; r jsonb; x jsonb; res jsonb; fid uuid;
        R1 uuid := '31000000-0000-0000-0000-000000000901'; R2 uuid := '31000000-0000-0000-0000-000000000902';
        RS uuid := '31000000-0000-0000-0000-000000000903'; inv uuid; ln record; pic text := encode('\xffd8ffe0001049464946'::bytea, 'base64');
begin
  m0 := date_trunc('month', private.today_at(P))::date;
  insert into public.rooms(id, property_id, code, max_guests, rental_mode, monthly_rent) values
    (R1, P, 'M901', 2, 'monthly', 3000), (R2, P, 'M902', 2, 'monthly', 3000), (RS, P, 'M903', 1, 'storage', null);
  lid := public.create_lease(P, jsonb_build_object('room_id', R1, 'start_date', (m0 - interval '4 months')::date, 'monthly_rent', '3000',
    'tenant', jsonb_build_object('full_name', 'Test Meter Tenant'), 'move_in_readings', jsonb_build_object('electric', '1000')));
  perform test.put('meter_lease', lid::text);
  perform public.record_meter_readings(P, (m0 - interval '3 months')::date, jsonb_build_array(jsonb_build_object('room_id', R1, 'kind', 'electric', 'reading', '1100')));
  perform public.record_meter_readings(P, (m0 - interval '2 months')::date, jsonb_build_array(jsonb_build_object('room_id', R1, 'kind', 'electric', 'reading', '1200')));
  perform public.record_meter_readings(P, (m0 - interval '1 month')::date, jsonb_build_array(jsonb_build_object('room_id', R1, 'kind', 'electric', 'reading', '1300')));

  -- ---------- the round before anything is read ----------
  r := public.meter_round(P, m0);
  select e into x from jsonb_array_elements(r->'rooms') e where e->>'code' = 'M901';
  perform test.ok((x->>'required')::boolean and (x->>'prev')::numeric = 1300 and (x->>'avg3')::numeric = 100 and x->>'reading_id' is null,
    'round: rented room is required, shows last month 1300 and 3-month average 100');
  perform test.ok((select not (e->>'billable')::boolean and (e->>'required')::boolean from jsonb_array_elements(r->'rooms') e where e->>'code' = 'M902'),
    'round: a vacant room is read but not billed (whole-building round)');
  perform test.ok((select e->>'mode' = 'storage' and not (e->>'billable')::boolean from jsonb_array_elements(r->'rooms') e where e->>'code' = 'M903'),
    'round: a storage room is listed for reading, never billed');
  perform test.ok((r->>'read_day')::int = 24 and (r->>'due_day')::int = 5, 'round: read on day 24, payment due day 5 (defaults)');
  perform test.put('done_before', r->>'done');

  -- ---------- save with a photo ----------
  res := public.save_meter_reading(P, m0, R1, 'electric', 1350, null, null, 'image/jpeg', pic);
  perform test.ok((res->>'units')::numeric = 50 and (res->>'photo')::boolean, 'save: 1300 -> 1350 = 50 units, photo kept');
  r := public.meter_round(P, m0);
  select e into x from jsonb_array_elements(r->'rooms') e where e->>'code' = 'M901';
  perform test.ok((r->>'done')::int = (test.get('done_before'))::int + 1 and (r->>'billing_done')::int >= 1, 'progress counts the room as done (reading and billing progress)');
  perform test.ok(x->>'flag' is null and (x->>'amount')::numeric = 300, 'normal use: no warning; 50 units x 6 = 300 baht');
  perform test.ok(jsonb_array_length(x->'photos') = 1, 'the photo is listed under the room and month');
  fid := (x->'photos'->0->>'file_id')::uuid;
  perform test.put('meter_photo', fid::text);
  perform test.ok((public.file_get(fid)->>'data') = pic, 'owner can open the photo (stored encrypted, returned as sent)');
  res := public.save_meter_reading(P, m0, R1, 'electric', 1350, null, null, 'image/jpeg', pic);
  perform test.ok(not (res->>'changed')::boolean and (select count(*) from public.meter_photos where meter_id = (x->>'meter_id')::uuid and period_month = m0) = 2,
    'same number again with a new photo: number unchanged, second photo added');

  -- ---------- mistakes are refused ----------
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, %L, 'electric', 1400, null, null, null, null)$q$, P, m0, R1)) like '%reason%',
    'changing a saved number needs a reason');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, %L, 'electric', 1000, 'x', null, null, null)$q$, P, (m0 + interval '1 month')::date, R1)) like '%future%',
    'a future month is refused');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, %L, 'electric', 10, null, null, null, null)$q$, P, m0, RS)) is null,
    'a storage room can be read (cost tracking), first number = opening');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, %L, 'electric', 10, null, null, null, null)$q$, P, m0, R2)) is null,
    'a vacant room can be read (no earlier number, so no check)');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, %L, 'electric', 5, null, null, null, null)$q$, P, m0, R2)) like '%reason%',
    'a vacant room: changing the number still needs a reason');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, %L, 'electric', 40, 'new meter', '{"old_final":"1250","new_start":"0"}', null, null)$q$, P, m0, R1)) like '%old meter last number%',
    'meter replacement: old meter last number below last month is refused');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, %L, 'electric', 40, 'x', '{"new_start":"0"}', null, null)$q$, P, m0, R1)) like '%old meter%',
    'meter replacement needs the old meter last number');

  -- ---------- abnormal use ----------
  perform public.save_meter_reading(P, m0, R1, 'electric', 1600, 'test: read again', null, null, null);
  select e into x from jsonb_array_elements(public.meter_round(P, m0)->'rooms') e where e->>'code' = 'M901';
  perform test.ok(x->>'flag' = 'high' and (x->>'units')::numeric = 300, '300 units vs average 100: flagged high');
  perform public.save_meter_reading(P, m0, R1, 'electric', 1310, 'test: read again', null, null, null);
  select e into x from jsonb_array_elements(public.meter_round(P, m0)->'rooms') e where e->>'code' = 'M901';
  perform test.ok(x->>'flag' = 'low', '10 units vs average 100: flagged low');

  -- ---------- meter replacement ----------
  res := public.save_meter_reading(P, m0, R1, 'electric', 40, null, '{"old_final":"1320","new_start":"0"}', null, null);
  perform test.ok((res->>'units')::numeric = 60, 'replacement: (1320 - 1300) + (40 - 0) = 60 units');
  select e into x from jsonb_array_elements(public.meter_round(P, m0)->'rooms') e where e->>'code' = 'M901';
  perform test.ok((x->'replaced'->>'old_final')::numeric = 1320 and x->>'flag' is null, 'round shows the replacement, no false "lower" warning');
  perform public.record_meter_readings(P, m0, jsonb_build_array(jsonb_build_object('room_id', R1, 'kind', 'electric', 'reading', '45', 'reason', 'test fix')));
  select e into x from jsonb_array_elements(public.meter_round(P, m0)->'rooms') e where e->>'code' = 'M901';
  perform test.ok((x->>'units')::numeric = 65 and x->'replaced' is not null and x->'replaced' <> 'null'::jsonb,
    'a correction in the table screen keeps the replacement (20 + 45 = 65)');

  -- ---------- draft bills follow the numbers ----------
  update public.properties set monthly_billing_from = m0 where id = P;
  perform public.generate_bills(P, m0);
  select id into inv from public.invoices where lease_id = lid and period_month = m0 and kind = 'monthly' and status = 'draft';
  select * into ln from public.invoice_lines where invoice_id = inv and kind = 'electric';
  perform test.ok(ln.quantity = 65 and ln.amount = 390 and ln.description like '%เปลี่ยนมิเตอร์%', 'draft bill: 65 units x 6 = 390, marked meter replaced');
  perform public.save_meter_reading(P, m0, R1, 'electric', 50, 'test fix 2', '{"old_final":"1320","new_start":"0"}', null, null);
  select * into ln from public.invoice_lines where invoice_id = inv and kind = 'electric';
  perform test.ok(ln.quantity = 70, 'changing the number refreshes the draft bill (70 units)');
  perform public.save_meter_reading(P, m0, R1, 'electric', 1250, 'test lower', null, null, null);
  perform test.ok(not exists (select 1 from public.invoice_lines where invoice_id = inv and kind = 'electric')
                  and (select needs_review from public.invoices where id = inv) like '%น้อยกว่าเดือนก่อน%',
    'a number lower than last month (no replacement) gives a warning, never a negative line');
  select e into x from jsonb_array_elements(public.meter_round(P, m0)->'rooms') e where e->>'code' = 'M901';
  perform test.ok(x->>'flag' = 'lower', 'round flags the lower number');
  r := public.meter_round(P, m0);
  perform test.ok((r->'bills'->>'draft')::int >= 1, 'round shows the draft bills of the month');
  perform test.ok(exists (select 1 from public.audit_logs where action = 'save_meter_reading' and entity_id = (res->>'reading_id')), 'each save is in the audit log');
end $$;

-- ---------- permissions ----------
select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping
do $$ declare P uuid := '20000000-0000-0000-0000-00000000000a'; m0 date; r jsonb; begin
  m0 := date_trunc('month', private.today_at(P))::date;
  r := public.meter_round(P, m0);
  perform test.ok(jsonb_array_length(r->'rooms') > 0 and r->'bills' = 'null'::jsonb
                  and not exists (select 1 from jsonb_array_elements(r->'rooms') e where e->>'amount' is not null),
    'housekeeping sees the round, but no money amounts or bills');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, %L, '31000000-0000-0000-0000-000000000902', 'electric', 20, 'test hk', null, null, null)$q$, P, m0)) is null,
    'housekeeping can record a meter number');
  perform test.ok((public.file_get(test.get('meter_photo')::uuid)->>'data') is not null, 'housekeeping can open a meter photo');
end $$;

select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ declare P uuid := '20000000-0000-0000-0000-00000000000a'; begin
  perform test.ok(test.err(format($q$select public.meter_round(%L, current_date)$q$, P)) like 'forbidden%', 'another property cannot see the round');
  perform test.ok(test.err(format($q$select public.save_meter_reading(%L, current_date, '31000000-0000-0000-0000-000000000901', 'electric', 1, 'x', null, null, null)$q$, P)) like 'forbidden%',
    'another property cannot record a number');
  perform test.ok(test.err(format($q$select public.file_get(%L)$q$, test.get('meter_photo'))) like 'forbidden%', 'another property cannot open the photo');
  perform test.ok((select count(*) from public.meter_photos) = 0, 'another property sees no meter photos');
end $$;

reset role;
do $$ begin
  perform test.ok((select purge_after from public.secure_files where id = test.get('meter_photo')::uuid)
                  > (date_trunc('month', private.today_at('20000000-0000-0000-0000-00000000000a')) + interval '24 months')::date,
    'photo kept at least 24 months (setting), then deleted by the normal clean-up');
  perform test.ok(private.meter_flag('20000000-0000-0000-0000-00000000000a', 0, 100, true) = 'zero'
                  and private.meter_flag('20000000-0000-0000-0000-00000000000a', 0, null, false) is null, 'zero use flagged only for a rented room');
  perform test.ok(private.meter_flag('20000000-0000-0000-0000-00000000000a', 2500, null, true) = 'high'
                  and private.meter_flag('20000000-0000-0000-0000-00000000000a', 1500, null, true) is null,
    'no history: flagged only above the maximum units setting (2000)');
end $$;
set role anon;
do $$ begin
  perform test.ok(test.err($q$select public.meter_round('20000000-0000-0000-0000-00000000000a', current_date)$q$) is not null, 'not signed in: refused');
end $$;
reset role;

select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

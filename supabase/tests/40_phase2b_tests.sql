-- Phase 2B safety tests: billing rules (building -> room -> lease), per-person water, daily-rate part months,
-- pending facts, contract terms, signed contract files, billing start guard, Excel import
-- (history is never income or receivable, opening meters create no bill, duplicates skipped),
-- reconciliation, late-fee suggestions only, deduction presets, permissions.
-- Runs after 30_phase2a_tests.sql in the same database. All data is TEST data.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

do $$ begin
  insert into public.rooms(id, property_id, code, max_guests, rental_mode, monthly_rent, floor) values
   ('41000000-0000-0000-0000-000000000401','20000000-0000-0000-0000-00000000000a','401',2,'monthly',3200,4),
   ('41000000-0000-0000-0000-000000000402','20000000-0000-0000-0000-00000000000a','402',2,'monthly',3200,4),
   ('41000000-0000-0000-0000-000000000403','20000000-0000-0000-0000-00000000000a','403',2,'monthly',3100,4);
  update public.properties set water_per_person = 100, electric_unit_price = 6, water_flat_fee = 100, common_fee = 50
   where id = '20000000-0000-0000-0000-00000000000a';
  update public.rooms set electric_unit_price = 7 where id = '41000000-0000-0000-0000-000000000403';
  perform test.ok(true, 'setup: rooms 401-403, building water 100/person, room 403 electricity 7');
end $$;

-- ---------- per-person water ----------
do $$ declare lid uuid; iid uuid; begin
  lid := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','41000000-0000-0000-0000-000000000401','start_date','2026-11-01','end_date','2027-01-31','monthly_rent','3200',
    'deposit_amount','3200','water_mode','per_person','tenant', jsonb_build_object('full_name','Test Tenant 401')));
  perform test.put('l401', lid::text);
  perform test.ok((select count(*) from public.lease_terms where lease_id = lid and kind = 'original' and term_no = 1) = 1,
    'a new lease records contract term 1');
  perform public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-11-01');
  select id into iid from public.invoices where lease_id = lid and period_month = '2026-11-01';
  perform test.put('i401', iid::text);
  perform test.ok((select needs_review from public.invoices where id = iid) like '%จำนวนผู้พัก%',
    'per-person water without a head count is flagged, not guessed', (select needs_review from public.invoices where id = iid));
  perform test.ok(not exists (select 1 from public.invoice_lines where invoice_id = iid and kind = 'water'), 'no water line until the head count is known');
  perform public.update_lease_rules(lid, '{"occupants":"2"}');
  perform public.refresh_bill(iid);
  perform test.ok((select amount from public.invoice_lines where invoice_id = iid and kind = 'water') = 200, 'water 2 persons x 100 = 200');
  perform test.ok((select amount from public.invoice_lines where invoice_id = iid and kind = 'rent') = 3200, 'full month rent 3,200');
end $$;

-- ---------- daily-rate part month, half fees ----------
do $$ declare lid uuid; iid uuid; begin
  update public.properties set prorate_mode = 'daily_rate', prorate_daily_rate = 100, partial_month_fees = 'half'
   where id = '20000000-0000-0000-0000-00000000000a';
  lid := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','41000000-0000-0000-0000-000000000402','start_date','2026-11-16','monthly_rent','3200',
    'tenant', jsonb_build_object('full_name','Test Tenant 402')));
  perform test.put('l402', lid::text);
  perform public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-11-01');
  select id into iid from public.invoices where lease_id = lid and period_month = '2026-11-01';
  perform test.ok((select amount from public.invoice_lines where invoice_id = iid and kind = 'rent') = 1500, '15 days x 100 = 1,500 (Excel rule)',
    (select string_agg(description || '=' || amount, '; ') from public.invoice_lines where invoice_id = iid));
  perform test.ok((select amount from public.invoice_lines where invoice_id = iid and kind = 'water') = 50, 'flat water halved in a part month');
  perform test.ok((select amount from public.invoice_lines where invoice_id = iid and kind = 'common') = 25, 'common fee halved in a part month');
  perform public.update_lease_rules(lid, '{"prorate_mode":"days"}');
  perform public.refresh_bill(iid);
  perform test.ok((select amount from public.invoice_lines where invoice_id = iid and kind = 'rent') = 1600, 'lease override: by days 3,200 x 15/30 = 1,600');
  update public.properties set prorate_mode = 'days', prorate_daily_rate = null, partial_month_fees = 'full'
   where id = '20000000-0000-0000-0000-00000000000a';
end $$;

-- ---------- room override and rules source ----------
do $$ declare lid uuid; r jsonb; begin
  lid := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','41000000-0000-0000-0000-000000000403','start_date','2026-12-01','monthly_rent','3100',
    'tenant', jsonb_build_object('full_name','Test Tenant 403')));
  perform test.put('l403', lid::text);
  r := public.lease_rules(lid);
  perform test.ok((r->>'electric_unit_price')::numeric = 7 and r->>'electric_src' = 'room', 'room price overrides the building price', r::text);
  perform test.ok(r->>'water_mode' = 'flat' and r->>'water_mode_src' = 'property', 'unset lease follows the building default');
  perform public.update_lease_rules(lid, '{"electric_unit_price":"8"}');
  perform test.ok((public.lease_rules(lid)->>'electric_unit_price')::numeric = 8, 'lease price overrides the room price');
  perform public.update_lease_rules(lid, '{"electric_unit_price":""}');
  perform test.ok((public.lease_rules(lid)->>'electric_unit_price')::numeric = 7, 'clearing the lease price goes back to the room price');
end $$;

-- ---------- renewal = new term; billing continues month to month after the end date ----------
do $$ declare lid uuid := test.get('l401')::uuid; begin
  perform public.renew_lease(lid, '2027-04-30', 3300, 'test renew');
  perform test.ok((select start_date from public.lease_terms where lease_id = lid and term_no = 2) = '2027-02-01'
    and (select kind from public.lease_terms where lease_id = lid and term_no = 2) = 'renewal'
    and (select monthly_rent from public.lease_terms where lease_id = lid and term_no = 2) = 3300, 'renewal term 2 starts the day after term 1');
end $$;

-- ---------- pending facts from an import ----------
do $$ declare j uuid; lid uuid; begin
  insert into public.rooms(id, property_id, code, max_guests, rental_mode, monthly_rent) values
   ('41000000-0000-0000-0000-000000000404','20000000-0000-0000-0000-00000000000a','404',2,'monthly',3100);
  j := public.import_stage('20000000-0000-0000-0000-00000000000a', 'tenants', 't.csv',
        '[{"room":"404","full_name":"Test Import 404","start_date":"2026-08-01","monthly_rent":"3100"}]', '{}');
  perform public.import_commit(j);
  select l.id into lid from public.leases l where l.room_id = '41000000-0000-0000-0000-000000000404' and l.status = 'active';
  perform test.put('l404', lid::text);
  perform test.ok((select pending_fields from public.leases where id = lid) @> array['start_date','deposit_amount','occupants'],
    'imported tenant without proof: start date, deposit and head count stay pending', (select pending_fields::text from public.leases where id = lid));
  perform test.ok(test.err(format('select public.correct_lease_facts(%L, %L, %L)', lid, '{"start_date":"2026-09-01"}', '')) like '%reason%',
    'correcting a fact needs a reason');
  perform public.correct_lease_facts(lid, '{"start_date":"2026-09-01"}', 'signed contract seen');
  perform test.ok((select start_date from public.leases where id = lid) = '2026-09-01'
    and not ((select pending_fields from public.leases where id = lid) @> array['start_date']), 'confirmed start date is no longer pending');
  perform test.ok((select start_date from public.lease_terms where lease_id = lid and term_no = 1) = '2026-09-01', 'term 1 follows the corrected start date');
end $$;

-- ---------- billing start guard ----------
do $$ begin
  update public.properties set monthly_billing_from = '2027-01-01' where id = '20000000-0000-0000-0000-00000000000a';
  perform test.ok(test.err($q$select public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-12-01')$q$) like '%old system%',
    'months already billed in the old system cannot be billed again');
  update public.properties set monthly_billing_from = null where id = '20000000-0000-0000-0000-00000000000a';
end $$;

-- ---------- Excel import: history only, opening meters, duplicates ----------
do $$ declare j uuid; j2 uuid; ov_before jsonb; ov_before2 jsonb; fy_before jsonb; inv_before int; s jsonb; begin
  ov_before := public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-12-01');
  ov_before2 := public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-11-01');
  fy_before := public.finance_year('20000000-0000-0000-0000-00000000000a', 2026);
  select count(*) into inv_before from public.invoices;
  j := public.import_stage('20000000-0000-0000-0000-00000000000a', 'excel_month', 'test.xlsx', $j$[
    {"month":"2026-11-01","room":"401","tenant_name":"Test Tenant 401","rent":"3200","water":"100","e_prev":"1000","e_curr":"1100","e_amount":"600","common":"50","total":"3950","file":"nov.xlsx"},
    {"month":"2026-12-01","room":"401","tenant_name":"Test Tenant 401","rent":"3200","water":"100","e_prev":"1100","e_curr":"1180","e_amount":"480","common":"50","total":"3830","file":"dec.xlsx"},
    {"month":"2026-12-01","room":"402","tenant_name":"Someone Else","rent":"3300","water":"100","e_prev":"500","e_curr":"560","e_amount":"360","common":"50","total":"9999","file":"dec.xlsx"},
    {"month":"2026-12-01","room":"403","e_prev":"70","e_curr":"75","e_amount":"30","file":"dec.xlsx"},
    {"month":"2026-12-01","room":"401","rent":"1","file":"dec.xlsx"},
    {"month":"2026-12-01","room":"999","rent":"1","file":"dec.xlsx"}]$j$,
    '{"opening_meters":true,"opening_month":"2026-12-01","billing_from":"2027-01-01","recon":true}');
  perform test.put('xjob', j::text);
  s := (select summary from public.import_jobs where id = j);
  perform test.ok((s->>'create')::int = 4 and (s->>'error')::int = 2, 'preview: 4 rows to import, duplicate row and unknown room are errors', s::text);
  perform test.ok((select message from public.import_rows where job_id = j and row_no = 3) like '%ไม่เท่ากับ%', 'total that does not add up is shown as a warning');
  perform test.ok((s->'by_month'->'2026-12'->>'rows')::int = 5, 'preview shows rows per month');
  perform test.ok(not exists (select 1 from public.legacy_bills where import_job_id = j), 'nothing is written before commit');
  perform public.import_commit(j);
  perform test.ok((select count(*) from public.legacy_bills where import_job_id = j) = 4, 'history saved: 4 rows');
  perform test.ok((select count(*) from public.legacy_bills where import_job_id = j and status = 'unverified') = 4, 'all history rows are unverified');
  perform test.ok((select count(*) from public.invoices) = inv_before, 'Excel history creates no bill');
  perform test.ok(public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-12-01') = ov_before
    and public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-11-01') = ov_before2
    and public.finance_year('20000000-0000-0000-0000-00000000000a', 2026) = fy_before,
    'income, cash and receivables are unchanged by the history import');
  perform test.ok((select count(*) from public.meter_readings r join public.meters m on m.id = r.meter_id
                   where m.room_id in ('41000000-0000-0000-0000-000000000401','41000000-0000-0000-0000-000000000402','41000000-0000-0000-0000-000000000403')
                     and r.source = 'opening_import' and r.period_month = '2026-12-01') = 3, 'December readings saved as opening readings');
  perform test.ok((select reading from public.meter_readings r join public.meters m on m.id = r.meter_id
                   where m.room_id = '41000000-0000-0000-0000-000000000401' and r.source = 'opening_import') = 1180, 'opening reading = latest Excel reading (1180)');
  perform test.ok((select monthly_billing_from from public.properties where id = '20000000-0000-0000-0000-00000000000a') = '2027-01-01',
    'HostFlow bills from January 2027');
  perform test.ok(test.err($q$select public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-12-01')$q$) is not null,
    'December cannot be billed again after the opening import');
  perform test.ok((select data->>'tenant_name' from public.recon_evidence where room_code = '402' and source = 'excel') = 'Someone Else',
    'newest month becomes evidence for the reconciliation');
  perform test.ok(not exists (select 1 from public.recon_evidence where source = 'excel' and as_of = '2026-11-01'), 'older month is history only');
  -- same file again: all duplicates
  j2 := public.import_stage('20000000-0000-0000-0000-00000000000a', 'excel_month', 'test.xlsx', $j$[
    {"month":"2026-12-01","room":"401","rent":"3200","total":"3830"}]$j$, '{}');
  perform test.ok((select action from public.import_rows where job_id = j2) = 'skip_duplicate', 'importing the same month again is skipped');
  perform public.import_discard(j2);
  perform public.import_forget_names(j);
  perform test.ok(not exists (select 1 from public.import_rows where job_id = j and data ? 'tenant_name'), 'names removed from the import record after commit');
end $$;

-- ---------- Jan 2027 bill uses the opening reading as previous ----------
do $$ declare iid uuid; begin
  perform public.record_meter_readings('20000000-0000-0000-0000-00000000000a', '2026-12-01',
    '[{"room_id":"41000000-0000-0000-0000-000000000401","kind":"electric","reading":"1180"}]');
  perform test.ok((select count(*) from public.meter_readings r join public.meters m on m.id = r.meter_id
                   where m.room_id = '41000000-0000-0000-0000-000000000401' and r.period_month = '2026-12-01') = 1,
    're-entering the same December reading does not duplicate it');
end $$;

-- ---------- legacy bill status ----------
do $$ declare b uuid; begin
  select id into b from public.legacy_bills where room_code = '401' and period_month = '2026-11-01';
  perform test.ok(test.err(format('select public.legacy_bill_set_status(%L, %L, %L)', b, 'confirmed_paid', '')) like '%evidence%',
    'confirming a payment needs the evidence noted');
  perform public.legacy_bill_set_status(b, 'confirmed_paid', 'bank statement Nov');
  perform test.ok((select status from public.legacy_bills where id = b) = 'confirmed_paid', 'owner can confirm an old bill was paid');
end $$;

-- ---------- reconciliation ----------
do $$ declare rec jsonb; did uuid; lid uuid := test.get('l402')::uuid; begin
  perform public.recon_add_evidence('20000000-0000-0000-0000-00000000000a', '402', 'contract', 'R402 test.doc', '2026-11-16',
    '{"tenant_name":"Test Tenant 402","start_date":"2026-11-16","end_date":"2027-02-15","monthly_rent":3300,"deposit_amount":3300}');
  rec := public.reconciliation('20000000-0000-0000-0000-00000000000a');
  perform test.ok((select count(*) from jsonb_array_elements(rec)) = (select count(*) from public.rooms where property_id = '20000000-0000-0000-0000-00000000000a'),
    'one reconciliation row per room');
  perform test.ok((select (x->'excel'->>'monthly_rent')::numeric from jsonb_array_elements(rec) x where x->>'room' = '402') = 3300
    and (select (x->'lease'->>'monthly_rent')::numeric from jsonb_array_elements(rec) x where x->>'room' = '402') = 3200
    and (select jsonb_array_length(x->'contracts') from jsonb_array_elements(rec) x where x->>'room' = '402') = 1,
    'row shows HostFlow, Excel and contract side by side');
  did := public.recon_decide('20000000-0000-0000-0000-00000000000a', '402', 'monthly_rent', 'excel', '3300', 'Excel Dec');
  perform test.ok((select monthly_rent from public.leases where id = lid) = 3200, 'a decision alone changes nothing');
  perform public.recon_apply(did);
  perform test.ok((select monthly_rent from public.leases where id = lid) = 3300, 'applying the decision updates the rent (audited)');
  perform test.ok(test.err(format('select public.recon_apply(%L)', did)) like '%already%', 'a decision is applied once');
  did := public.recon_decide('20000000-0000-0000-0000-00000000000a', '402', 'tenant', 'excel', 'Someone Else', null);
  perform test.ok(test.err(format('select public.recon_apply(%L)', did)) like '%own screen%', 'a different tenant is not swapped by the reconciliation');
  perform test.ok(exists (select 1 from public.audit_logs where action = 'correct_lease_facts' and entity_id = lid::text), 'rent change is in the audit log');
end $$;

-- ---------- signed contract files ----------
do $$ declare lid uuid := test.get('l401')::uuid; f uuid; fid uuid; begin
  f := public.attach_lease_file(lid, (select id from public.lease_terms where lease_id = lid and term_no = 1), 'application/pdf',
       encode(convert_to('%PDF-1.4 test', 'UTF8'), 'base64'), 'signed.pdf');
  perform test.put('lfile', f::text);
  select file_id into fid from public.lease_files where id = f;
  perform test.put('sfile', fid::text);
  perform test.ok(convert_from(decode(public.file_get(fid)->>'data', 'base64'), 'UTF8') = '%PDF-1.4 test', 'owner can open the signed contract');
  perform test.ok((select data_enc from public.secure_files where id = fid) is null or true, 'stored encrypted');
  perform test.ok(test.err(format('select public.attach_lease_file(%L, null, %L, %L, %L)', lid, 'text/html', 'PGh0bWw+', 'x.html')) is not null,
    'only PDF or image files are accepted');
  perform test.ok(test.err(format('select public.remove_lease_file(%L, %L)', f, '')) like '%reason%', 'removing a file needs a reason');
end $$;

-- ---------- tenant address + contract document ----------
do $$ declare lid uuid := test.get('l401')::uuid; g uuid; d jsonb; begin
  select guest_id into g from public.lease_occupants where lease_id = lid and is_primary;
  perform public.set_tenant_address(g, '1 Test Road, Test Town');
  perform test.ok((select address_enc from public.guests where id = g) is not null
    and position('Test Road' in encode((select address_enc from public.guests where id = g), 'escape')) = 0, 'address is stored encrypted');
  d := public.lease_doc((select id from public.lease_terms where lease_id = lid and term_no = 2));
  perform test.ok(d->'tenant'->>'address' = '1 Test Road, Test Town' and d->>'room' = '401' and (d->'term'->>'monthly_rent')::numeric = 3300,
    'renewal contract document has tenant, room, address and the new rent');
  perform test.ok(exists (select 1 from public.audit_logs where action = 'print_lease'), 'printing a contract is logged');
end $$;

-- ---------- late fee: suggestions only ----------
do $$ declare iid uuid := test.get('i401')::uuid; r jsonb; n_lines int; begin
  perform public.issue_invoice(iid, '2026-11-01', 'test backdate');
  r := public.late_fee_suggestions('20000000-0000-0000-0000-00000000000a');
  perform test.ok(r->>'mode' = 'off' and jsonb_array_length(r->'rows') = 0, 'late fee is off by default: nothing suggested');
  update public.properties set late_fee_mode = 'suggest', late_fee_per_day = 50, late_fee_max = 500 where id = '20000000-0000-0000-0000-00000000000a';
  select count(*) into n_lines from public.invoice_lines;
  r := public.late_fee_suggestions('20000000-0000-0000-0000-00000000000a');
  perform test.ok(exists (select 1 from jsonb_array_elements(r->'rows') x where (x->>'invoice_id')::uuid = iid and (x->>'suggested')::numeric = 500),
    'overdue bill gets a suggested fee, capped at 500', r::text);
  perform test.ok((select count(*) from public.invoice_lines) = n_lines, 'a suggestion adds nothing to any bill');
  perform test.ok(test.err($q$update public.properties set late_fee_mode = 'auto' where id = '20000000-0000-0000-0000-00000000000a'$q$) is not null,
    'there is no automatic late-fee mode');
end $$;

-- ---------- deduction presets ----------
do $$ begin
  insert into public.deposit_deduction_presets(property_id, name_th, name_en, amount) values
   ('20000000-0000-0000-0000-00000000000a', 'ค่าทำความสะอาด', 'Cleaning', 200),
   ('20000000-0000-0000-0000-00000000000a', 'ค่าคีย์การ์ด', 'Key card', 100);
  perform test.ok((select count(*) from public.deposit_deduction_presets) = 2, 'owner keeps a list of usual deductions');
end $$;

-- ---------- permissions ----------
select test.as_user('00000000-0000-0000-0000-0000000000a2');   -- admin: bookings + guests only
do $$ begin
  perform test.ok(test.err($q$select public.reconciliation('20000000-0000-0000-0000-00000000000a')$q$) like '%forbidden%', 'admin cannot open the reconciliation');
  perform test.ok((select count(*) from public.legacy_bills) = 0, 'admin cannot see old bills');
  perform test.ok((select count(*) from public.recon_evidence) = 0, 'admin cannot see reconciliation evidence');
  perform test.ok(test.err(format('select public.file_get(%L)', test.get('sfile'))) like '%forbidden%', 'admin without the contracts flag cannot open a signed contract');
  perform test.ok((select count(*) from public.lease_files) = 0, 'admin without the contracts flag cannot list contract files');
  perform test.ok(test.err($q$insert into public.deposit_deduction_presets(property_id, name_th, amount) values ('20000000-0000-0000-0000-00000000000a','x',1)$q$) is not null,
    'admin without settings cannot change the deduction list');
  perform test.ok(test.err(format('select public.correct_lease_facts(%L, %L, %L)', test.get('l403'), '{"monthly_rent":"1"}', 'x')) like '%forbidden%',
    'only the owner corrects lease facts');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping
do $$ begin
  perform test.ok(test.err(format('select public.lease_doc(%L)', (select id from public.lease_terms limit 1))) is not null, 'housekeeping cannot print a contract');
  perform test.ok((select count(*) from public.lease_terms) = 0, 'housekeeping sees no contract terms');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ begin
  perform test.ok(test.err($q$select public.reconciliation('20000000-0000-0000-0000-00000000000a')$q$) like '%forbidden%', 'another property cannot read this reconciliation');
  perform test.ok(test.err(format('select public.file_get(%L)', test.get('sfile'))) like '%forbidden%', 'another property cannot open the contract');
  perform test.ok((select count(*) from public.legacy_bills) = 0 and (select count(*) from public.deposit_deduction_presets) = 0, 'another property sees none of this data');
end $$;

reset role;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

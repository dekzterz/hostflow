-- Phase 2B.1 tests: rules the owner confirmed on 2026-12-19, checked on TEST data only.
--   storage room: no lease, no bill, not vacant, not rent income, history kept
--   due day 5 (building default) and per-lease due day
--   water 100 per person, by the real head count; special adjustment per lease / per bill
-- Runs after 40_phase2b_tests.sql in the same database.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

do $$ begin
  insert into public.rooms(id, property_id, code, max_guests, rental_mode, monthly_rent, floor) values
   ('51000000-0000-0000-0000-000000000501','20000000-0000-0000-0000-00000000000a','501',2,'monthly',3200,5),
   ('51000000-0000-0000-0000-000000000502','20000000-0000-0000-0000-00000000000a','502',2,'monthly',3100,5),
   ('51000000-0000-0000-0000-000000000503','20000000-0000-0000-0000-00000000000a','503',2,'monthly',3000,5),
   ('51000000-0000-0000-0000-000000000504','20000000-0000-0000-0000-00000000000a','504',2,'monthly',3000,5);
  update public.properties set bill_due_day = 5, water_mode_default = 'per_person', water_per_person = 100,
         monthly_billing_from = null, prorate_mode = 'days', partial_month_fees = 'full'
   where id = '20000000-0000-0000-0000-00000000000a';
  perform test.ok(true, 'setup: rooms 501-504, due day 5, water 100 per person');
end $$;

-- ---------- storage room ----------
do $$ declare lid uuid; begin
  update public.rooms set rental_mode = 'storage' where id = '51000000-0000-0000-0000-000000000503';
  perform test.ok((select status from public.rooms where id = '51000000-0000-0000-0000-000000000503') = 'inactive',
    'a storage room is taken off the market (inactive)');
  perform test.ok(test.err($q$select public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','51000000-0000-0000-0000-000000000503','start_date','2026-12-01','monthly_rent','3000',
    'tenant', jsonb_build_object('full_name','Test Storage')))$q$) like '%not rentable%', 'a storage room cannot get a tenant');
  lid := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','51000000-0000-0000-0000-000000000504','start_date','2026-12-01','monthly_rent','3000',
    'tenant', jsonb_build_object('full_name','Test Tenant 504')));
  perform test.put('l504', lid::text);
  perform test.ok(test.err($q$update public.rooms set rental_mode = 'storage' where id = '51000000-0000-0000-0000-000000000504'$q$) like '%has a tenant%',
    'a room with a tenant cannot be turned into storage');
  perform test.ok(exists (select 1 from public.audit_logs where entity = 'rooms' and entity_id = '51000000-0000-0000-0000-000000000503'),
    'the change to storage is in the audit log (history kept)');
end $$;

-- ---------- water per person, due day ----------
do $$ declare l1 uuid; l2 uuid; i1 uuid; i2 uuid; i4 uuid; r jsonb; before numeric; begin
  l1 := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','51000000-0000-0000-0000-000000000501','start_date','2026-12-01','monthly_rent','3200',
    'tenant', jsonb_build_object('full_name','Test Tenant 501')));
  l2 := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','51000000-0000-0000-0000-000000000502','start_date','2026-12-01','monthly_rent','3100',
    'tenant', jsonb_build_object('full_name','Test Tenant 502'), 'co_tenants', jsonb_build_array(jsonb_build_object('full_name','Test Co 502'))));
  perform test.put('l501', l1::text); perform test.put('l502', l2::text);
  r := public.lease_rules(l1);
  perform test.ok(r->>'water_mode' = 'per_person' and (r->>'water_per_person')::numeric = 100 and r->>'water_mode_src' = 'property',
    'a new lease follows the building rule: water 100 per person', r::text);
  perform test.ok((r->>'due_day')::int = 5, 'a new lease is due on the 5th by default');
  perform public.update_lease_rules(l1, '{"occupants":"1"}');
  perform public.update_lease_rules(l2, '{"occupants":"2","due_day":"10"}');

  perform public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-12-01');
  select id into i1 from public.invoices where lease_id = l1 and period_month = '2026-12-01';
  select id into i2 from public.invoices where lease_id = l2 and period_month = '2026-12-01';
  select id into i4 from public.invoices where lease_id = test.get('l504')::uuid and period_month = '2026-12-01';
  perform test.ok((select amount from public.invoice_lines where invoice_id = i1 and kind = 'water') = 100, '1 person = water 100');
  perform test.ok((select amount from public.invoice_lines where invoice_id = i2 and kind = 'water') = 200, '2 persons = water 200');
  perform test.ok(not exists (select 1 from public.invoices i join public.leases l on l.id = i.lease_id
                               where l.room_id = '51000000-0000-0000-0000-000000000503'), 'no bill for the storage room');

  -- special case: a lease-level rate, then back to the building rule
  perform public.update_lease_rules(l2, '{"water_per_person":"80"}');
  perform public.refresh_bill(i2);
  perform test.ok((select amount from public.invoice_lines where invoice_id = i2 and kind = 'water') = 160, 'special rate for one lease: 2 x 80 = 160');
  perform public.update_lease_rules(l2, '{"water_per_person":""}');
  perform public.refresh_bill(i2);
  perform test.ok((select amount from public.invoice_lines where invoice_id = i2 and kind = 'water') = 200, 'clearing the special rate goes back to 100 per person');
  perform test.ok((select water_per_person from public.properties where id = '20000000-0000-0000-0000-00000000000a') = 100,
    'the building rule is unchanged by a special case');
  -- special case on one bill only
  select total into before from public.invoices where id = i2;
  perform public.add_bill_line(i2, 'discount', 'ลดค่าน้ำพิเศษ (ทดสอบ)', 50);
  perform test.ok((select total from public.invoices where id = i2) = before - 50
              and (select total from public.invoices where id = i1) = (select sum(amount) from public.invoice_lines where invoice_id = i1), 'a one-off discount line adjusts only this bill',
    (select total::text from public.invoices where id = i2));

  -- head count unknown: the bill is flagged and cannot be issued
  perform test.ok((select needs_review from public.invoices where id = i4) like '%จำนวนผู้พัก%', 'unknown head count is flagged');
  perform test.ok(test.err(format('select public.issue_invoice(%L)', i4)) like '%occupants%', 'a bill with an unknown head count cannot be issued');

  -- due date on the issued bill
  perform public.issue_invoice(i1);
  perform public.issue_invoice(i2);
  perform test.ok((select due_date from public.invoices where id = i1) = '2027-01-05', 'December bill is due 5 January',
    (select due_date::text from public.invoices where id = i1));
  perform test.ok((select due_date from public.invoices where id = i2) = '2027-01-10', 'a lease with its own due day (10th) keeps it');
end $$;

-- ---------- reports leave the storage room out ----------
do $$ declare rr jsonb; o jsonb; exp_total numeric; exp_rentable int; begin
  rr := public.rent_roll('20000000-0000-0000-0000-00000000000a');
  perform test.ok(rr->'storage' ? '503', 'rent roll lists 503 as storage', rr::text);
  select count(*) into exp_rentable from public.rooms where property_id = '20000000-0000-0000-0000-00000000000a'
    and rental_mode in ('monthly','flex') and status = 'active';
  perform test.ok((rr->>'rentable')::int = exp_rentable and not exists (
      select 1 from public.rooms where id = '51000000-0000-0000-0000-000000000503' and rental_mode in ('monthly','flex')),
    'the storage room is not a rentable room');
  perform test.ok((rr->>'vacant')::int = (rr->>'rentable')::int - (rr->>'occupied')::int, 'vacant = rentable - occupied (storage not counted as vacant)');
  select coalesce(sum(x.monthly_rent), 0) into exp_total from (
    select distinct on (l.room_id) l.monthly_rent from public.leases l join public.rooms r on r.id = l.room_id
    where r.property_id = '20000000-0000-0000-0000-00000000000a' and r.rental_mode in ('monthly','flex') and r.status = 'active'
      and l.status in ('active','notice') order by l.room_id, l.start_date desc) x;
  perform test.ok((rr->>'monthly_rent_total')::numeric = exp_total, 'current rent per month counts rentable rooms only');
  o := public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-12-01');
  perform test.ok((o->'rooms'->>'total')::int = (select count(*) from public.rooms where property_id = '20000000-0000-0000-0000-00000000000a'
      and rental_mode <> 'storage' and status <> 'inactive'), 'building overview room count leaves storage out');
end $$;

select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping
do $$ begin
  perform test.ok(test.err($q$select public.rent_roll('20000000-0000-0000-0000-00000000000a')$q$) like '%forbidden%', 'housekeeping cannot see the rent roll');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ begin
  perform test.ok(test.err($q$select public.rent_roll('20000000-0000-0000-0000-00000000000a')$q$) like '%forbidden%', 'another property cannot see the rent roll');
end $$;

reset role;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

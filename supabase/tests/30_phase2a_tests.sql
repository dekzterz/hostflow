-- Phase 2A safety tests: monthly leases, occupancy, meters, bills (no double billing),
-- partial payments, deposits kept apart from income, documents (backdate / void history),
-- online check-in links, tenant bill links + slips, TM.30 per person, import preview, permissions.
-- Runs after 10_core_tests.sql in the same database (reuses its fixtures). All data is TEST data.

reset role;
create table test.ctx (k text primary key, v text);
grant select, insert, update on test.ctx to authenticated, anon;
grant usage on schema test to anon;
grant insert, select on test.results to anon;
grant usage on sequence test.results_n_seq to anon;
grant execute on function test.ok(boolean, text, text) to anon;
create function test.put(k text, v text) returns void language sql as
$$ insert into test.ctx values (k, v) on conflict (k) do update set v = excluded.v $$;
create function test.get(k text) returns text language sql as $$ select v from test.ctx where ctx.k = get.k $$;
-- returns the error message, or null if the statement worked
create function test.err(sql text) returns text language plpgsql as
$$ begin execute sql; return null; exception when others then return sqlerrm; end $$;
grant execute on function test.put(text, text), test.get(text), test.err(text) to authenticated, anon;
delete from test.results;

set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

-- ---------- setup: monthly rooms + building rates ----------
do $$ begin
  insert into public.rooms(id, property_id, code, max_guests, rental_mode, monthly_rent) values
   ('31000000-0000-0000-0000-000000000201','20000000-0000-0000-0000-00000000000a','201',2,'monthly',3000),
   ('31000000-0000-0000-0000-000000000202','20000000-0000-0000-0000-00000000000a','202',2,'monthly',3100);
  update public.properties set electric_unit_price = 6, water_flat_fee = 100, common_fee = 50
   where id = '20000000-0000-0000-0000-00000000000a';
  perform test.ok(true, 'owner sets up monthly rooms and building rates');
end $$;

-- ---------- lease = move in ----------
do $$ declare lid uuid; begin
  lid := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','31000000-0000-0000-0000-000000000201','start_date','2026-10-15','monthly_rent','3000','deposit_amount','6000',
    'tenant', jsonb_build_object('full_name','Test Tenant One','phone','000-000-0000','nationality','THA'),
    'move_in_readings', jsonb_build_object('electric','100'),
    'deposit_received', jsonb_build_object('amount','6000','method','cash','received_on','2026-10-15')));
  perform test.put('lease1', lid::text);
  perform test.ok((select lease_no from public.leases where id = lid) = 'L2026-001', 'lease gets a running number L2026-001');
  perform test.ok((select balance from public.deposit_balances where lease_id = lid) = 6000, 'deposit 6,000 is held for the tenant');
  perform test.ok((select count(*) from public.room_occupancies where lease_id = lid) = 1, 'lease holds the room in the occupancy table');
end $$;

do $$ begin
  perform test.ok(test.err($q$select public.save_reservation('20000000-0000-0000-0000-00000000000a', '{"room_id":"31000000-0000-0000-0000-000000000201","check_in_date":"2027-01-03","check_out_date":"2027-01-05","adults":1,"channel":"direct"}')$q$) like '%no_overlap_daily_monthly%',
    'daily booking inside a monthly lease is rejected');
  perform test.ok(test.err($q$select public.create_lease('20000000-0000-0000-0000-00000000000a', '{"room_id":"31000000-0000-0000-0000-000000000201","start_date":"2026-12-01","monthly_rent":"3000","tenant":{"full_name":"Test Tenant X"}}')$q$) like '%no_overlap%',
    'second lease on an occupied room is rejected');
  perform test.ok(test.err($q$select public.create_lease('20000000-0000-0000-0000-00000000000a', '{"room_id":"30000000-0000-0000-0000-000000000101","start_date":"2027-01-11","monthly_rent":"3000","tenant":{"full_name":"Test Tenant X"}}')$q$) like '%no_overlap%',
    'lease over an existing daily booking is rejected');
  perform test.ok(test.err($q$insert into public.invoices(property_id, kind) values ('20000000-0000-0000-0000-00000000000a','other')$q$) is not null,
    'bills cannot be written directly (functions only)');
  perform test.ok(test.err($q$update public.leases set monthly_rent = 1 where lease_no = 'L2026-001'$q$) is not null
    or (select monthly_rent from public.leases where lease_no = 'L2026-001') = 3000, 'leases cannot be changed directly');
end $$;

-- ---------- meters ----------
select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping walks the building
do $$ begin
  perform test.ok(public.record_meter_readings('20000000-0000-0000-0000-00000000000a', '2026-10-01',
    '[{"room_id":"31000000-0000-0000-0000-000000000201","kind":"electric","reading":"130"}]') = 1, 'housekeeping can record meter readings');
  perform test.ok((select count(*) from public.leases) = 0, 'housekeeping cannot see leases');
  perform test.ok((select count(*) from public.deposit_ledger) = 0, 'housekeeping cannot see deposits');
  perform test.ok(test.err($q$select public.generate_bills('20000000-0000-0000-0000-00000000000a','2026-10-01')$q$) like 'forbidden%',
    'housekeeping cannot make bills');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ begin
  perform test.ok(test.err($q$select public.record_meter_readings('20000000-0000-0000-0000-00000000000a', '2026-11-01', '[{"room_id":"31000000-0000-0000-0000-000000000201","kind":"electric","reading":"120"}]')$q$) like '%lower than last month%',
    'reading lower than last month is refused');
  perform test.ok(test.err($q$select public.record_meter_readings('20000000-0000-0000-0000-00000000000a', '2026-10-01', '[{"room_id":"31000000-0000-0000-0000-000000000201","kind":"electric","reading":"131"}]')$q$) like '%reason%',
    'changing a reading needs a reason');
  perform public.record_meter_readings('20000000-0000-0000-0000-00000000000a', '2026-10-01',
    '[{"room_id":"31000000-0000-0000-0000-000000000201","kind":"electric","reading":"130"}]');
  perform test.ok((select count(*) from public.meter_readings where period_month = '2026-10-01' and read_type = 'regular') = 1,
    'same reading again does nothing');
  perform test.ok(test.err($q$delete from public.meter_readings$q$) is not null, 'meter readings cannot be deleted');
end $$;

-- ---------- bills ----------
do $$ declare r jsonb; iid uuid; begin
  r := public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-10-01');
  perform test.ok((r->>'created')::int = 1, 'October bill created', r::text);
  select id into iid from public.invoices where lease_id = test.get('lease1')::uuid and period_month = '2026-10-01';
  perform test.put('inv_oct', iid::text);
  -- rent 3000 * 17/31 = 1645.16, electric 30 * 6 = 180, water flat 100, common 50
  perform test.ok((select total from public.invoices where id = iid) = 1975.16, 'prorated rent + electric + water + common = 1,975.16',
    (select total from public.invoices where id = iid)::text);
  r := public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-10-01');
  perform test.ok((r->>'created')::int = 0 and (r->>'skipped')::int = 1, 'running bills again does not bill twice');
  r := public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-11-01');
  perform test.ok((select needs_review from public.invoices where lease_id = test.get('lease1')::uuid and period_month = '2026-11-01') like '%มิเตอร์ไฟ%',
    'bill without a meter reading is marked for review');
  perform test.ok((select total from public.invoices where lease_id = test.get('lease1')::uuid and period_month = '2026-11-01') = 3150,
    'November full month: 3000 + 100 + 50');
end $$;

do $$ declare iid uuid := test.get('inv_oct')::uuid; n text; begin
  perform test.ok(test.err(format('select public.issue_invoice(%L, %L, null)', iid, '2026-11-01')) like '%reason%', 'backdated bill needs a reason');
  perform test.ok(test.err(format('select public.issue_invoice(%L, %L, null)', iid, '2027-05-01')) like '%future%', 'bill cannot be dated in the future');
  n := public.issue_invoice(iid, '2026-11-01', 'test: issued on paper on 1 Nov');
  perform test.ok(n = 'INV2026-0001', 'issued bill gets number INV2026-0001', n);
  perform test.ok((select backdate_reason from public.invoices where id = iid) is not null, 'backdate reason is kept');
  perform test.ok((select snapshot->>'customer' from public.invoices where id = iid) = 'Test Tenant One', 'bill content is frozen in a snapshot');
  perform test.ok(test.err(format('select public.add_bill_line(%L, %L, %L, 10)', iid, 'other', 'x')) like '%already issued%',
    'issued bill cannot be changed');
  perform test.ok(test.err(format('select public.issue_invoice(%L)', iid)) like '%already issued%', 'bill cannot be issued twice');
end $$;

-- ---------- partial payments ----------
do $$ declare iid uuid := test.get('inv_oct')::uuid; p1 uuid; p1b uuid; p2 uuid; rc uuid; begin
  p1 := public.record_lease_payment(test.get('lease1')::uuid, '{"amount":"1000","method":"transfer","received_on":"2026-11-03","idempotency_key":"aaaaaaaa-0000-0000-0000-000000000001"}');
  perform test.ok((select status from public.invoices where id = iid) = 'partial' and (select paid from public.invoices where id = iid) = 1000,
    'partial payment: 1,000 paid, status partial');
  p1b := public.record_lease_payment(test.get('lease1')::uuid, '{"amount":"1000","method":"transfer","received_on":"2026-11-03","idempotency_key":"aaaaaaaa-0000-0000-0000-000000000001"}');
  perform test.ok(p1 = p1b and (select paid from public.invoices where id = iid) = 1000, 'same payment sent twice is recorded once');
  perform test.ok(test.err($q$select public.record_lease_payment((select test.get('lease1'))::uuid, '{"amount":"5000","method":"transfer","received_on":"2026-11-04","idempotency_key":"aaaaaaaa-0000-0000-0000-000000000002"}')$q$) like '%exceeds%',
    'payment more than the amount owed is refused');
  perform test.ok(test.err($q$select public.record_lease_payment((select test.get('lease1'))::uuid, '{"amount":"10","method":"transfer","received_on":"2099-01-01","idempotency_key":"aaaaaaaa-0000-0000-0000-000000000003"}')$q$) like '%future%',
    'payment date in the future is refused');
  perform test.ok(test.err(format('select public.void_invoice(%L, %L)', iid, 'test')) like '%payments%', 'a bill with money on it cannot be voided');
  p2 := public.record_lease_payment(test.get('lease1')::uuid, '{"amount":"975.16","method":"cash","received_on":"2026-11-05","idempotency_key":"aaaaaaaa-0000-0000-0000-000000000004"}');
  perform test.ok((select status from public.invoices where id = iid) = 'paid', 'second payment completes the bill (paid)');
  perform test.put('pay2', p2::text);
  perform public.void_payment(p2, 'test: wrong amount');
  perform test.ok((select status from public.invoices where id = iid) = 'partial' and (select paid from public.invoices where id = iid) = 1000,
    'voiding a payment gives the bill its balance back');
  perform test.ok((select count(*) from public.payments where id = p2 and voided_at is not null) = 1, 'voided payment stays in history');
  perform test.ok(test.err(format('select public.issue_receipt(%L, %L)', p2, 'th')) is not null, 'no receipt for a voided payment');
  perform test.ok(test.err(format('select public.issue_receipt_on(%L, %L, %L, %L)', p1, 'th', '2026-11-01', 'x')) like '%before the money%',
    'receipt cannot be dated before the money arrived');
  rc := public.issue_receipt(p1, 'th');
  perform test.ok((select snapshot->'lease'->'bills'->0->>'number' from public.receipts where id = rc) = 'INV2026-0001',
    'receipt for a monthly payment lists the bill it paid');
end $$;

-- ---------- deposits: kept apart from income ----------
do $$ declare iid uuid := test.get('inv_oct')::uuid; lid uuid := test.get('lease1')::uuid; o jsonb; begin
  perform public.deposit_deduct(lid, jsonb_build_object('amount','500','invoice_id',iid,'note','test deduction'));
  perform test.ok((select balance from public.deposit_balances where lease_id = lid) = 5500, 'deduction lowers the deposit to 5,500');
  perform test.ok((select paid from public.invoices where id = iid) = 1500, 'deduction pays the bill');
  o := public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-11-01');
  perform test.ok((o->'cash_in'->>'monthly')::numeric = 1000, 'deduction is not counted as cash received', o->'cash_in'->>'monthly');
  o := public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-10-01');
  perform test.ok((o->'cash_in'->>'deposits_received')::numeric = 6000 and (o->'income'->>'monthly')::numeric = 1975.16,
    'deposit received is shown apart and is not income', o::text);
  perform test.ok((o->>'deposits_held')::numeric = 5500, 'deposits held = 5,500');
  perform test.ok(test.err(format('select public.deposit_refund(%L, %L)', lid, '{"amount":"6000","entry_date":"2026-12-01"}')) like '%below zero%',
    'refund more than the deposit is refused');
  perform public.deposit_refund(lid, '{"amount":"5500","entry_date":"2026-12-01","method":"transfer"}');
  perform test.ok((select balance from public.deposit_balances where lease_id = lid) = 0, 'refund brings the deposit to 0');
  perform test.ok(test.err(format('select public.deposit_forfeit(%L, %L)', lid, '{"amount":"1","note":"x"}')) like '%below zero%',
    'nothing left to forfeit');
  perform test.ok((select count(*) from public.deposit_ledger where lease_id = lid) = 3, 'deposit history: received, deducted, refunded');
  perform test.ok(test.err($q$delete from public.deposit_ledger$q$) is not null, 'deposit history cannot be deleted');
end $$;

-- ---------- void + re-issue keeps history ----------
do $$ declare nov uuid; nid uuid; begin
  select id into nov from public.invoices where lease_id = test.get('lease1')::uuid and period_month = '2026-11-01';
  perform public.issue_invoice(nov);
  perform public.void_invoice(nov, 'test: wrong rent');
  perform test.ok((select status from public.invoices where id = nov) = 'void' and (select invoice_no from public.invoices where id = nov) is not null,
    'voided bill keeps its number and reason');
  nid := public.reissue_invoice(nov);
  perform test.ok((select status from public.invoices where id = nid) = 'draft' and (select replaces_id from public.invoices where id = nov) = nid,
    're-issue makes a new draft linked to the voided bill');
  perform test.ok((public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-11-01')->>'created')::int = 0,
    'still only one live bill for November');
  perform test.ok(test.err(format('update public.invoices set status = %L where id = %L', 'issued', nov)) is not null
    or (select status from public.invoices where id = nov) = 'void', 'a voided bill cannot be brought back');
end $$;

-- ---------- daily bill ----------
do $$ declare rid uuid; iid uuid; begin
  rid := public.save_reservation('20000000-0000-0000-0000-00000000000a', '{"room_id":"30000000-0000-0000-0000-000000000103","check_in_date":"2026-12-20","check_out_date":"2026-12-22","adults":2,"channel":"direct","gross_amount":"1800","primary_guest":{"full_name":"Test Guest Primary","nationality":"JPN"}}');
  perform test.put('res1', rid::text);
  iid := public.create_booking_invoice(rid);
  perform test.ok(public.create_booking_invoice(rid) = iid, 'one bill per booking');
  perform public.issue_invoice(iid);
  perform test.ok((select total from public.invoices where id = iid) = 1800, 'daily bill = booking price');
  perform public.record_payment(rid, '{"kind":"payment","method":"transfer","amount":"1800","received_on":"2026-12-18","idempotency_key":"bbbbbbbb-0000-0000-0000-000000000001"}');
  perform test.ok((select balance from public.invoice_balances where invoice_id = iid) = 0, 'daily bill shows paid from the booking payments');
end $$;

-- ---------- permissions ----------
select test.as_user('00000000-0000-0000-0000-0000000000a2');   -- admin: bookings + guests only
do $$ begin
  perform test.ok(test.err($q$select public.create_lease('20000000-0000-0000-0000-00000000000a', '{"room_id":"31000000-0000-0000-0000-000000000202","start_date":"2026-12-01","monthly_rent":"3000","tenant":{"full_name":"Test"}}')$q$) like 'forbidden%',
    'admin without money permission cannot create a lease');
  perform test.ok((select count(*) from public.invoices) = 0, 'admin without money permission sees no bills');
  perform test.ok((select count(*) from public.payment_slips) = 0, 'admin without money permission sees no slips');
  perform test.ok(test.err($q$select public.building_overview('20000000-0000-0000-0000-00000000000a','2026-10-01')$q$) like 'forbidden%',
    'admin without money permission cannot open the building overview');
  perform test.ok(test.err($q$select public.import_stage('20000000-0000-0000-0000-00000000000a','rooms','x.csv','[{"code":"999"}]','{}')$q$) like 'forbidden%',
    'only the owner can import');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ begin
  perform test.ok((select count(*) from public.leases) = 0 and (select count(*) from public.invoices) = 0
    and (select count(*) from public.deposit_ledger) = 0 and (select count(*) from public.meter_readings) = 0,
    'owner of B sees no leases, bills, deposits or meters of A');
  perform test.ok(test.err($q$select public.generate_bills('20000000-0000-0000-0000-00000000000a','2026-10-01')$q$) like 'forbidden%',
    'owner of B cannot make bills for A');
  perform test.ok(test.err(format('select public.record_lease_payment(%L, %L)', test.get('lease1'), '{"amount":"1","received_on":"2026-12-01","idempotency_key":"cccccccc-0000-0000-0000-000000000001"}')) like 'forbidden%',
    'owner of B cannot record money for A');
end $$;

-- ---------- online check-in link ----------
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare r jsonb; begin
  r := public.create_checkin_link('daily', test.get('res1')::uuid, 2, 7);
  perform test.put('ci_token', r->>'token'); perform test.put('ci_link', r->>'id');
  perform test.ok(length(r->>'token') >= 40, 'check-in link has a long random token');
  perform test.ok((select count(*) from public.checkin_links where id = (r->>'id')::uuid) = 1, 'link is stored');
  perform test.ok(test.err($q$select token_hash from public.checkin_links$q$) like '%permission%', 'link hash is not readable by staff');
end $$;
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$ declare r jsonb; tok text := test.get('ci_token'); begin
  perform test.ok((public.checkin_open('wrong-token')->>'ok')::boolean = false, 'wrong token opens nothing');
  r := public.checkin_open(tok);
  perform test.ok((r->>'ok')::boolean and r->>'room' = '103', 'guest sees the room of this stay');
  perform test.ok(r::text not like '%Test Guest Primary%', 'guest page shows no guest names');
  perform test.ok(test.err($q$select * from public.reservations$q$) like '%permission%', 'signed-out visitor cannot read bookings');
  perform test.ok(test.err($q$select public.tm30_people('20000000-0000-0000-0000-00000000000a','2000-01-01')$q$) like '%permission%',
    'signed-out visitor cannot call staff functions');
  perform test.ok(test.err(format('select public.checkin_submit(%L, %L)', tok,
    '{"house_rules_ok":true,"privacy_ok":true,"guests":[{"first_name":"Somchai","last_name":"Test","nationality":"THA","gender":"M","birth_date":"1990-01-01","id_no":"1101700230701"}]}')) like '%Thai ID%',
    'wrong Thai ID checksum is refused');
  perform test.ok(test.err(format('select public.checkin_submit(%L, %L)', tok,
    '{"house_rules_ok":false,"privacy_ok":true,"guests":[{"first_name":"A","last_name":"B","nationality":"JPN","gender":"F","birth_date":"1990-01-01","id_no":"TZ1234567","entry_date":"2026-12-01"}]}')) like '%accept%',
    'house rules must be accepted');
  perform test.ok(test.err(format('select public.checkin_submit(%L, %L)', tok,
    '{"house_rules_ok":true,"privacy_ok":true,"guests":[{"first_name":"A","last_name":"B","nationality":"JPN","gender":"F","birth_date":"1990-01-01","id_no":"TZ1234567"}]}')) like '%entry date%',
    'foreign guest must give the entry date');
  r := public.checkin_submit(tok, '{"lang":"en","arrival_time":"15:30","house_rules_ok":true,"privacy_ok":true,"guests":[
     {"first_name":"Hanako","last_name":"Testyama","nationality":"JPN","gender":"F","birth_date":"1991-02-03","id_no":"TZ1234567","entry_date":"2026-12-15","visa_type":"Exempt","point_of_entry":"BKK","arrival_card_no":"TDAC0001","photo_b64":"aGVsbG8=","photo_mime":"image/jpeg"},
     {"first_name":"Somchai","last_name":"Test","nationality":"THA","gender":"M","birth_date":"1990-01-01","id_no":"1-1017-00230-70-8"}]}');
  perform test.ok((r->>'ok')::boolean and (r->>'guests')::int = 2, 'guest types details for 2 people (foreign + Thai)');
end $$;
reset role;
do $$ begin
  perform test.ok((select count(*) from public.checkin_submission_guests where id_no_enc::text like '%TZ1234567%') = 0
    and (select count(*) from public.checkin_submission_guests where id_last4 = '4567') = 1, 'ID numbers are stored encrypted (last 4 shown)');
  perform test.ok((select count(*) from public.audit_logs where after::text like '%TZ1234567%') = 0, 'ID number never appears in the audit log');
  perform test.ok((select count(*) from public.notifications where type = 'checkin_submitted') >= 1, 'owner is notified (no personal data)');
  perform test.ok((select count(*) from public.notifications where type = 'checkin_submitted' and payload::text like '%Hanako%') = 0,
    'notification has no names');
end $$;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare inbox jsonb; sid uuid; ppl jsonb; begin
  perform test.ok(test.err($q$select id_no_enc from public.checkin_submission_guests$q$) like '%permission%', 'staff cannot read the encrypted ID column');
  inbox := public.checkin_inbox('20000000-0000-0000-0000-00000000000a');
  sid := (inbox->0->>'id')::uuid;
  perform test.ok(inbox::text not like '%TZ1234567%', 'review list shows only the last 4 digits');
  perform public.checkin_review(sid, true, null);
  perform test.ok((select count(*) from public.reservation_guests where reservation_id = test.get('res1')::uuid) = 2,
    'approve: first person fills the primary guest, second is added (no duplicate)');
  perform test.ok((select full_name from public.guests g join public.reservation_guests rg on rg.guest_id = g.id
                   where rg.reservation_id = test.get('res1')::uuid and rg.is_primary) = 'Hanako Testyama', 'primary guest name updated from check-in');
  ppl := public.tm30_people('20000000-0000-0000-0000-00000000000a', '2026-12-01');
  perform test.ok((select count(*) from jsonb_array_elements(ppl) x where x->>'stay_id' = test.get('res1')) = 1,
    'TM.30 list: the foreign guest only (Thai guest not needed)');
  perform test.ok((select x->>'status' from jsonb_array_elements(ppl) x where x->>'stay_id' = test.get('res1')) = 'ready',
    'TM.30 data ready without re-typing');
  perform test.ok((public.tm30_export_rows('20000000-0000-0000-0000-00000000000a',
    array(select (x->>'guest_id')::uuid from jsonb_array_elements(ppl) x where x->>'stay_id' = test.get('res1')))->0->>'passport_no') = 'TZ1234567',
    'TM.30 export gives the full passport number to the owner (logged)');
  perform test.ok(test.err(format('select public.checkin_review(%L, true, null)', sid)) like '%already%', 'a check-in can be approved once');
  perform public.revoke_checkin_link(test.get('ci_link')::uuid);
end $$;
reset role; set role anon;
do $$ begin
  perform test.ok((public.checkin_open(test.get('ci_token'))->>'ok')::boolean = false, 'revoked link opens nothing');
end $$;

-- ---------- monthly TM.30 + tenant bill link + slip ----------
reset role; set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare lid uuid; r jsonb; begin
  lid := public.create_lease('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'room_id','31000000-0000-0000-0000-000000000202','start_date','2026-12-01','monthly_rent','3100',
    'tenant', jsonb_build_object('full_name','Test Tenant Two','nationality','MMR')));
  perform test.put('lease2', lid::text);
  perform test.ok((select count(*) from jsonb_array_elements(public.tm30_people('20000000-0000-0000-0000-00000000000a','2026-12-01')) x
                   where x->>'stay_id' = lid::text and x->>'kind' = 'monthly') = 1, 'foreign monthly tenant appears on the TM.30 list');
  perform test.ok(test.err(format('select public.confirm_tm30_lease(%L, (select guest_id from public.lease_occupants where lease_id = %L), %L, now(), null)', lid, lid, ''))
    like '%reference%', 'TM.30 cannot be marked done without the official reference number');
  perform public.save_tm30_info(lid, (select guest_id from public.lease_occupants where lease_id = lid),
    '{"nationality":"MMR","passport_no":"MB998877","entry_date":"2026-11-20","visa_type":"Non-LA"}');
  perform test.ok((select passport_last4 from public.guest_documents d join public.lease_occupants o on o.guest_id = d.guest_id where o.lease_id = lid) = '8877',
    'owner can add passport details for a monthly tenant (stored encrypted, last 4 shown)');
  perform test.ok(test.err(format('select public.save_tm30_info(%L, %L, %L)', lid,
    (select guest_id from public.reservation_guests where reservation_id = test.get('res1')::uuid and is_primary), '{}')) like '%not in this booking%',
    'cannot edit a person who is not on this lease');
  perform public.generate_bills('20000000-0000-0000-0000-00000000000a', '2026-12-01');
  perform public.issue_invoice((select id from public.invoices where lease_id = lid and period_month = '2026-12-01'));
  r := public.create_bill_link(lid, 60);
  perform test.put('bill_token', r->>'token');
end $$;
reset role; set role anon;
do $$ declare r jsonb; tok text := test.get('bill_token'); begin
  r := public.bill_open(tok);
  perform test.ok((r->>'ok')::boolean and jsonb_array_length(r->'bills') = 1 and r->>'room' = '202', 'tenant sees only the bills of their own room');
  perform test.ok(r::text not like '%Test Tenant%' and r::text not like '%201%', 'bill page shows no names and no other room');
  perform test.put('bill_inv', r->'bills'->0->>'id');
  r := public.bill_submit_slip(tok, jsonb_build_object('invoice_id', test.get('bill_inv'), 'amount','3000','transfer_date','2026-12-18',
         'file_b64','c2xpcC1vbmU=','file_mime','image/jpeg'));
  perform test.ok((r->>'ok')::boolean and r->'flags' ? 'amount_mismatch', 'slip is received and flagged when the amount differs from the bill');
  perform test.ok(test.err(format('select public.bill_submit_slip(%L, %L)', tok, jsonb_build_object('amount','3000','transfer_date','2026-12-18',
         'file_b64','c2xpcC1vbmU=','file_mime','image/jpeg'))) like '%already sent%', 'the same slip image cannot be sent twice');
  perform test.ok((public.bill_open('nope')->>'ok')::boolean = false, 'wrong bill link opens nothing');
end $$;
reset role; set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare s uuid; f jsonb; begin
  select id into s from public.payment_slips where lease_id = test.get('lease2')::uuid;
  f := public.file_get((select file_id from public.payment_slips where id = s));
  perform test.ok(f->>'data' = 'c2xpcC1vbmU=', 'owner can open the slip image (decrypted)');
  perform public.slip_review(s, true, null);
  perform test.ok((select paid from public.invoices where id = test.get('bill_inv')::uuid) = 3000
    and (select status from public.invoices where id = test.get('bill_inv')::uuid) = 'partial', 'approved slip becomes a payment on the bill');
  perform test.ok(test.err(format('select public.slip_review(%L, true, null)', s)) like '%already%', 'a slip can be approved once');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  perform test.ok(test.err(format('select public.file_get(%L)', (select test.get('bill_inv')))) is not null, 'owner of B cannot open files of A');
  perform test.ok((select count(*) from public.payment_slips) = 0 and (select count(*) from public.bill_links) = 0, 'owner of B sees no slips or links of A');
end $$;

-- ---------- import preview + reconciliation ----------
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare j uuid; s jsonb; o jsonb; begin
  j := public.import_stage('20000000-0000-0000-0000-00000000000a', 'rooms', 'rooms.csv',
    '[{"code":"301","rental_mode":"monthly","monthly_rent":"3300","floor":"3"},{"code":"302","rental_mode":"monthly","monthly_rent":"3400"},
      {"code":"302","rental_mode":"monthly","monthly_rent":"3400"},{"code":"106","rental_mode":"storage"},{"code":"101","rental_mode":"daily"}]',
    '{"rows":5,"total":10100}');
  s := (select summary from public.import_jobs where id = j);
  perform test.ok((s->>'create')::int = 3 and (s->>'update')::int = 1 and (s->>'error')::int = 1, 'preview: 3 new, 1 update, 1 duplicate in file', s::text);
  perform test.ok((s->>'rows_match')::boolean and (s->>'total_match')::boolean, 'reconciliation compares rows and money with the expected numbers');
  perform test.ok((select count(*) from public.rooms where code = '301') = 0, 'preview writes nothing to real tables');
  perform public.import_commit(j);
  perform test.ok((select count(*) from public.rooms where property_id = '20000000-0000-0000-0000-00000000000a' and code in ('301','302','106')) = 3,
    'commit creates the rooms');
  perform test.ok(test.err(format('select public.import_commit(%L)', j)) like '%already finished%', 'an import can be committed once');

  j := public.import_stage('20000000-0000-0000-0000-00000000000a', 'tenants', 'tenants.csv',
    '[{"room":"301","full_name":"Test Import Tenant","start_date":"2026-06-01","monthly_rent":"3300","deposit_amount":"3300","deposit_received":"3300"},
      {"room":"999","full_name":"Nobody","start_date":"2026-06-01","monthly_rent":"1"}]', '{"rows":2}');
  perform test.ok((select count(*) from public.import_rows where job_id = j and action = 'error' and message like '%999%') = 1, 'unknown room is reported as an error');
  perform public.import_commit(j);

  j := public.import_stage('20000000-0000-0000-0000-00000000000a', 'bills', 'bills-aug.csv',
    '[{"room":"301","period_month":"2026-08-01","total":"3500","legacy_status":"draft","lines":[{"kind":"rent","amount":"3300"},{"kind":"electric","amount":"200"}]}]',
    '{"rows":1,"total":3500}');
  perform public.import_commit(j);
  o := public.building_overview('20000000-0000-0000-0000-00000000000a', '2026-08-01');
  perform test.ok((o->'unconfirmed_import'->>'total')::numeric = 3500, 'imported old bill is shown as unconfirmed');
  perform test.ok((select count(*) from public.invoices where source = 'import' and status = 'draft') = 1
    and (o->'receivable'->>'monthly')::numeric = (select coalesce(sum(total - paid),0) from public.invoices where source = 'hostflow' and status in ('issued','partial') and kind <> 'daily'),
    'imported old bill is NOT counted as money owed until the owner issues it');

  j := public.import_stage('20000000-0000-0000-0000-00000000000a', 'bookings', 'airbnb.csv',
    '[{"room":"101","channel":"airbnb","external_uid":"HMTEST1","check_in_date":"2026-09-01","check_out_date":"2026-09-03","gross_amount":"1500"},
      {"room":"101","channel":"airbnb","external_uid":"HMTEST2","check_in_date":"2026-09-02","check_out_date":"2026-09-04","gross_amount":"1500"}]', '{}');
  perform public.import_commit(j);
  perform test.ok(test.err(format('select public.import_commit(%L)', j)) is not null, 'bookings import finished');
  perform test.ok((select count(*) from public.import_rows where job_id = j and action = 'error' and message like '%แถวอื่น%') = 1
    and (select count(*) from public.reservations where external_uid like 'HMTEST%') = 1,
    'overlapping booking in the same file is not imported twice', (select string_agg(message, '; ') from public.import_rows where job_id = j));
end $$;

-- ---------- move out ----------
do $$ declare lid uuid := test.get('lease1')::uuid; begin
  perform public.give_notice(lid, '2026-12-16');
  perform public.move_out(lid, '{"move_out_date":"2026-12-16","readings":{"electric":"190"},"inspection_note":"test ok"}');
  perform test.ok((select status from public.leases where id = lid) = 'ended', 'move-out ends the lease');
  perform test.ok(test.err($q$select public.save_reservation('20000000-0000-0000-0000-00000000000a', '{"room_id":"31000000-0000-0000-0000-000000000201","check_in_date":"2026-12-20","check_out_date":"2026-12-22","adults":1,"channel":"direct"}')$q$) is null,
    'room is free for daily booking after move-out');
end $$;

reset role;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

-- Tests for the Phase 2 PROPOSAL (supabase/proposals/). Run with scripts/test-proposal.sh
-- All names, numbers and IDs are TEST fixtures, not real data.
\set ON_ERROR_STOP 1
\o /dev/null
create schema ptest;
create table ptest.r (n serial, name text, ok boolean);
create function ptest.ok(c boolean, name text) returns void language sql as
$$ insert into ptest.r(name, ok) values (name, coalesce(c,false)) $$;
-- expect an error: returns true if the statement fails
create function ptest.fails(sql text) returns boolean language plpgsql as
$$ begin execute sql; return false; exception when others then return true; end $$;
grant usage on schema ptest to anon, authenticated;
grant all on all tables in schema ptest to anon, authenticated;
grant all on all sequences in schema ptest to anon, authenticated;
grant execute on all functions in schema ptest to anon, authenticated;

insert into auth.users(id,email) values ('00000000-0000-0000-0000-0000000000a1','owner-a@test.invalid'),
  ('00000000-0000-0000-0000-0000000000b1','owner-b@test.invalid');
insert into public.organizations(id,name) values ('10000000-0000-0000-0000-00000000000a','Org A'),('10000000-0000-0000-0000-00000000000b','Org B');
insert into public.properties(id,organization_id,name,receipt_prefix) values
 ('20000000-0000-0000-0000-00000000000a','10000000-0000-0000-0000-00000000000a','Test Property A','TA'),
 ('20000000-0000-0000-0000-00000000000b','10000000-0000-0000-0000-00000000000b','Test Property B','TB');
insert into public.memberships(property_id,user_id,role,permissions) values
 ('20000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','owner','{}'),
 ('20000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-0000000000b1','owner','{}');
insert into public.rooms(id,property_id,code,max_guests,rental_mode) values
 ('30000000-0000-0000-0000-000000000101','20000000-0000-0000-0000-00000000000a','101',2,'flex'),
 ('30000000-0000-0000-0000-000000000201','20000000-0000-0000-0000-00000000000a','201',2,'monthly');
insert into public.guests(id,property_id,full_name,nationality) values
 ('60000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','Test Tenant One','THA');

-- 1-2. daily booking and lease cannot overlap on the same room
insert into public.reservations(id,property_id,channel,check_in_date,check_out_date,adults)
 values ('70000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','direct','2027-02-10','2027-02-12',1);
insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
 values ('20000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000101','2027-02-10','2027-02-12',1);
select ptest.ok(ptest.fails($$insert into public.leases(property_id,room_id,lease_no,status,start_date,end_date,monthly_rent)
  values ('20000000-0000-0000-0000-00000000000a','30000000-0000-0000-0000-000000000101','T-1','active','2027-02-01','2027-08-01',3300)$$),
  'lease overlapping a daily booking is rejected');
insert into public.leases(id,property_id,room_id,lease_no,status,start_date,end_date,monthly_rent,deposit_amount)
  values ('80000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','30000000-0000-0000-0000-000000000101','T-2','active','2027-03-01','2027-09-01',3300,6600);
insert into public.reservations(id,property_id,channel,check_in_date,check_out_date,adults)
 values ('70000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-00000000000a','airbnb','2027-04-01','2027-04-03',1);
select ptest.ok(ptest.fails($$insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
 values ('20000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000101','2027-04-01','2027-04-03',1)$$),
  'daily booking inside an active lease is rejected');
select ptest.ok(not ptest.fails($$insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
 values ('20000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000101','2027-02-28','2027-03-01',1)$$),
  'booking that checks out the day the lease starts is allowed');

-- 3. meter readings: append-only, correction needs a reason
insert into public.meters(id,property_id,room_id,kind) values ('90000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','30000000-0000-0000-0000-000000000201','electric');
insert into public.meter_readings(id,property_id,meter_id,period_month,reading) values
 ('91000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','90000000-0000-0000-0000-000000000001','2027-03-01',1200);
select ptest.ok(ptest.fails($$update public.meter_readings set reading = 1 where id = '91000000-0000-0000-0000-000000000001'$$), 'meter reading cannot be edited in place');
select ptest.ok(ptest.fails($$insert into public.meter_readings(property_id,meter_id,period_month,reading,supersedes_id)
  values ('20000000-0000-0000-0000-00000000000a','90000000-0000-0000-0000-000000000001','2027-03-01',1210,'91000000-0000-0000-0000-000000000001')$$), 'correction without a reason is rejected');
insert into public.meter_readings(property_id,meter_id,period_month,reading,supersedes_id,reason)
  values ('20000000-0000-0000-0000-00000000000a','90000000-0000-0000-0000-000000000001','2027-03-01',1210,'91000000-0000-0000-0000-000000000001','typo');
select ptest.ok((select count(*) = 1 and max(reading) = 1210 from public.meter_readings_current), 'current view shows only the corrected reading');

-- 4-5. invoices: partial payments, no overpay, frozen once issued, no double bill
insert into public.invoices(id,property_id,lease_id,period_month,due_date,total)
  values ('a0000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','80000000-0000-0000-0000-000000000001','2027-03-01','2027-03-05',3450);
insert into public.invoice_lines(property_id,invoice_id,kind,description,unit_price,amount) values
 ('20000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-000000000001','rent','Rent',3300,3300),
 ('20000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-000000000001','water','Water',100,100),
 ('20000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-000000000001','common','Common',50,50);
update public.invoices set status='issued', invoice_no='INV-0001', issued_at=now() where id='a0000000-0000-0000-0000-000000000001';
select ptest.ok(ptest.fails($$insert into public.invoice_lines(property_id,invoice_id,kind,description,unit_price,amount) values
 ('20000000-0000-0000-0000-00000000000a','a0000000-0000-0000-0000-000000000001','other','Sneaky',10,10)$$), 'issued invoice lines are frozen');
select ptest.ok(ptest.fails($$insert into public.invoices(property_id,lease_id,period_month,due_date,total)
  values ('20000000-0000-0000-0000-00000000000a','80000000-0000-0000-0000-000000000001','2027-03-01','2027-03-05',1)$$), 'second bill for same lease and month is rejected');
insert into public.payments(id,property_id,lease_id,kind,method,amount,received_on,idempotency_key) values
 ('b0000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','80000000-0000-0000-0000-000000000001','payment','transfer',2000,'2027-03-03',gen_random_uuid()),
 ('b0000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-00000000000a','80000000-0000-0000-0000-000000000001','payment','cash',2000,'2027-03-06',gen_random_uuid());
insert into public.payment_allocations(property_id,payment_id,invoice_id,amount) values
 ('20000000-0000-0000-0000-00000000000a','b0000000-0000-0000-0000-000000000001','a0000000-0000-0000-0000-000000000001',2000);
select ptest.ok((select status='partial' and paid=2000 from public.invoices where id='a0000000-0000-0000-0000-000000000001'), 'partial payment sets status partial');
select ptest.ok(ptest.fails($$insert into public.payment_allocations(property_id,payment_id,invoice_id,amount) values
 ('20000000-0000-0000-0000-00000000000a','b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001',2000)$$), 'paying more than the balance is rejected');
insert into public.payment_allocations(property_id,payment_id,invoice_id,amount) values
 ('20000000-0000-0000-0000-00000000000a','b0000000-0000-0000-0000-000000000002','a0000000-0000-0000-0000-000000000001',1450);
select ptest.ok((select status='paid' from public.invoices where id='a0000000-0000-0000-0000-000000000001'), 'balance paid sets status paid');

-- 6. deposit ledger cannot go negative and is not rent income
insert into public.deposit_ledger(property_id,lease_id,entry,amount) values ('20000000-0000-0000-0000-00000000000a','80000000-0000-0000-0000-000000000001','received',6600);
select ptest.ok(ptest.fails($$insert into public.deposit_ledger(property_id,lease_id,entry,amount) values ('20000000-0000-0000-0000-00000000000a','80000000-0000-0000-0000-000000000001','refund',7000)$$), 'refunding more than the deposit is rejected');
select ptest.ok((select count(*) = 0 from public.transactions where type='income'), 'deposit did not create rent income');

-- 7. check-in links
select ptest.ok(ptest.fails($$insert into public.checkin_links(property_id,token_hash,expires_at) values ('20000000-0000-0000-0000-00000000000a',extensions.digest('x','sha256'),now()+interval '1 day')$$), 'link must belong to exactly one stay');
select ptest.ok(ptest.fails($$insert into public.checkin_links(property_id,reservation_id,token_hash,expires_at) values ('20000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000001',extensions.digest('y','sha256'),now()+interval '90 days')$$), 'link longer than 60 days is rejected');
insert into public.checkin_links(id,property_id,reservation_id,token_hash,expires_at,expected_guests)
  values ('c0000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000001',extensions.digest('TEST-TOKEN-NOT-REAL-0001','sha256'),now()+interval '3 days',2);

set role anon;
select ptest.ok((public.checkin_open('wrong-token')->>'ok')::boolean = false, 'wrong token reveals nothing');
select ptest.ok((public.checkin_open('TEST-TOKEN-NOT-REAL-0001')->>'ok')::boolean, 'valid token opens');
select ptest.ok((public.checkin_open('TEST-TOKEN-NOT-REAL-0001') ? 'guests') = false, 'open response has no guest data');
select ptest.ok(ptest.fails($$select * from public.checkin_links$$), 'anon cannot read link table');
select ptest.ok(ptest.fails($$select * from public.leases$$), 'anon cannot read leases');
select ptest.ok(ptest.fails($$select public.checkin_submit('TEST-TOKEN-NOT-REAL-0001', '{"house_rules_ok":false,"privacy_ok":true,"guests":[{"first_name":"A","last_name":"B","nationality":"JPN","gender":"F","birth_date":"1990-01-01","id_no":"TZ0000001"}]}')$$), 'submit without accepting house rules is rejected');
select ptest.ok((public.checkin_submit('TEST-TOKEN-NOT-REAL-0001', '{"house_rules_ok":true,"privacy_ok":true,"lang":"en","arrival_date":"2027-02-10","arrival_time":"15:30","guests":[{"first_name":"Test","last_name":"Guest","nationality":"jpn","gender":"F","birth_date":"1990-01-01","id_no":"TZ0000001"},{"first_name":"Test","last_name":"Two","nationality":"THA","gender":"M","birth_date":"1991-01-01","id_no":"0000000000017"}]}')->>'ok')::boolean, 'valid submission accepted');
reset role;

select ptest.ok((select count(*) = 2 from public.checkin_submission_guests), 'both guests stored');
select ptest.ok((select id_kind='passport' and nationality='JPN' and id_last4='0001' from public.checkin_submission_guests where first_name='Test' and last_name='Guest'), 'foreign guest stored as passport, last4 only in clear');
select ptest.ok((select position('TZ0000001' in encode(id_no_enc,'escape')) = 0 from public.checkin_submission_guests where last_name='Guest'), 'ID number is encrypted at rest');
select ptest.ok((select id_kind='thai_id' from public.checkin_submission_guests where last_name='Two'), 'Thai guest stored as Thai ID');
select ptest.ok((select count(*) = 1 from public.notifications where type='checkin_submitted' and not (payload ? 'first_name')), 'owner notified without personal data');
update public.checkin_links set revoked_at = now() where id = 'c0000000-0000-0000-0000-000000000001';
set role anon;
select ptest.ok((public.checkin_open('TEST-TOKEN-NOT-REAL-0001')->>'ok')::boolean = false, 'revoked link stops working');
reset role;

-- 8. TM.30 deadline is arrival + 24h; monthly stays supported
insert into public.tm30_reports(property_id,lease_id,guest_id,arrived_at,state)
  values ('20000000-0000-0000-0000-00000000000a','80000000-0000-0000-0000-000000000001','60000000-0000-0000-0000-000000000001','2027-03-01 15:00+07','ready');
select ptest.ok((select deadline_at = '2027-03-02 15:00+07'::timestamptz from public.tm30_reports where lease_id is not null), 'TM.30 deadline is 24h after actual arrival');
update public.tm30_reports set arrived_at = now() - interval '30 hours' where lease_id is not null;
select ptest.ok((select overdue from public.tm30_due where lease_id is not null), 'unreported past deadline shows overdue');
update public.tm30_reports set state = 'reported', reference_no = 'TEST-REF-1', reported_at = now(), confirmed_at = now() where lease_id is not null;
select ptest.ok((select not overdue from public.tm30_due where lease_id is not null), 'reported guest is no longer overdue');

-- 9. cross-property isolation
set role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000b1',false);
select ptest.ok((select count(*) = 0 from public.leases), 'other property owner sees no leases');
select ptest.ok((select count(*) = 0 from public.invoices), 'other property owner sees no invoices');
select ptest.ok((select count(*) = 0 from public.checkin_submission_guests), 'other property owner sees no check-in guests');
select ptest.ok(ptest.fails($$select id_no_enc from public.checkin_submission_guests$$), 'ID number column not selectable by app users');
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select ptest.ok((select count(*) = 1 from public.leases), 'own owner sees own lease');
reset role;

-- 10. Welcome Set applies to daily/flex rooms, not monthly
select ptest.ok(private.welcome_set_applies('30000000-0000-0000-0000-000000000101') and not private.welcome_set_applies('30000000-0000-0000-0000-000000000201'), 'Welcome Set off for monthly rooms');

\o
select n, case when ok then ' PASS ' else ' FAIL ' end as result, name from ptest.r order by n;
do $$ begin if exists (select 1 from ptest.r where not ok) then raise exception 'PROPOSAL TESTS FAILED'; end if; end $$;

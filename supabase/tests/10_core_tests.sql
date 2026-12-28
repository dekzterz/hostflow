-- Core safety tests: double booking, double stock deduction, cross-property access,
-- role limits, receipts, TM.30, money precision. Run with scripts/test-db.sh
-- All names below are TEST fixtures, not real data.

create schema test;
grant usage on schema test to authenticated;
create table test.results (n serial, name text, ok boolean, detail text);
grant insert, select on test.results to authenticated;
grant usage on sequence test.results_n_seq to authenticated;
create function test.ok(c boolean, name text, detail text default null) returns void language sql as
$$ insert into test.results(name, ok, detail) values (name, coalesce(c,false), detail) $$;
grant execute on function test.ok(boolean, text, text) to authenticated;
create function test.as_user(u uuid) returns void language sql as
$$ select set_config('request.jwt.claim.sub', u::text, false) $$;
grant execute on function test.as_user(uuid) to authenticated;

-- ---------- fixtures (as superuser) ----------
insert into auth.users(id, email) values
 ('00000000-0000-0000-0000-0000000000a1','owner-a@test.invalid'),
 ('00000000-0000-0000-0000-0000000000a2','admin-a@test.invalid'),
 ('00000000-0000-0000-0000-0000000000a3','hk-a@test.invalid'),
 ('00000000-0000-0000-0000-0000000000b1','owner-b@test.invalid');
insert into public.organizations(id,name) values
 ('10000000-0000-0000-0000-00000000000a','Test Org A'),('10000000-0000-0000-0000-00000000000b','Test Org B');
insert into public.properties(id,organization_id,name,receipt_prefix) values
 ('20000000-0000-0000-0000-00000000000a','10000000-0000-0000-0000-00000000000a','Test Property A','TA'),
 ('20000000-0000-0000-0000-00000000000b','10000000-0000-0000-0000-00000000000b','Test Property B','TB');
insert into public.memberships(property_id,user_id,role,permissions) values
 ('20000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a1','owner','{}'),
 ('20000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a2','admin','{"bookings":true,"guests":true}'),
 ('20000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-0000000000a3','housekeeping','{}'),
 ('20000000-0000-0000-0000-00000000000b','00000000-0000-0000-0000-0000000000b1','owner','{}');
insert into public.rooms(id,property_id,code,max_guests) values
 ('30000000-0000-0000-0000-000000000101','20000000-0000-0000-0000-00000000000a','101',2),
 ('30000000-0000-0000-0000-000000000103','20000000-0000-0000-0000-00000000000a','103',2),
 ('30000000-0000-0000-0000-000000000201','20000000-0000-0000-0000-00000000000b','201',2);
insert into public.lockers(id,property_id,code) values
 ('40000000-0000-0000-0000-00000000000a','20000000-0000-0000-0000-00000000000a','A'),
 ('40000000-0000-0000-0000-00000000000b','20000000-0000-0000-0000-00000000000a','B');
insert into public.inventory_items(id,property_id,name_th,unit_th) values
 ('50000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','น้ำดื่ม 600 ml','ขวด'),
 ('50000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-00000000000a','กาแฟ 3-in-1','ซอง'),
 ('50000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-00000000000a','ขนมทาโร่','ซอง'),
 ('50000000-0000-0000-0000-000000000004','20000000-0000-0000-0000-00000000000a','แครกเกอร์ Imperial','ชิ้น'),
 ('50000000-0000-0000-0000-000000000005','20000000-0000-0000-0000-00000000000a','กระดาษทิชชู่','ม้วน');
insert into public.welcome_rules(property_id,item_id,qty,basis) values
 ('20000000-0000-0000-0000-00000000000a','50000000-0000-0000-0000-000000000001',2,'per_guest_per_night'),
 ('20000000-0000-0000-0000-00000000000a','50000000-0000-0000-0000-000000000002',2,'per_guest_per_night'),
 ('20000000-0000-0000-0000-00000000000a','50000000-0000-0000-0000-000000000003',1,'per_guest_per_stay'),
 ('20000000-0000-0000-0000-00000000000a','50000000-0000-0000-0000-000000000004',2,'per_room_per_stay'),
 ('20000000-0000-0000-0000-00000000000a','50000000-0000-0000-0000-000000000005',2,'per_room_per_stay');

-- From here on, act as API users (RLS applies).
set role authenticated;

-- ---------- opening stock ----------
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare c uuid; begin
  insert into public.stock_counts(property_id,is_opening,counted_on) values ('20000000-0000-0000-0000-00000000000a',true,'2027-01-01') returning id into c;
  insert into public.stock_count_lines(property_id,count_id,item_id,counted_qty) values
   ('20000000-0000-0000-0000-00000000000a',c,'50000000-0000-0000-0000-000000000001',137),
   ('20000000-0000-0000-0000-00000000000a',c,'50000000-0000-0000-0000-000000000002',124),
   ('20000000-0000-0000-0000-00000000000a',c,'50000000-0000-0000-0000-000000000003',84),
   ('20000000-0000-0000-0000-00000000000a',c,'50000000-0000-0000-0000-000000000004',216),
   ('20000000-0000-0000-0000-00000000000a',c,'50000000-0000-0000-0000-000000000005',70);
  perform public.confirm_stock_count(c);
  perform test.ok((select on_hand from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001') = 137, 'opening stock: water = 137');
  begin
    insert into public.stock_counts(id,property_id,is_opening,counted_on) values ('60000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-00000000000a',true,'2027-01-02');
    perform public.confirm_stock_count('60000000-0000-0000-0000-000000000002');
    perform test.ok(false, 'opening stock can only be confirmed once');
  exception when others then perform test.ok(true, 'opening stock can only be confirmed once', sqlerrm); end;
end $$;

-- ---------- bookings & double booking ----------
do $$ declare r1 uuid; r2 uuid; rr1 uuid; g1 uuid; g2 uuid; begin
  insert into public.reservations(id,property_id,channel,check_in_date,check_out_date,adults,gross_amount,channel_fee)
   values ('70000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','airbnb','2027-01-10','2027-01-13',2,3600.10,108.03) returning id into r1;
  insert into public.reservation_rooms(id,property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
   values ('71000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a',r1,'30000000-0000-0000-0000-000000000101','2027-01-10','2027-01-13',2);
  insert into public.guests(id,property_id,full_name,nationality) values ('80000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','Test Guest One','JPN') returning id into g1;
  insert into public.guests(id,property_id,full_name,nationality) values ('80000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-00000000000a','Test Guest Two',null) returning id into g2;
  insert into public.reservation_guests(property_id,reservation_id,guest_id,is_primary) values
   ('20000000-0000-0000-0000-00000000000a',r1,g1,true),('20000000-0000-0000-0000-00000000000a',r1,g2,false);
  perform test.ok((select count(*) from public.reservation_guests where reservation_id=r1)=2, 'one booking holds a primary guest and a co-guest');
  begin
    insert into public.reservation_guests(property_id,reservation_id,guest_id,is_primary) values ('20000000-0000-0000-0000-00000000000a',r1,
      (select id from public.guests where full_name='Test Guest Two'), true);
    perform test.ok(false,'only one primary guest per booking');
  exception when others then perform test.ok(true,'only one primary guest per booking'); end;

  insert into public.reservations(id,property_id,channel,check_in_date,check_out_date,adults)
   values ('70000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-00000000000a','direct','2027-01-12','2027-01-14',1) returning id into r2;
  begin
    insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
     values ('20000000-0000-0000-0000-00000000000a',r2,'30000000-0000-0000-0000-000000000101','2027-01-12','2027-01-14',1);
    perform test.ok(false,'double booking is rejected');
  exception when exclusion_violation then perform test.ok(true,'double booking is rejected'); end;

  insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
   values ('20000000-0000-0000-0000-00000000000a',r2,'30000000-0000-0000-0000-000000000101','2027-01-13','2027-01-14',1);
  perform test.ok(true,'back-to-back stay (check-out day = next check-in day) is allowed');

  begin
    insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
     values ('20000000-0000-0000-0000-00000000000a',r2,'30000000-0000-0000-0000-000000000103','2027-02-01','2027-02-02',3);
    perform test.ok(false,'room capacity (2) is enforced');
  exception when others then perform test.ok(true,'room capacity (2) is enforced'); end;
end $$;

-- cancel frees the room
do $$ begin
  update public.reservations set status='cancelled', cancel_reason='test' where id='70000000-0000-0000-0000-000000000002';
  insert into public.reservations(id,property_id,channel,check_in_date,check_out_date,adults)
   values ('70000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-00000000000a','direct','2027-01-13','2027-01-15',1);
  insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
   values ('20000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000101','2027-01-13','2027-01-15',1);
  perform test.ok(true,'cancelled booking releases its dates');
exception when others then perform test.ok(false,'cancelled booking releases its dates', sqlerrm); end $$;

-- ---------- welcome set: deduct once ----------
do $$ declare p uuid; begin
  perform test.ok((select reserved from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001') = 16,
    'reserved water = 12 (2 guests x 3 nights x 2) + 4 (1 guest x 2 nights x 2)',
    (select reserved::text from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001'));
  p := public.prepare_welcome_set('71000000-0000-0000-0000-000000000001');
  perform test.ok((select on_hand from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001') = 125, 'prepare deducts water 137 -> 125');
  begin
    perform public.prepare_welcome_set('71000000-0000-0000-0000-000000000001');
    perform test.ok(false,'second prepare is rejected');
  exception when others then perform test.ok(true,'second prepare is rejected', sqlerrm); end;
  perform test.ok((select on_hand from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001') = 125, 'stock still 125 after the rejected second prepare');
  begin
    update public.stock_movements set qty = 1 where preparation_id = p;
    perform test.ok(false,'stock ledger cannot be edited');
  exception when others then perform test.ok(true,'stock ledger cannot be edited'); end;
  perform public.reverse_welcome_set(p);
  perform test.ok((select on_hand from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001') = 137, 'owner undo returns stock (history kept)');
  perform test.ok((select count(*) from public.stock_movements where preparation_id = p) = 10, 'undo adds reverse rows, deletes nothing');
  perform public.prepare_welcome_set('71000000-0000-0000-0000-000000000001');
  perform test.ok((select on_hand from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001') = 125, 'prepare again after undo deducts once');
end $$;

-- ---------- purchases: multi-line, cost, idempotent ----------
do $$ declare p1 uuid; p2 uuid; begin
  p1 := public.record_purchase('20000000-0000-0000-0000-00000000000a','90000000-0000-0000-0000-000000000001','Makro','2027-01-05','M-1',
        250.00, null, '[{"item_id":"50000000-0000-0000-0000-000000000001","qty":24,"line_total":120},{"item_id":"50000000-0000-0000-0000-000000000002","qty":50,"line_total":130}]');
  p2 := public.record_purchase('20000000-0000-0000-0000-00000000000a','90000000-0000-0000-0000-000000000001','Makro','2027-01-05','M-1',
        250.00, null, '[{"item_id":"50000000-0000-0000-0000-000000000001","qty":24,"line_total":120},{"item_id":"50000000-0000-0000-0000-000000000002","qty":50,"line_total":130}]');
  perform test.ok(p1 = p2, 'same purchase submitted twice is recorded once');
  perform test.ok((select count(*) from public.transactions where purchase_id = p1) = 1, 'purchase creates exactly one expense');
  perform test.ok((select on_hand from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000001') = 149, 'purchase receives 24 water');
  perform test.ok((select unit_cost from public.purchase_lines where purchase_id=p1 and item_id='50000000-0000-0000-0000-000000000001') = 5.0000, 'unit cost 120/24 = 5.00');
  begin
    perform public.record_purchase('20000000-0000-0000-0000-00000000000a',gen_random_uuid(),'Shopee','2027-01-05',null,100,null,
      '[{"item_id":"50000000-0000-0000-0000-000000000003","qty":10,"line_total":90}]');
    perform test.ok(false,'lines must add up to the receipt total');
  exception when others then perform test.ok(true,'lines must add up to the receipt total'); end;
end $$;

-- ---------- money precision, partial payments, receipts ----------
do $$ declare pay1 uuid; pay2 uuid; rc1 uuid; rc2 uuid; snap jsonb; begin
  pay1 := public.record_payment('70000000-0000-0000-0000-000000000001', jsonb_build_object('kind','deposit','method','transfer','amount',1000.10,
            'received_on','2026-01-02','idempotency_key','a1000000-0000-0000-0000-000000000001'));
  pay2 := public.record_payment('70000000-0000-0000-0000-000000000001', jsonb_build_object('kind','payment','method','promptpay','amount',0.20,
            'received_on','2026-01-10','idempotency_key','a1000000-0000-0000-0000-000000000002'));
  perform public.record_payment('70000000-0000-0000-0000-000000000001', jsonb_build_object('kind','refund','method','transfer','amount',0.10,
            'received_on','2026-01-11','idempotency_key','a1000000-0000-0000-0000-000000000003'));
  perform test.ok((select received from public.reservation_balances where reservation_id='70000000-0000-0000-0000-000000000001') = 1000.20,
    'deposit 1000.10 + payment 0.20 - refund 0.10 = 1000.20 exactly');
  perform test.ok((select outstanding from public.reservation_balances where reservation_id='70000000-0000-0000-0000-000000000001') = 2491.87,
    'outstanding = (3600.10 - 108.03) - 1000.20 = 2491.87');
  perform test.ok(public.record_expense('20000000-0000-0000-0000-00000000000a', jsonb_build_object('category','utilities','amount',1450.50,
      'occurred_on','2026-01-05','idempotency_key','90000000-0000-0000-0000-0000000000ee'))
    = public.record_expense('20000000-0000-0000-0000-00000000000a', jsonb_build_object('category','utilities','amount',1450.50,
      'occurred_on','2026-01-05','idempotency_key','90000000-0000-0000-0000-0000000000ee')), 'same expense form submitted twice is recorded once');
  perform test.ok((select count(*) from public.transactions where idempotency_key='90000000-0000-0000-0000-0000000000ee') = 1, 'only one expense row exists');

  rc1 := public.issue_receipt(pay1,'th');
  rc2 := public.issue_receipt(pay2,'en');
  perform test.ok(public.issue_receipt(pay1,'th') = rc1, 'issuing the same receipt twice returns the first one');
  perform test.ok((select number from public.receipts where id=rc1) <> (select number from public.receipts where id=rc2), 'receipt numbers are unique',
    (select string_agg(number, ', ') from public.receipts));
  snap := (select snapshot from public.receipts where id = rc1);
  update public.reservations set gross_amount = 9999 where id='70000000-0000-0000-0000-000000000001';
  update public.properties set address = 'changed later' where id='20000000-0000-0000-0000-00000000000a';
  perform test.ok((select snapshot from public.receipts where id = rc1) = snap, 'receipt content does not change when the booking changes');
  begin
    update public.receipts set snapshot = '{}' where id = rc1;
    perform test.ok(false,'receipt snapshot cannot be edited');
  exception when others then perform test.ok(true,'receipt snapshot cannot be edited'); end;
end $$;

-- ---------- TM.30 ----------
do $$ begin
  perform test.ok((select count(*) from public.tm30_status where reservation_id='70000000-0000-0000-0000-000000000001') = 2,
    'TM.30 is tracked per person (foreign guest + guest with unknown nationality)');
  perform test.ok((select status from public.tm30_status where guest_id='80000000-0000-0000-0000-000000000002') = 'need_nationality',
    'unknown nationality -> need_nationality (rule of 2026-12-21)');
  perform public.set_passport('80000000-0000-0000-0000-000000000001','TP1234567','JPN','Visa exempt','2027-01-09','Suvarnabhumi','TDAC-TEST',null);
  perform test.ok((select passport_last4 from public.guest_documents where guest_id='80000000-0000-0000-0000-000000000001') = '4567', 'passport stored encrypted, last 4 visible');
  perform test.ok(public.reveal_passport('80000000-0000-0000-0000-000000000001') = 'TP1234567', 'owner can decrypt passport (audited)');
  perform test.ok((select status from public.tm30_status where guest_id='80000000-0000-0000-0000-000000000001') = 'waiting_info', 'passport and entry date alone are not enough (name, gender, birth date missing)');
  update public.guests set first_name = 'Test', last_name = 'Guest', gender = 'F', birth_date = '1990-01-01' where id = '80000000-0000-0000-0000-000000000001';
  perform test.ok((select status from public.tm30_status where guest_id='80000000-0000-0000-0000-000000000001') = 'ready', 'complete data -> ready');
  update public.reservations set status='checked_in', actual_check_in_at = now() - interval '25 hours' where id='70000000-0000-0000-0000-000000000001';
  perform test.ok((select status from public.tm30_status where guest_id='80000000-0000-0000-0000-000000000001') = 'overdue', 'deadline = actual check-in + 24h -> overdue');
  begin
    perform public.confirm_tm30('70000000-0000-0000-0000-000000000001','80000000-0000-0000-0000-000000000001','', now(), null);
    perform test.ok(false,'cannot mark reported without a reference number');
  exception when others then perform test.ok(true,'cannot mark reported without a reference number'); end;
  perform public.confirm_tm30('70000000-0000-0000-0000-000000000001','80000000-0000-0000-0000-000000000001','REF-TEST-1', now(), '20000000-0000-0000-0000-00000000000a/test.png');
  perform test.ok((select status from public.tm30_status where guest_id='80000000-0000-0000-0000-000000000001') = 'reported', 'confirmed with reference -> reported');
end $$;

-- ---------- locker PIN ----------
do $$ declare a uuid; begin
  insert into public.locker_assignments(property_id,locker_id,reservation_id,valid_from,valid_to)
   values ('20000000-0000-0000-0000-00000000000a','40000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000001','2027-01-10','2027-01-13') returning id into a;
  perform public.set_locker_pin(a,'4821');
  perform test.ok(public.reveal_locker_pin(a) = '4821', 'owner reveals locker code');
  perform test.ok((select count(*) from public.audit_logs where action='reveal_pin') = 1, 'code reveal is written to the audit log');
  begin
    insert into public.locker_assignments(property_id,locker_id,reservation_id,valid_from,valid_to)
     values ('20000000-0000-0000-0000-00000000000a','40000000-0000-0000-0000-00000000000a','70000000-0000-0000-0000-000000000003','2027-01-12','2027-01-15');
    perform test.ok(false,'same locker cannot serve two bookings at once');
  exception when exclusion_violation then perform test.ok(true,'same locker cannot serve two bookings at once'); end;
end $$;
do $$ begin
  perform pin_enc from public.locker_assignments limit 1;
  perform test.ok(false,'encrypted locker code column is not readable through the API');
exception when insufficient_privilege then perform test.ok(true,'encrypted locker code column is not readable through the API'); end $$;

-- ---------- admin with limited permissions ----------
select test.as_user('00000000-0000-0000-0000-0000000000a2');
do $$ begin
  perform test.ok((select count(*) from public.reservations) >= 2, 'admin with bookings permission sees bookings');
  perform test.ok((select count(*) from public.payments) = 0, 'admin without finance permission sees no payments');
  perform test.ok((select count(*) from public.receipts) = 0, 'admin without finance permission sees no receipts');
  begin
    perform public.reveal_locker_pin((select id from public.locker_assignments limit 1));
    perform test.ok(false,'admin without locker_pin permission cannot reveal codes');
  exception when insufficient_privilege then perform test.ok(true,'admin without locker_pin permission cannot reveal codes'); end;
  begin
    perform public.reveal_passport('80000000-0000-0000-0000-000000000001');
    perform test.ok(false,'admin without tm30 permission cannot read passports');
  exception when insufficient_privilege then perform test.ok(true,'admin without tm30 permission cannot read passports'); end;
end $$;

-- ---------- housekeeping ----------
select test.as_user('00000000-0000-0000-0000-0000000000a3');
do $$ begin
  perform test.ok((select count(*) from public.guests) = 0, 'housekeeping cannot read guest names');
  perform test.ok((select count(*) from public.reservations) = 0, 'housekeeping cannot read bookings or amounts');
  perform test.ok((select count(*) from public.payments) = 0, 'housekeeping cannot read payments');
  perform test.ok((select count(*) from public.housekeeping_board('20000000-0000-0000-0000-00000000000a','2027-01-01','2027-01-31')) = 2,
    'housekeeping board shows rooms and dates');
  perform test.ok((select reserved from public.inventory_levels where item_id='50000000-0000-0000-0000-000000000002') is not null, 'housekeeping sees stock levels');
end $$;

-- ---------- cross-property isolation ----------
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  perform test.ok((select count(*) from public.reservations) = 0, 'owner of B sees none of A''s bookings');
  perform test.ok((select count(*) from public.guests) = 0, 'owner of B sees none of A''s guests');
  perform test.ok((select count(*) from public.inventory_levels) = 0, 'owner of B sees none of A''s stock');
  perform test.ok((select count(*) from public.housekeeping_board('20000000-0000-0000-0000-00000000000a','2027-01-01','2027-01-31')) = 0,
    'owner of B gets nothing from A''s housekeeping board');
  begin
    insert into public.reservations(property_id,channel,check_in_date,check_out_date,adults)
     values ('20000000-0000-0000-0000-00000000000a','direct','2027-03-01','2027-03-02',1);
    perform test.ok(false,'owner of B cannot create bookings in A');
  exception when insufficient_privilege then perform test.ok(true,'owner of B cannot create bookings in A'); end;
  begin
    perform public.prepare_welcome_set('71000000-0000-0000-0000-000000000001');
    perform test.ok(false,'owner of B cannot deduct A''s stock');
  exception when others then perform test.ok(true,'owner of B cannot deduct A''s stock'); end;
  begin
    insert into public.reservations(id,property_id,channel,check_in_date,check_out_date,adults)
     values ('70000000-0000-0000-0000-0000000000b1','20000000-0000-0000-0000-00000000000b','direct','2027-03-01','2027-03-02',1);
    insert into public.reservation_rooms(property_id,reservation_id,room_id,check_in_date,check_out_date,guests_count)
     values ('20000000-0000-0000-0000-00000000000b','70000000-0000-0000-0000-0000000000b1','30000000-0000-0000-0000-000000000101','2027-03-01','2027-03-02',1);
    perform test.ok(false,'a booking in B cannot point at a room of A');
  exception when foreign_key_violation then perform test.ok(true,'a booking in B cannot point at a room of A'); end;
end $$;

-- ---------- 1D: bookings via RPC (dates relative to today) ----------
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare rid uuid; r2 uuid; t date := (now() at time zone 'Asia/Bangkok')::date; v record; begin
  rid := public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'channel','direct','room_id','30000000-0000-0000-0000-000000000103',
    'check_in_date', t + 40, 'check_out_date', t + 42, 'adults', 2,
    'gross_amount', '1500.555', 'expected_arrival_time','15:30', 'early_check_in_time','11:00',
    'luggage_storage', true, 'bikes_requested', 2,
    'primary_guest', jsonb_build_object('full_name','Test Booker','nationality','fra')));
  select * into v from public.reservations where id = rid;
  perform test.ok(v.gross_amount = 1500.56 and v.channel_fee = 0 and v.luggage_storage and v.bikes_requested = 2 and v.early_check_in_time = '11:00',
    'save_reservation stores money (2 decimals), early check-in, luggage and bikes');
  perform test.ok((select g.nationality from public.guests g join public.reservation_guests rg on rg.guest_id = g.id where rg.reservation_id = rid and rg.is_primary) = 'FRA',
    'primary guest saved with nationality');
  perform public.add_co_guest(rid, 'Test Co Guest', 'deu');
  perform test.ok((select count(*) from public.reservation_guests where reservation_id = rid) = 2, 'co-guest added to the same booking');
  begin
    r2 := public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
      'channel','direct','room_id','30000000-0000-0000-0000-000000000103','check_in_date', t + 41, 'check_out_date', t + 43, 'adults', 1));
    perform test.ok(false, 'save_reservation rejects an overlapping booking');
  exception when exclusion_violation then perform test.ok(true, 'save_reservation rejects an overlapping booking'); end;
  begin
    perform public.set_reservation_status(rid, 'check_in');
    perform test.ok(false, 'cannot check in before the check-in date');
  exception when others then perform test.ok(true, 'cannot check in before the check-in date', sqlerrm); end;
  begin
    perform public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
      'channel','direct','room_id','30000000-0000-0000-0000-000000000103','check_in_date', t + 60, 'check_out_date', t + 61, 'adults', 3));
    perform test.ok(false, 'a booking cannot exceed the room maximum guests');
  exception when others then perform test.ok(sqlerrm = 'too many guests for this room', 'a booking cannot exceed the room maximum guests', sqlerrm); end;
  -- airbnb fee default
  update public.properties set default_airbnb_fee_pct = 3 where id = '20000000-0000-0000-0000-00000000000a';
  r2 := public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
      'channel','airbnb','room_id','30000000-0000-0000-0000-000000000103','check_in_date', t + 50, 'check_out_date', t + 51, 'adults', 1, 'gross_amount', 1000));
  perform test.ok((select channel_fee from public.reservations where id = r2) = 30.00, 'Airbnb fee defaults to the property % and is editable per booking');
  perform public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object('id', r2,
      'channel','airbnb','room_id','30000000-0000-0000-0000-000000000103','check_in_date', t + 50, 'check_out_date', t + 52, 'adults', 2, 'gross_amount', 1000, 'channel_fee', '45.5'));
  perform test.ok((select channel_fee from public.reservations where id = r2) = 45.50
      and (select check_out_date from public.reservation_rooms where reservation_id = r2) = t + 52, 'editing a booking updates fee and room dates together');
  begin
    perform public.set_reservation_status(r2, 'cancel', '');
    perform test.ok(false, 'cancel needs a reason');
  exception when others then perform test.ok(true, 'cancel needs a reason'); end;
  perform public.set_reservation_status(r2, 'cancel', 'guest changed plans (test)');
  perform test.ok((select active from public.reservation_rooms where reservation_id = r2) = false, 'cancelled booking frees the room');
  -- today's stay: check in / no-show rules
  r2 := public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
      'channel','direct','room_id','30000000-0000-0000-0000-000000000103','check_in_date', t, 'check_out_date', t + 1, 'adults', 1));
  perform public.set_reservation_status(r2, 'check_in');
  perform test.ok((select status::text from public.reservations where id = r2) = 'checked_in'
      and (select actual_check_in_at from public.reservations where id = r2) is not null, 'check-in records the actual time');
  begin
    perform public.set_reservation_status(r2, 'no_show');
    perform test.ok(false, 'a checked-in guest cannot be a no-show');
  exception when others then perform test.ok(true, 'a checked-in guest cannot be a no-show'); end;
  perform public.set_reservation_status(r2, 'check_out');
  begin
    perform public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object('id', r2,
      'channel','direct','room_id','30000000-0000-0000-0000-000000000103','check_in_date', t, 'check_out_date', t + 3, 'adults', 1));
    perform test.ok(false, 'a checked-out booking cannot be edited');
  exception when others then perform test.ok(true, 'a checked-out booking cannot be edited'); end;
end $$;

-- ---------- 1D: Airbnb iCal import ----------
reset role;
insert into public.ical_feeds(id, property_id, room_id, source) values
 ('90000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','30000000-0000-0000-0000-000000000101','airbnb');
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare t date := (now() at time zone 'Asia/Bangkok')::date; res jsonb; begin
  res := public.apply_ical_events('90000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('uid','ical-test-1','start', t + 60, 'end', t + 62),
    jsonb_build_object('uid','ical-test-2','start', t + 70, 'end', t + 71),
    jsonb_build_object('uid','block-1','start', t + 80, 'end', t + 85, 'blocked', true)));
  perform test.ok((res ->> 'new')::int = 2, 'iCal imports 2 Airbnb stays and skips blocked days', res::text);
  perform test.ok((select bool_and(not guest_count_confirmed and gross_amount is null) from public.reservations where external_uid like 'ical-test-%'),
    'imported stays are flagged: price and guest count unknown');
  res := public.apply_ical_events('90000000-0000-0000-0000-000000000001', jsonb_build_array(
    jsonb_build_object('uid','ical-test-1','start', t + 60, 'end', t + 63)));
  perform test.ok((res ->> 'updated')::int = 1 and (res ->> 'cancelled')::int = 1 and (res ->> 'new')::int = 0,
    'second sync: no duplicates, date change applied, removed stay cancelled', res::text);
  res := public.apply_ical_events('90000000-0000-0000-0000-000000000001', '[]'::jsonb);
  perform test.ok((select status::text from public.reservations where external_uid = 'ical-test-1') = 'confirmed',
    'an empty feed never cancels bookings');
  res := public.apply_ical_events('90000000-0000-0000-0000-000000000001', null, 'HTTP 404');
  perform test.ok((select last_status::text from public.ical_feeds where id = '90000000-0000-0000-0000-000000000001') = 'error',
    'a failed sync is recorded with its error');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a3');
do $$ begin
  begin
    perform public.ical_feeds_for_sync('20000000-0000-0000-0000-00000000000a');
    perform test.ok(false, 'housekeeping cannot read the private iCal link');
  exception when others then perform test.ok(true, 'housekeeping cannot read the private iCal link'); end;
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  begin
    perform public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
      'channel','direct','room_id','30000000-0000-0000-0000-000000000101','check_in_date', current_date + 90, 'check_out_date', current_date + 91, 'adults', 1));
    perform test.ok(false, 'owner of B cannot create bookings in A via RPC');
  exception when others then perform test.ok(true, 'owner of B cannot create bookings in A via RPC'); end;
end $$;


-- ---------- 1E: day-to-day work ----------
reset role;
insert into public.bicycles(id, property_id, name) values
 ('60000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-00000000000a','Test Bike 1');
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare t date := (now() at time zone 'Asia/Bangkok')::date; rid uuid; rr uuid; a uuid; l uuid; x uuid; before numeric; c uuid; begin
  begin
    perform public.submit_stock_count('20000000-0000-0000-0000-00000000000a', true,
      jsonb_build_array(jsonb_build_object('item_id','50000000-0000-0000-0000-000000000001','qty',10)));
    perform test.ok(false, 'opening stock can only be confirmed once');
  exception when others then perform test.ok(true, 'opening stock can only be confirmed once', sqlerrm); end;
  select on_hand into before from public.inventory_levels where item_id = '50000000-0000-0000-0000-000000000005';
  c := public.submit_stock_count('20000000-0000-0000-0000-00000000000a', false,
      jsonb_build_array(jsonb_build_object('item_id','50000000-0000-0000-0000-000000000005','qty', before + 3)));
  perform test.ok((select on_hand from public.inventory_levels where item_id = '50000000-0000-0000-0000-000000000005') = before + 3
      and (select qty from public.stock_movements where count_id = c) = 3, 'a later count posts only the difference as an adjustment');

  rid := public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object(
    'channel','direct','room_id','30000000-0000-0000-0000-000000000101','check_in_date', t, 'check_out_date', t + 2, 'adults', 2));
  select id into rr from public.reservation_rooms where reservation_id = rid;
  x := public.add_welcome_extra(rr, '50000000-0000-0000-0000-000000000003', 2, 'birthday (test)');
  perform test.ok((select qty from public.work_board('20000000-0000-0000-0000-00000000000a', t, t) b,
      jsonb_to_recordset(b.needs) as n(item_id uuid, qty numeric) where b.reservation_room_id = rr and n.item_id = '50000000-0000-0000-0000-000000000003') = 4,
      'one-off extra adds to the standard rule without changing it');
  perform test.ok((select qty from public.welcome_rules where item_id = '50000000-0000-0000-0000-000000000003') = 1, 'standard rule unchanged');
  perform public.prepare_welcome_set(rr);
  begin
    perform public.add_welcome_extra(rr, '50000000-0000-0000-0000-000000000003', 1, null);
    perform test.ok(false, 'extras cannot be added after preparation');
  exception when others then perform test.ok(true, 'extras cannot be added after preparation'); end;

  -- lockers
  a := public.assign_locker(rid, '40000000-0000-0000-0000-00000000000a', '4821');
  perform test.ok(public.reveal_locker_pin(a) = '4821', 'locker code stored encrypted and revealed to an allowed user');
  reset role;
  perform test.ok((select position(convert_to('4821','UTF8') in pin_enc) = 0 from public.locker_assignments where id = a), 'locker code is not stored as plain text');
  set role authenticated;
  begin
    perform public.assign_locker(rid, '40000000-0000-0000-0000-00000000000a', 'abc');
    perform test.ok(false, 'locker code must be digits');
  exception when others then perform test.ok(true, 'locker code must be digits'); end;

  -- bicycles
  begin
    perform public.lend_bicycle(rid, '60000000-0000-0000-0000-000000000001');
    perform test.ok(false, 'bicycles only for checked-in guests');
  exception when others then perform test.ok(true, 'bicycles only for checked-in guests'); end;
  perform public.set_reservation_status(rid, 'check_in');
  l := public.lend_bicycle(rid, '60000000-0000-0000-0000-000000000001');
  begin
    perform public.lend_bicycle(rid, '60000000-0000-0000-0000-000000000001');
    perform test.ok(false, 'the same bicycle cannot be lent twice');
  exception when others then perform test.ok(sqlerrm = 'this bicycle is already out', 'the same bicycle cannot be lent twice', sqlerrm); end;
  perform public.return_bicycle(l);
  perform test.ok((select not in_use from public.equipment_status('20000000-0000-0000-0000-00000000000a') where id = '60000000-0000-0000-0000-000000000001'),
    'returned bicycle is available again');

  -- cleaning
  begin
    perform public.mark_room_cleaned(rr);
    perform test.ok(false, 'a room cannot be marked clean while the guest is staying');
  exception when others then perform test.ok(true, 'a room cannot be marked clean while the guest is staying'); end;
  perform public.set_reservation_status(rid, 'check_out');
  perform test.ok((select reset_pending from public.equipment_status('20000000-0000-0000-0000-00000000000a') where id = '40000000-0000-0000-0000-00000000000a'),
    'after check-out the locker shows "change the code"');
  perform public.confirm_locker_reset(a);
  reset role;
  perform test.ok((select pin_enc is null and not active from public.locker_assignments where id = a), 'after reset the old code is erased');
  set role authenticated;
  perform public.mark_room_cleaned(rr);
  perform public.mark_room_cleaned(rr);
  perform test.ok((select count(*) from public.housekeeping_tasks where reservation_room_id = rr and type = 'clean') = 1, 'cleaning twice keeps one record');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a3');
do $$ declare t date := (now() at time zone 'Asia/Bangkok')::date; rid uuid; begin
  perform test.ok((select count(*) from public.work_board('20000000-0000-0000-0000-00000000000a', t - 1, t + 1)) > 0, 'housekeeping sees the work board');
  begin
    perform public.submit_stock_count('20000000-0000-0000-0000-00000000000a', false,
      jsonb_build_array(jsonb_build_object('item_id','50000000-0000-0000-0000-000000000001','qty',999)));
    perform test.ok(false, 'housekeeping cannot change stock counts');
  exception when others then perform test.ok(true, 'housekeeping cannot change stock counts'); end;
  begin
    select la.id into rid from public.locker_assignments la limit 1;
    perform test.ok(rid is null, 'housekeeping cannot list locker assignments');
  exception when insufficient_privilege then perform test.ok(true, 'housekeeping cannot list locker assignments'); end;
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ declare t date := (now() at time zone 'Asia/Bangkok')::date; begin
  perform test.ok((select count(*) from public.work_board('20000000-0000-0000-0000-00000000000a', t - 30, t + 90)) = 0, 'owner of B sees nothing of A on the work board');
  perform test.ok((select count(*) from public.equipment_status('20000000-0000-0000-0000-00000000000a')) = 0, 'owner of B sees no lockers or bikes of A');
end $$;

-- ---------- 1F: payments, receipts, expenses, monthly report ----------
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare bk uuid := '70000000-0000-0000-0000-000000000001'; p1 uuid; p2 uuid; rf uuid; rc uuid; rc2 uuid; n1 text; e uuid; j jsonb;
  pay jsonb := jsonb_build_object('kind','payment','method','cash','amount',500,'received_on','2026-02-03');
begin
  begin
    perform public.record_payment(bk, pay || jsonb_build_object('idempotency_key', gen_random_uuid(), 'received_on', '2099-01-01'));
    perform test.ok(false, 'payment date in the future is rejected');
  exception when others then perform test.ok(sqlerrm = 'payment date cannot be in the future', 'payment date in the future is rejected', sqlerrm); end;
  begin
    perform public.record_payment(bk, pay || jsonb_build_object('idempotency_key', gen_random_uuid(), 'amount', 10.555));
    perform test.ok(false, 'more than 2 decimals is rejected');
  exception when others then perform test.ok(sqlerrm = 'invalid amount', 'more than 2 decimals is rejected', sqlerrm); end;
  begin
    perform public.record_payment('70000000-0000-0000-0000-000000000002', pay || jsonb_build_object('idempotency_key', gen_random_uuid(), 'kind', 'channel_payout'));
    perform test.ok(false, 'Airbnb payout only on Airbnb bookings');
  exception when others then perform test.ok(sqlerrm = 'payouts are for Airbnb bookings only', 'Airbnb payout only on Airbnb bookings', sqlerrm); end;
  p1 := public.record_payment(bk, pay || jsonb_build_object('idempotency_key', 'a2000000-0000-0000-0000-000000000001'));
  perform test.ok(p1 = public.record_payment(bk, pay || jsonb_build_object('idempotency_key', 'a2000000-0000-0000-0000-000000000001')),
    'double tap on Save records the payment once');
  begin
    perform public.record_payment(bk, pay || jsonb_build_object('idempotency_key', gen_random_uuid()));
    perform test.ok(false, 'same amount same day is flagged as a possible duplicate');
  exception when others then perform test.ok(sqlerrm = 'possible duplicate payment', 'same amount same day is flagged as a possible duplicate', sqlerrm); end;
  p2 := public.record_payment(bk, pay || jsonb_build_object('idempotency_key', gen_random_uuid(), 'allow_duplicate', true));
  perform test.ok(p2 is not null, 'a real second payment can be confirmed as not a duplicate');
  begin
    perform public.record_payment(bk, pay || jsonb_build_object('idempotency_key', gen_random_uuid(), 'kind', 'refund', 'amount', 99999));
    perform test.ok(false, 'refund cannot exceed money received');
  exception when others then perform test.ok(sqlerrm = 'refund is more than the money received', 'refund cannot exceed money received', sqlerrm); end;

  rc := public.issue_receipt(p1, 'th');
  n1 := (select number from public.receipts where id = rc);
  perform test.ok(n1 ~ '^TA[0-9]{4}-[0-9]{4}$', 'receipt number has prefix-year-sequence', n1);
  perform test.ok(public.issue_receipt(p1, 'en') = rc, 'English copy uses the same receipt number');
  perform public.void_payment(p1, 'test: entered by mistake');
  perform test.ok((select voided_at is not null from public.receipts where id = rc), 'voiding a payment voids its receipt');
  perform test.ok((select received from public.reservation_balances where reservation_id = bk) = 1500.20, 'voided payment no longer counts (1000.20 + 500)');
  begin
    perform public.issue_receipt(p1, 'th');
    perform test.ok(false, 'no receipt for a voided payment');
  exception when others then perform test.ok(true, 'no receipt for a voided payment'); end;
  rc := public.issue_receipt(p2, 'th');
  perform public.void_receipt(rc, 'test: wrong name');
  rc2 := public.issue_receipt(p2, 'th');
  perform test.ok(rc2 <> rc and (select number from public.receipts where id = rc2) <> (select number from public.receipts where id = rc),
    're-issuing after a void gives a new number, the old one stays on record');
  rf := public.record_payment(bk, pay || jsonb_build_object('idempotency_key', gen_random_uuid(), 'kind', 'refund', 'amount', 1500.20, 'received_on', '2026-02-04'));
  begin
    perform public.void_payment(p2, 'test');
    perform test.ok(false, 'cannot void a payment that a refund depends on');
  exception when others then perform test.ok(sqlerrm = 'void the refund first', 'cannot void a payment that a refund depends on', sqlerrm); end;
  begin
    insert into public.payments(property_id, reservation_id, kind, method, amount, received_on, idempotency_key)
    values ('20000000-0000-0000-0000-00000000000a', bk, 'payment', 'cash', 1, '2026-02-01', gen_random_uuid());
    perform test.ok(false, 'payments cannot be written directly (only through checked functions)');
  exception when insufficient_privilege then perform test.ok(true, 'payments cannot be written directly (only through checked functions)'); end;
  begin
    update public.payments set amount = 1 where id = p2;
    perform test.ok(false, 'a payment amount cannot be edited');
  exception when insufficient_privilege then perform test.ok(true, 'a payment amount cannot be edited'); end;

  -- expenses
  begin
    perform public.record_expense('20000000-0000-0000-0000-00000000000a', jsonb_build_object('category','other','amount',50,'occurred_on','2026-02-05','idempotency_key',gen_random_uuid()));
    perform test.ok(false, '"other" expense needs a description');
  exception when others then perform test.ok(sqlerrm = 'please describe the expense', '"other" expense needs a description', sqlerrm); end;
  e := public.record_expense('20000000-0000-0000-0000-00000000000a', jsonb_build_object('category','laundry','amount',120.25,'occurred_on','2026-02-05','idempotency_key',gen_random_uuid()));
  perform public.record_expense('20000000-0000-0000-0000-00000000000a', jsonb_build_object('category','repair','amount',80,'occurred_on','2026-02-06','idempotency_key',gen_random_uuid()));
  perform public.void_expense(e, 'test: duplicate bill');
  begin
    perform public.void_expense((select id from public.transactions where purchase_id is not null limit 1), 'test');
    perform test.ok(false, 'a stock purchase expense is not voided from the money page');
  exception when others then perform test.ok(sqlerrm = 'this expense comes from a stock purchase', 'a stock purchase expense is not voided from the money page', sqlerrm); end;

  -- monthly report: Feb 2026 = +500 +500 (one voided) -1500.20 refund, expenses 80 (120.25 voided)
  j := public.finance_month('20000000-0000-0000-0000-00000000000a', '2026-02-15');
  perform test.ok((j->'cash'->>'received')::numeric = 500 and (j->'cash'->>'refunded')::numeric = 1500.20
    and (j->'cash'->>'expenses')::numeric = 80 and (j->'cash'->>'net')::numeric = -1080.20, 'monthly cash report adds up (voided items excluded)', j->>'cash');
  perform test.ok((j->'expenses_by_category'->>'repair')::numeric = 80 and not (j->'expenses_by_category' ? 'laundry'), 'expenses grouped by category');

  -- a stay over month end is split by night: 3 nights, 2 in March
  reset role;
  insert into public.reservations(id, property_id, channel, check_in_date, check_out_date, adults, gross_amount, channel_fee)
  values ('70000000-0000-0000-0000-0000000000f1', '20000000-0000-0000-0000-00000000000a', 'airbnb', '2027-03-30', '2027-04-02', 1, 3000, 300);
  insert into public.reservation_rooms(property_id, reservation_id, room_id, check_in_date, check_out_date, guests_count)
  values ('20000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-0000000000f1', '30000000-0000-0000-0000-000000000103', '2027-03-30', '2027-04-02', 1);
  set role authenticated;
  j := public.finance_month('20000000-0000-0000-0000-00000000000a', '2027-03-01');
  perform test.ok((j->'stays'->>'gross')::numeric = 2000 and (j->'stays'->>'channel_fee')::numeric = 200 and (j->'stays'->>'expected_net')::numeric = 1800
    and (j->'stays'->>'room_nights')::int = 2 and (j->'stays'->>'available_room_nights')::int = 62, 'stay across month end is split by nights', j->>'stays');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a2');
do $$ begin
  begin
    perform public.record_payment('70000000-0000-0000-0000-000000000001', jsonb_build_object('kind','payment','method','cash','amount',1,'received_on','2026-02-01','idempotency_key',gen_random_uuid()));
    perform test.ok(false, 'admin without money permission cannot record payments');
  exception when insufficient_privilege then perform test.ok(true, 'admin without money permission cannot record payments'); end;
  perform test.ok((select count(*) from public.payments) = 0, 'admin without money permission sees no payments');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a3');
do $$ begin
  perform test.ok((select count(*) from public.payments) = 0 and (select count(*) from public.receipts) = 0, 'housekeeping sees no money');
  begin
    perform public.finance_month('20000000-0000-0000-0000-00000000000a', '2026-02-01');
    perform test.ok(false, 'housekeeping cannot open the monthly report');
  exception when insufficient_privilege then perform test.ok(true, 'housekeeping cannot open the monthly report'); end;
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  begin
    perform public.record_payment('70000000-0000-0000-0000-000000000001', jsonb_build_object('kind','payment','method','cash','amount',1,'received_on','2026-02-01','idempotency_key',gen_random_uuid()));
    perform test.ok(false, 'owner of B cannot add a payment to a booking of A');
  exception when insufficient_privilege then perform test.ok(true, 'owner of B cannot add a payment to a booking of A'); end;
  begin
    perform public.finance_month('20000000-0000-0000-0000-00000000000a', '2026-02-01');
    perform test.ok(false, 'owner of B cannot see the report of A');
  exception when insufficient_privilege then perform test.ok(true, 'owner of B cannot see the report of A'); end;
  perform test.ok((select count(*) from public.payments where property_id = '20000000-0000-0000-0000-00000000000a') = 0, 'owner of B sees no payments of A');
end $$;

-- ---------- 1G: TM.30 ----------
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare bk uuid; g uuid; l record; begin
  bk := public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object('channel','direct',
          'room_id','30000000-0000-0000-0000-000000000103','check_in_date', (now() at time zone 'Asia/Bangkok')::date - 40,
          'check_out_date', (now() at time zone 'Asia/Bangkok')::date + 2 - 40, 'adults', 2,
          'primary_guest', jsonb_build_object('full_name','Test Foreign Guest','nationality','DEU')));
  g := (select guest_id from public.reservation_guests where reservation_id = bk and is_primary);
  perform public.add_co_guest(bk, 'Test Thai Guest', 'THA');
  perform test.ok((select count(*) from public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01') where reservation_id = bk) = 1,
    'TM.30 list: foreign guest yes, Thai guest no');
  perform test.ok((select status from public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01') where guest_id = g) = 'waiting_info',
    'no passport yet -> waiting for info');
  begin
    perform public.save_tm30_info(bk, g, jsonb_build_object('passport_no','12'));
    perform test.ok(false, 'too-short passport number is rejected');
  exception when others then perform test.ok(sqlerrm = 'passport number looks wrong', 'too-short passport number is rejected', sqlerrm); end;
  begin
    perform public.save_tm30_info(bk, g, jsonb_build_object('entry_date','2099-01-01'));
    perform test.ok(false, 'entry date in the future is rejected');
  exception when others then perform test.ok(true, 'entry date in the future is rejected'); end;
  perform public.save_tm30_info(bk, g, jsonb_build_object('first_name','Test','last_name','Foreign Guest','gender','M','birth_date','1985-05-05','nationality','DEU','passport_no','c01x 2345 6','issuing_country','DEU',
     'visa_type','Visa exempt','entry_date', (now() at time zone 'Asia/Bangkok')::date - 41,'point_of_entry','Suvarnabhumi','arrival_card_no','tdac-test-1'));
  select * into l from public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01') where guest_id = g;
  perform test.ok(l.status = 'ready' and l.passport_last4 = '3456' and l.arrival_card_no = 'TDAC-TEST-1', 'complete info -> ready, passport cleaned and masked', l.status || ' ' || l.passport_last4);
  perform test.ok(public.reveal_passport(g) = 'C01X23456', 'owner can reveal the full passport number (audited)');
  perform public.save_tm30_info(bk, g, jsonb_build_object('nationality','DEU','visa_type','Visa exempt','issuing_country','DEU',
     'entry_date', (now() at time zone 'Asia/Bangkok')::date - 41,'point_of_entry','Suvarnabhumi','arrival_card_no','TDAC-TEST-1'));
  perform test.ok(public.reveal_passport(g) = 'C01X23456', 'saving again without a passport number keeps the stored one');
  perform test.ok((select count(*) from public.audit_logs where action = 'reveal_passport') >= 2, 'every passport reveal is in the audit log');
  perform public.set_reservation_status(bk, 'check_in');
  select * into l from public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01') where guest_id = g;
  perform test.ok(abs(extract(epoch from (l.due_at - l.actual_check_in_at)) - 86400) < 1, 'deadline is exactly 24 hours after the actual check-in');
  begin
    perform public.confirm_tm30(bk, g, 'REF-1', now() + interval '1 day', null);
    perform test.ok(false, 'reported time in the future is rejected');
  exception when others then perform test.ok(sqlerrm = 'reported time cannot be in the future', 'reported time in the future is rejected', sqlerrm); end;
  begin
    perform public.confirm_tm30(bk, g, 'REF-1', now(), 'someone-else/evidence.png');
    perform test.ok(false, 'evidence must be a file of this property');
  exception when others then perform test.ok(sqlerrm = 'invalid evidence file', 'evidence must be a file of this property', sqlerrm); end;
  begin
    perform public.confirm_tm30(bk, '80000000-0000-0000-0000-000000000001', 'REF-1', now(), null);
    perform test.ok(false, 'cannot confirm TM.30 for a guest of another booking');
  exception when others then perform test.ok(sqlerrm = 'guest is not in this booking', 'cannot confirm TM.30 for a guest of another booking', sqlerrm); end;
  perform public.confirm_tm30(bk, g, 'TM30-TEST-0001', now() - interval '1 hour', '20000000-0000-0000-0000-00000000000a/' || bk || '/' || g || '.png');
  perform test.ok((select status from public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01') where guest_id = g) = 'reported', 'confirmed with reference -> reported');
  begin
    perform public.set_reservation_status(bk, 'undo_check_in');
    perform test.ok(false, 'check-in cannot be undone after TM.30 is confirmed');
  exception when others then perform test.ok(true, 'check-in cannot be undone after TM.30 is confirmed'); end;
  begin
    perform public.set_tm30_portal('20000000-0000-0000-0000-00000000000a', 'javascript:alert(1)');
    perform test.ok(false, 'TM.30 website link must be https');
  exception when others then perform test.ok(true, 'TM.30 website link must be https'); end;
  perform public.set_tm30_portal('20000000-0000-0000-0000-00000000000a', 'https://example.invalid/tm30');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a2');
do $$ begin
  begin
    perform public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01');
    perform test.ok(false, 'admin without TM.30 permission cannot open the TM.30 list');
  exception when insufficient_privilege then perform test.ok(true, 'admin without TM.30 permission cannot open the TM.30 list'); end;
  begin
    perform public.reveal_passport((select guest_id from public.reservation_guests rg join public.guests g on g.id = rg.guest_id where g.full_name = 'Test Foreign Guest'));
    perform test.ok(false, 'admin without TM.30 permission cannot reveal passports');
  exception when insufficient_privilege then perform test.ok(true, 'admin without TM.30 permission cannot reveal passports'); end;
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a3');
do $$ begin
  begin
    perform public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01');
    perform test.ok(false, 'housekeeping cannot open the TM.30 list');
  exception when insufficient_privilege then perform test.ok(true, 'housekeeping cannot open the TM.30 list'); end;
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  begin
    perform public.tm30_list('20000000-0000-0000-0000-00000000000a', '2000-01-01');
    perform test.ok(false, 'owner of B cannot see TM.30 of A');
  exception when insufficient_privilege then perform test.ok(true, 'owner of B cannot see TM.30 of A'); end;
  perform test.ok((select count(*) from public.guest_documents) = 0, 'owner of B sees no passport rows of A');
end $$;

reset role;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

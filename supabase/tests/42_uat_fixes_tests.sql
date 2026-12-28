-- UAT round 1 fixes (2026-12-20), checked on TEST data only.
--   TM.30: TDAC / TM.6 number is optional for daily guests
--   deposit: cleaning / damage charge without a bill, shown as a deduction and as other income
--   finance_month: deposits kept out of "received", deposit-paid bills not counted as cash, occupancy = daily rooms only
--   bill wording: "1 person"
-- Runs after 41_confirmed_rules_tests.sql in the same database.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

-- ---------- TM.30 without TDAC ----------
do $$ declare r uuid; g uuid; begin
  insert into public.reservations(property_id,channel,check_in_date,check_out_date,adults)
   values ('20000000-0000-0000-0000-00000000000a','direct','2031-03-01','2031-03-03',1) returning id into r;
  insert into public.guests(property_id,full_name,nationality) values ('20000000-0000-0000-0000-00000000000a','Test UAT Guest','GBR') returning id into g;
  insert into public.reservation_guests(property_id,reservation_id,guest_id,is_primary) values ('20000000-0000-0000-0000-00000000000a',r,g,true);
  perform test.ok((select status from public.tm30_status where guest_id = g) = 'waiting_info', 'no passport yet -> waiting_info');
  perform public.set_passport(g,'TEST99887766','GBR','Visa exempt','2031-03-01','Suvarnabhumi',null,null);
  update public.guests set first_name = 'Test', last_name = 'UAT Guest', gender = 'M', birth_date = '1990-01-01' where id = g;
  perform test.ok((select status from public.tm30_status where guest_id = g) = 'ready', 'passport + entry date without TDAC -> ready');
end $$;

-- ---------- deposit charge without a bill ----------
do $$ declare l uuid := test.get('l501')::uuid; m0 date := date_trunc('month', private.today_at('20000000-0000-0000-0000-00000000000a'))::date;
             before jsonb; after jsonb; t date := private.today_at('20000000-0000-0000-0000-00000000000a'); begin
  before := public.finance_month('20000000-0000-0000-0000-00000000000a', m0);
  perform public.deposit_receive(l, jsonb_build_object('amount','1000','method','cash','received_on',t));
  after := public.finance_month('20000000-0000-0000-0000-00000000000a', m0);
  perform test.ok((after->'cash'->>'received')::numeric = (before->'cash'->>'received')::numeric, 'a deposit is not counted as money received');
  perform test.ok((after->'cash'->>'deposits_in')::numeric = (before->'cash'->>'deposits_in')::numeric + 1000, 'a deposit shows under deposits in');
  perform test.ok((after->'cash'->>'net')::numeric = (before->'cash'->>'net')::numeric + 1000, 'net cash includes the deposit (money really came in)');

  perform test.ok(test.err(format($q$select public.deposit_deduct(%L, '{"amount":"300","note":"cleaning"}')$q$, l)) like '%choose the bill%',
    'deduct to a bill still needs a bill');
  perform test.ok(test.err(format($q$select public.deposit_forfeit(%L, '{"amount":"300","charge":true}')$q$, l)) like '%reason%',
    'a charge needs a reason');
  perform public.deposit_forfeit(l, jsonb_build_object('amount','300','note','Test cleaning','charge',true,'entry_date',t));
  perform test.ok(exists (select 1 from public.transactions where property_id = '20000000-0000-0000-0000-00000000000a'
                          and category = 'deposit_charge' and amount = 300 and note = 'Test cleaning'), 'a charge is kept as other income (deposit_charge)');
  perform test.ok((select forfeited from public.deposit_balances where lease_id = l and kind = 'security') = 300
              and (select balance from public.deposit_balances where lease_id = l and kind = 'security') = 700, 'the charge shows as a deduction; 700 left');
  perform test.ok(test.err(format($q$select public.deposit_forfeit(%L, '{"amount":"800","note":"x","charge":true}')$q$, l)) like '%below zero%',
    'cannot charge more than the deposit held');
  perform test.ok(test.err(format($q$select public.deposit_forfeit(%L, jsonb_build_object('amount','10','note','x','charge',true,'entry_date',%L))$q$, l, t + 3)) like '%future%',
    'a charge cannot be dated in the future');
  perform public.deposit_refund(l, jsonb_build_object('amount','700','method','cash','entry_date',t));
  after := public.finance_month('20000000-0000-0000-0000-00000000000a', m0);
  perform test.ok((after->'cash'->>'refunded')::numeric = (before->'cash'->>'refunded')::numeric
              and (after->'cash'->>'deposits_out')::numeric = (before->'cash'->>'deposits_out')::numeric + 700, 'a deposit refund shows under deposits out, not refunds');
end $$;

-- ---------- bill paid from the deposit is not cash ----------
do $$ declare l uuid := test.get('l502')::uuid; t date := private.today_at('20000000-0000-0000-0000-00000000000a');
             m0 date := date_trunc('month', private.today_at('20000000-0000-0000-0000-00000000000a'))::date; inv uuid; before jsonb; after jsonb; begin
  select id into inv from public.invoices where lease_id = l and status in ('issued','partial') limit 1;
  if inv is null then
    select id into inv from public.invoices where lease_id = l and status = 'draft' limit 1;
    perform public.issue_invoice(inv);
  end if;
  perform public.deposit_receive(l, jsonb_build_object('amount','500','method','cash','received_on',t));
  before := public.finance_month('20000000-0000-0000-0000-00000000000a', m0);
  perform public.deposit_deduct(l, jsonb_build_object('amount','100','invoice_id',inv,'entry_date',t));
  after := public.finance_month('20000000-0000-0000-0000-00000000000a', m0);
  perform test.ok((after->'cash'->>'received')::numeric = (before->'cash'->>'received')::numeric
              and (after->'cash'->>'net')::numeric = (before->'cash'->>'net')::numeric, 'paying a bill from the deposit is not counted as cash again');
end $$;

-- ---------- occupancy counts daily rooms only ----------
do $$ declare m0 date := date_trunc('month', private.today_at('20000000-0000-0000-0000-00000000000a'))::date; f jsonb; n int; begin
  f := public.finance_month('20000000-0000-0000-0000-00000000000a', m0);
  select count(*) into n from public.rooms where property_id = '20000000-0000-0000-0000-00000000000a' and status = 'active' and rental_mode in ('daily','flex');
  perform test.ok((f->'stays'->>'available_room_nights')::int = n * ((m0 + interval '1 month')::date - m0), 'available room-nights = daily rooms only × days');
  perform test.ok(exists (select 1 from public.rooms where property_id = '20000000-0000-0000-0000-00000000000a' and status = 'active' and rental_mode = 'monthly'),
    '(there are monthly rooms that are left out)');
end $$;

-- ---------- bill wording ----------
do $$ begin
  perform test.ok(exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                          where i.lease_id = test.get('l501')::uuid and il.kind = 'water' and il.description like '%(1 person)%'), 'one person reads "1 person"');
  perform test.ok(exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                          where i.lease_id = test.get('l502')::uuid and il.kind = 'water' and il.description like '%(2 people)%'), 'two people read "2 people"');
end $$;

-- ---------- permissions ----------
select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping
do $$ begin
  perform test.ok(test.err(format($q$select public.deposit_forfeit(%L, '{"amount":"1","note":"x","charge":true}')$q$, test.get('l501'))) like '%forbidden%',
    'housekeeping cannot take money from a deposit');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ begin
  perform test.ok(test.err(format($q$select public.deposit_forfeit(%L, '{"amount":"1","note":"x","charge":true}')$q$, test.get('l501'))) like '%forbidden%',
    'another property cannot take money from this deposit');
  perform test.ok((select count(*) from public.deposit_balances where lease_id = test.get('l501')::uuid) = 0, 'another property sees no deposit balances here');
end $$;

reset role;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

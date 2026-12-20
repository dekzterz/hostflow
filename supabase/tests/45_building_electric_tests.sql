-- Whole-building electricity, checked on TEST data only.
--   every room in the round (daily / storage too), reading separate from billing, opening numbers never invented,
--   check readings during the month never touch bills, cost rate apart from the charged rate (actual vs estimate),
--   utility bill + main meter, electricity overview, daily-room report (nights, income, electricity, expenses, profit),
--   permissions and property separation.
-- Runs after 44_meter_round_tests.sql in the same database.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

do $$
declare P uuid := '20000000-0000-0000-0000-00000000000a'; m0 date; mp date; r jsonb; x jsonb; o jsonb; lid uuid; d jsonb; res uuid; n int;
        D1 uuid := '31000000-0000-0000-0000-000000000911'; D2 uuid := '31000000-0000-0000-0000-000000000912';
        M4 uuid := '31000000-0000-0000-0000-000000000914';
begin
  m0 := date_trunc('month', private.today_at(P))::date; mp := (m0 - interval '1 month')::date;
  insert into public.rooms(id, property_id, code, max_guests, rental_mode, monthly_rent) values
    (D1, P, 'D911', 2, 'daily', null), (D2, P, 'D912', 2, 'daily', null), (M4, P, 'M914', 2, 'monthly', 3000);

  -- ---------- every room is in the round; reading is separate from billing ----------
  r := public.meter_round(P, m0);
  select e into x from jsonb_array_elements(r->'rooms') e where e->>'code' = 'D911';
  perform test.ok(x->>'mode' = 'daily' and not (x->>'billable')::boolean and x->>'state' = 'needs_opening',
    'daily room is in the round, not billable, waiting for its opening number');
  perform test.ok((r->>'required')::int = (select count(*) from public.rooms where property_id = P and meter_enabled),
    'the round counts every room that has a meter (not only monthly rooms)');
  perform test.ok((r->>'needs_opening')::int >= 2, 'rooms never read are counted as waiting for an opening number');

  -- opening number: no units are invented
  perform public.save_meter_reading(P, mp, D1, 'electric', 500, null, null, null, null);
  select e into x from jsonb_array_elements(public.meter_round(P, mp)->'rooms') e where e->>'code' = 'D911';
  perform test.ok(x->>'state' = 'opening' and x->>'units' is null, 'first number = opening number, no units made up');
  perform public.save_meter_reading(P, m0, D1, 'electric', 620, null, null, null, null);
  select e into x from jsonb_array_elements(public.meter_round(P, m0)->'rooms') e where e->>'code' = 'D911';
  perform test.ok(x->>'state' = 'done' and (x->>'units')::numeric = 120 and x->>'amount' is null, 'daily room: 120 units, no tenant charge');

  -- a monthly room switched off for billing gets no bill; meter rooms that are not read do not block billing
  lid := public.create_lease(P, jsonb_build_object('room_id', M4, 'start_date', (m0 - interval '2 months')::date, 'monthly_rent', '3000',
    'tenant', jsonb_build_object('full_name', 'Test Billing Off'), 'move_in_readings', jsonb_build_object('electric', '10')));
  update public.rooms set billing_enabled = false where id = M4;
  perform public.generate_bills(P, m0);
  perform test.ok(not exists (select 1 from public.invoices where lease_id = lid), 'a room with billing switched off gets no automatic bill');
  perform test.ok(not exists (select 1 from public.invoices i join public.leases l on l.id = i.lease_id where l.room_id in (D1, D2)),
    'daily rooms never get a tenant bill');
  r := public.meter_round(P, m0);
  select e into x from jsonb_array_elements(r->'rooms') e where e->>'code' = 'M914';
  perform test.ok(not (x->>'billable')::boolean and (r->>'billing_required')::int < (r->>'required')::int,
    'billing progress counts only billable rooms; reading progress counts all');
  update public.rooms set billing_enabled = true where id = M4;

  -- ---------- check readings during the month ----------
  perform public.save_meter_check(P, D1, m0, 560, 'test: guest check-out', null, null);
  select e into x from jsonb_array_elements(public.meter_round(P, m0)->'rooms') e where e->>'code' = 'D911';
  perform test.ok(jsonb_array_length(x->'checks') = 1 and (x->>'reading')::numeric = 620 and (x->>'units')::numeric = 120,
    'a check reading is listed but does not change the month reading or units');
  perform test.ok(test.err(format($q$select public.save_meter_check(%L, %L, %L, 1, null, null, null)$q$, P, D1, private.today_at(P) + 1)) like '%future%',
    'a check reading cannot be in the future');

  -- ---------- cost rate: none → estimate → actual from the utility bill ----------
  perform test.ok((public.electricity_overview(P, m0)->'rate'->>'source') = 'none', 'no cost rate and no utility bill: cost shown as unknown');
  update public.properties set electric_cost_rate = 4.5 where id = P;
  o := public.electricity_overview(P, m0);
  perform test.ok(o->'rate'->>'source' = 'estimate' and (o->'rate'->>'rate')::numeric = 4.5, 'estimate rate is used and labelled estimate');
  perform public.save_utility_bill(P, jsonb_build_object('month', m0, 'units', '1000', 'amount', '5000'));
  o := public.electricity_overview(P, m0);
  perform test.ok(o->'rate'->>'source' = 'actual' and (o->'rate'->>'rate')::numeric = 5, 'utility bill 5,000 / 1,000 units: actual cost 5 per unit');
  perform test.ok((o->'groups'->'daily'->>'units')::numeric = 120 and (o->'groups'->'daily'->>'cost')::numeric = 600, 'daily rooms: 120 units x 5 = 600 cost');
  perform test.ok((o->>'main_units')::numeric = 1000 and (o->>'unmetered_units')::numeric = 1000 - (o->>'sub_units')::numeric,
    'main meter minus room meters = common / unmetered units');
  perform test.ok((o->>'charged_rate')::numeric = 6 and (o->'rate'->>'rate')::numeric = 5, 'charged rate (6) is kept apart from the cost rate (5)');
  perform test.ok(o->>'monthly_margin' is not null and o->>'building_margin' is not null, 'margins: tenant electricity income vs cost');
  perform test.ok(test.err(format($q$select public.save_utility_bill(%L, '{"month":"%s","units":"900","amount":"4500"}')$q$, P, m0)) like '%reason%',
    'replacing a utility bill needs a reason');
  perform public.save_utility_bill(P, jsonb_build_object('month', m0, 'units', '900', 'amount', '4500', 'reason', 'test: wrong units'));
  perform test.ok((select count(*) from public.utility_bills where property_id = P and period_month = m0) = 2
                  and (select count(*) from public.utility_bills where property_id = P and period_month = m0 and voided_at is null) = 1,
    'the old utility bill is kept (voided with reason), one live bill per month');
  perform test.ok(test.err(format($q$select public.save_utility_bill(%L, '{"month":"%s","amount":"1"}')$q$, P, (m0 + interval '1 month')::date)) like '%future%',
    'a utility bill for a future month is refused');

  -- ---------- daily-room report ----------
  insert into public.reservations(property_id, channel, check_in_date, check_out_date, adults, gross_amount, channel_fee)
    values (P, 'airbnb', m0, m0 + 3, 1, 3000, 450) returning id into res;
  insert into public.reservation_rooms(property_id, reservation_id, room_id, check_in_date, check_out_date, guests_count)
    values (P, res, D1, m0, m0 + 3, 1);
  insert into public.reservations(property_id, channel, check_in_date, check_out_date, adults)
    values (P, 'direct', m0 + 5, m0 + 7, 1) returning id into res;
  insert into public.reservation_rooms(property_id, reservation_id, room_id, check_in_date, check_out_date, guests_count)
    values (P, res, D2, m0 + 5, m0 + 7, 1);
  perform public.record_expense(P, jsonb_build_object('category', 'cleaning', 'amount', '200', 'occurred_on', m0, 'room_id', D1, 'idempotency_key', gen_random_uuid()));
  perform public.record_expense(P, jsonb_build_object('category', 'laundry', 'amount', '100', 'occurred_on', m0, 'idempotency_key', gen_random_uuid()));
  d := public.daily_room_report(P, m0, m0);
  select e into x from jsonb_array_elements(d->'rows') e where e->>'code' = 'D911';
  perform test.ok((x->>'nights')::int = 3 and (x->>'occupancy')::numeric = round(3.0 / (((m0 + interval '1 month')::date - m0)), 4), 'D911: 3 nights, occupancy = nights / days');
  perform test.ok((x->>'income')::numeric = 2550 and (x->>'income_airbnb')::numeric = 2550, 'income = Airbnb net (3,000 - 450 fee)');
  perform test.ok((x->>'electric')::numeric = 600 and (x->>'electric_per_night')::numeric = 200 and x->>'rate_source' = 'actual',
    'electricity 120 units x 5 actual (4,500 / 900) = 600, 200 per occupied night');
  perform test.ok((x->>'expenses_total')::numeric = 200 and (x->>'profit')::numeric = 2550 - 600 - (x->>'welcome')::numeric - 200 and (x->>'profit_complete')::boolean,
    'profit = income - electricity - welcome set - room expenses');
  select e into x from jsonb_array_elements(d->'rows') e where e->>'code' = 'D912';
  perform test.ok((x->>'missing_price')::int = 1 and not (x->>'profit_complete')::boolean, 'a booking without a price is flagged, profit marked incomplete');
  perform test.ok((d->'unassigned_expenses'->>'laundry')::numeric >= 100, 'expenses without a room are shown apart, never split by guess');
  perform test.ok(test.err(format($q$select public.daily_room_report(%L, '2026-01-01', '2020-01-01')$q$, P)) like '%invalid date range%', 'bad range refused');
  perform test.ok(test.err(format($q$select public.record_expense(%L, '{"category":"cleaning","amount":"1","occurred_on":"%s","room_id":"30000000-0000-0000-0000-0000000000ff","idempotency_key":"%s"}')$q$,
                  P, m0, gen_random_uuid())) like '%room not found%', 'an expense cannot name a room of another property');
end $$;

-- ---------- permissions ----------
select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping
do $$ declare P uuid := '20000000-0000-0000-0000-00000000000a'; begin
  perform test.ok(test.err(format($q$select public.electricity_overview(%L, current_date)$q$, P)) like 'forbidden%', 'housekeeping cannot see electricity costs');
  perform test.ok(test.err(format($q$select public.save_utility_bill(%L, '{"month":"2026-01-01","amount":"1"}')$q$, P)) like 'forbidden%', 'housekeeping cannot record the utility bill');
  perform test.ok(test.err(format($q$select public.save_meter_check(%L, '31000000-0000-0000-0000-000000000912', current_date - 1, 5, null, null, null)$q$, P)) is null,
    'housekeeping can record a check reading');
  perform test.ok((select count(*) from public.utility_bills) = 0, 'housekeeping sees no utility bills');
end $$;

select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ declare P uuid := '20000000-0000-0000-0000-00000000000a'; begin
  perform test.ok(test.err(format($q$select public.daily_room_report(%L, current_date, current_date)$q$, P)) like 'forbidden%', 'another property cannot see the daily-room report');
  perform test.ok(test.err(format($q$select public.electricity_overview(%L, current_date)$q$, P)) like 'forbidden%', 'another property cannot see the electricity overview');
  perform test.ok((select count(*) from public.meter_checks) = 0, 'another property sees no check readings');
end $$;

reset role;
set role anon;
do $$ begin
  perform test.ok(test.err($q$select public.electricity_overview('20000000-0000-0000-0000-00000000000a', current_date)$q$) is not null, 'not signed in: refused');
end $$;
reset role;

select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

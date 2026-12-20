-- Date-range financial report (finance_range), checked on TEST data only.
--   matches the monthly summary for whole months; day / week / month / year rows add up to the same totals;
--   cash and earned numbers stay apart; bad ranges refused; permissions and property separation.
-- Runs after 42_uat_fixes_tests.sql in the same database.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

do $$
declare P uuid := '20000000-0000-0000-0000-00000000000a'; m0 date; m1 date; f jsonb; r jsonb; t jsonb; ok boolean := true; okn boolean := true; g text;
        n numeric := 0; rows_ok boolean := true;
  function_val numeric;
begin
  -- every month that has test data: whole-month totals equal the monthly summary
  for m0 in select generate_series(date_trunc('month', private.today_at(P) - 60), date_trunc('month', private.today_at(P)) + interval '14 months', interval '1 month')::date loop
    m1 := (m0 + interval '1 month')::date;
    f := public.finance_month(P, m0);
    r := public.finance_range(P, m0, m1 - 1, 'month');
    t := r->'totals';
    if coalesce((t->>'cash_airbnb')::numeric, 0) + coalesce((t->>'cash_direct')::numeric, 0) + coalesce((t->>'cash_monthly')::numeric, 0)
         <> (f->'cash'->>'received')::numeric
       or coalesce((t->>'refunds')::numeric, 0) <> (f->'cash'->>'refunded')::numeric
       or coalesce((t->>'deposits_in')::numeric, 0) <> (f->'cash'->>'deposits_in')::numeric
       or coalesce((t->>'deposits_out')::numeric, 0) <> (f->'cash'->>'deposits_out')::numeric
       or coalesce((t->>'expenses')::numeric, 0) <> (f->'cash'->>'expenses')::numeric then
      ok := false; raise notice 'cash mismatch % % %', m0, t, f->'cash';
    end if;
    if abs(coalesce((t->>'airbnb_gross')::numeric, 0) - coalesce((t->>'airbnb_fee')::numeric, 0) + coalesce((t->>'direct_gross')::numeric, 0)
           - (f->'stays'->>'expected_net')::numeric) > 0.05 then
      okn := false; raise notice 'earned mismatch % % %', m0, t, f->'stays';
    end if;
    n := n + coalesce((t->>'cash_airbnb')::numeric, 0) + coalesce((t->>'airbnb_gross')::numeric, 0) + coalesce((t->>'cash_monthly')::numeric, 0);
  end loop;
  perform test.ok(n > 0, 'the test data has money in the months checked');
  perform test.ok(ok, 'cash per month = the monthly money summary (received, refunds, deposits in/out, expenses)');
  perform test.ok(okn, 'booked income per month = expected income in the monthly summary');

  -- day / week / month / year rows add up to the same totals over a long range
  m0 := (date_trunc('month', private.today_at(P)) - interval '2 months')::date;
  m1 := (date_trunc('month', private.today_at(P)) + interval '13 months')::date - 1;
  t := public.finance_range(P, m0, m1, 'month')->'totals';
  foreach g in array array['week','month','year'] loop
    r := public.finance_range(P, m0, m1, g);
    if r->'totals' <> t then rows_ok := false; raise notice 'totals differ for %', g; end if;
    select coalesce(sum((x->>'cash_monthly')::numeric), 0) into function_val from jsonb_array_elements(r->'rows') x;
    if function_val <> coalesce((t->>'cash_monthly')::numeric, 0) then rows_ok := false; raise notice 'rows do not add up for %', g; end if;
  end loop;
  perform test.ok(rows_ok, 'weekly, monthly and yearly views give the same totals and rows add up');
  r := public.finance_range(P, m0, m0 + 300, 'day');
  perform test.ok(jsonb_array_length(r->'rows') = 301, 'daily view: one row per day');
  r := public.finance_range(P, '2026-12-03', '2026-12-20', 'week');
  perform test.ok((r->'rows'->0->>'start')::date = '2026-12-03' and (r->'rows'->1->>'start')::date = '2026-12-07',
    'weeks start on Monday; the first week starts at the chosen date');

  -- a cleaning charge kept from a deposit is earned income, not cash
  r := public.finance_range(P, private.today_at(P), private.today_at(P), 'day');
  perform test.ok(coalesce((r->'totals'->>'other_income')::numeric, 0) >= 300 and coalesce((r->'totals'->>'cash_other')::numeric, 0) = 0,
    'deposit charge = other income, but not counted as cash again');

  perform test.ok(test.err(format('select public.finance_range(%L, %L, %L, %L)', P, '2026-12-31', '2026-12-01', 'day')) like '%invalid date range%', 'end before start is refused');
  perform test.ok(test.err(format('select public.finance_range(%L, %L, %L, %L)', P, '2025-01-01', '2026-12-31', 'day')) like '%too many days%', 'more than a year by day is refused');
  perform test.ok(test.err(format('select public.finance_range(%L, %L, %L, %L)', P, '2026-01-01', '2026-12-31', 'hour')) like '%invalid%', 'unknown grouping is refused');
end $$;

select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping
do $$ begin
  perform test.ok(test.err($q$select public.finance_range('20000000-0000-0000-0000-00000000000a', '2026-12-01', '2026-12-31', 'day')$q$) like '%forbidden%',
    'housekeeping cannot see the money report');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ begin
  perform test.ok(test.err($q$select public.finance_range('20000000-0000-0000-0000-00000000000a', '2026-12-01', '2026-12-31', 'day')$q$) like '%forbidden%',
    'another property cannot see this money report');
end $$;
reset role;
set role anon;
do $$ begin
  perform test.ok(test.err($q$select public.finance_range('20000000-0000-0000-0000-00000000000a', '2026-12-01', '2026-12-31', 'day')$q$) is not null,
    'not signed in: refused');
end $$;

reset role;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

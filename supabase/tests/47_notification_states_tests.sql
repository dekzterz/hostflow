-- Notification centre "read" / "done" states, checked on TEST data only.
-- Runs after 46_property_images_tests.sql in the same database.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');   -- owner of A

do $$
declare P uuid := '20000000-0000-0000-0000-00000000000a';
begin
  perform public.set_notification_state(P, array['meter:2026-12'], true, null);
  perform test.ok((select read_at is not null and done_at is null from public.notification_states where property_id = P and key = 'meter:2026-12'),
    'reading an alert does not mark it done');
  perform public.set_notification_state(P, array['meter:2026-12'], false, null);
  perform test.ok((select read_at is null from public.notification_states where property_id = P and key = 'meter:2026-12'),
    'an alert can be marked unread again');
  perform public.set_notification_state(P, array['tm30:2026-12-21:1'], null, true);
  perform test.ok((select read_at is not null and done_at is not null from public.notification_states where property_id = P and key = 'tm30:2026-12-21:1'),
    'marking done also marks it read');
  perform public.set_notification_state(P, array['a:1','b:2'], true, null);
  perform test.ok((select count(*) from public.notification_states where property_id = P and key in ('a:1','b:2') and read_at is not null) = 2,
    'several alerts can be marked read at once');
  perform test.ok(test.err(format($q$select public.set_notification_state(%L, array['Bad Key!'], true, null)$q$, P)) like '%invalid notification%',
    'odd keys are refused');
  perform test.ok(test.err(format($q$select public.set_notification_state(%L, array[]::text[], true, null)$q$, P)) like '%invalid notification%',
    'an empty list is refused');
end $$;

-- housekeeping of the same property sees the shared "done", but has its own "read"
select test.as_user('00000000-0000-0000-0000-0000000000a3');
do $$
declare P uuid := '20000000-0000-0000-0000-00000000000a';
begin
  perform test.ok(exists (select 1 from public.notification_states where property_id = P and key = 'tm30:2026-12-21:1' and done_at is not null),
    'staff of the same property see that an alert is done');
  perform test.ok(not exists (select 1 from public.notification_states where property_id = P and key = 'meter:2026-12'
    and user_id = '00000000-0000-0000-0000-0000000000a3'), 'read state is kept per person');
  perform public.set_notification_state(P, array['tm30:2026-12-21:1'], null, false);
  perform test.ok(not exists (select 1 from public.notification_states where property_id = P and key = 'tm30:2026-12-21:1' and done_at is not null),
    'marking "not done" clears it for everyone');
end $$;

-- another property cannot read or write property A's states
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$
declare P uuid := '20000000-0000-0000-0000-00000000000a';
begin
  perform test.ok(not exists (select 1 from public.notification_states where property_id = P), 'another property sees none of the states');
  perform test.ok(test.err(format($q$select public.set_notification_state(%L, array['x:1'], true, null)$q$, P)) like '%forbidden%',
    'another property cannot change them');
  perform test.ok(test.err($q$insert into public.notification_states(property_id, key) values ('20000000-0000-0000-0000-00000000000a', 'x:2')$q$) <> '',
    'nobody can write the table directly');
end $$;
reset role;

select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

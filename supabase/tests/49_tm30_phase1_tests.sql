-- TM30 Manager Phase 1 (migration 0042), checked on TEST data only:
--   photo deletion, missing details, evidence before "reported", no duplicate people, issuing country.
-- Runs last, in the same database as the files before it.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

-- ---------- a booking with one foreign guest and one hand-added co-guest ----------
do $$ declare bk uuid; r jsonb; d date := private.today_at('20000000-0000-0000-0000-00000000000a'); begin
  bk := public.save_reservation('20000000-0000-0000-0000-00000000000a', jsonb_build_object('channel','direct',
          'room_id','30000000-0000-0000-0000-000000000103','check_in_date', d + 400, 'check_out_date', d + 402, 'adults', 2,
          'primary_guest', jsonb_build_object('full_name','Phase One','nationality','DEU')));
  perform test.put('p1_bk', bk::text);
  perform test.put('p1_g', (select guest_id::text from public.reservation_guests where reservation_id = bk and is_primary));
  perform public.add_co_guest(bk, 'Mina  TESTER', 'JPN');
  r := public.create_checkin_link('daily', bk, 3, 7);
  perform test.put('p1_tok', r->>'token');
end $$;

-- ---------- missing details ----------
do $$ declare bk uuid := test.get('p1_bk')::uuid; g uuid := test.get('p1_g')::uuid; x jsonb;
  d date := private.today_at('20000000-0000-0000-0000-00000000000a');
begin
  select e into x from jsonb_array_elements(public.tm30_people('20000000-0000-0000-0000-00000000000a', d)) e where e->>'guest_id' = g::text;
  perform test.ok(x->'missing' = '["first_name","last_name","gender","birth_date","passport_no","entry_date"]'::jsonb,
    'every missing detail is listed', x->>'missing');
  perform public.save_tm30_info(bk, g, jsonb_build_object('nationality','DEU','passport_no','C01X00T47','entry_date', d - 1, 'issuing_country','AUT'));
  perform test.ok((select status from public.tm30_status where guest_id = g) = 'waiting_info', 'passport + entry date alone are not "ready"');
  perform test.ok((select full_name from public.guests where id = g) = 'Phase One', 'saving only the passport leaves the name alone');
  perform test.ok(test.err(format('select public.save_tm30_info(%L, %L, %L)', bk, g, '{"birth_date":"2999-01-01"}')) like '%invalid date%', 'birth date in the future is refused');
  perform test.ok(test.err(format('select public.save_tm30_info(%L, %L, %L)', bk, g, '{"gender":"Z"}')) like '%gender%', 'unknown gender code is refused');
  perform public.save_tm30_info(bk, g, jsonb_build_object('first_name',' Anna ','middle_name','','last_name','','no_last_name','','gender','F','birth_date','1990-02-03',
    'nationality','DEU','entry_date', d - 1, 'issuing_country','AUT'));
  perform test.ok((select missing from public.tm30_status where guest_id = g) = array['last_name'], 'an empty last name is still missing');
  perform public.save_tm30_info(bk, g, jsonb_build_object('first_name','Anna','last_name','','no_last_name','1','gender','F','birth_date','1990-02-03',
    'nationality','DEU','entry_date', d - 1, 'issuing_country','AUT'));
  perform test.ok((select status from public.tm30_status where guest_id = g) = 'ready' and (select full_name from public.guests where id = g) = 'Anna',
    'a passport without a last name can be marked and becomes ready');
  perform public.save_tm30_info(bk, g, jsonb_build_object('first_name','Anna','last_name','Schmidt','no_last_name','1','gender','F','birth_date','1990-02-03',
    'nationality','DEU','entry_date', d - 1, 'issuing_country','AUT'));
  perform test.ok((select last_name = 'Schmidt' and not no_last_name and full_name = 'Anna Schmidt' from public.guests where id = g), 'typing a last name clears the "no last name" mark');
  perform test.ok(public.reveal_passport(g) = 'C01X00T47', 'the stored passport number is kept');
end $$;

-- ---------- evidence before "reported" ----------
do $$ declare bk uuid := test.get('p1_bk')::uuid; g uuid := test.get('p1_g')::uuid; ev text; begin
  ev := '20000000-0000-0000-0000-00000000000a/' || bk || '/' || g || '.png';
  perform test.ok(test.err(format('select public.confirm_tm30(%L, %L, %L, now(), null)', bk, g, 'REF-P1')) = 'evidence file is required', 'no evidence -> not reported');
  perform test.ok(test.err(format('select public.confirm_tm30(%L, %L, %L, now(), %L)', bk, g, 'REF-P1', '  ')) = 'evidence file is required', 'blank evidence -> not reported');
  perform test.ok((select status from public.tm30_status where guest_id = g) = 'ready', 'status stays "ready" after the refusal');
  perform public.confirm_tm30(bk, g, 'REF-P1', now(), ev);
  perform test.ok((select status from public.tm30_status where guest_id = g) = 'reported', 'reference + evidence -> reported');
  perform public.confirm_tm30(bk, g, 'REF-P1-FIX', now(), null);
  perform test.ok((select reference_no = 'REF-P1-FIX' and evidence_path = ev from public.tm30_reports where guest_id = g), 'correcting the reference keeps the evidence file');
  perform test.ok(test.err(format('select public.confirm_tm30_lease(%L, (select guest_id from public.lease_occupants where lease_id = %L limit 1), %L, now(), null)',
    test.get('lease2'), test.get('lease2'), 'REF-L')) = 'evidence file is required', 'monthly tenant: no evidence -> not reported');
end $$;

-- ---------- online check-in: same people are updated, not added twice ----------
reset role; set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$ begin
  perform test.ok(test.err(format('select public.checkin_submit(%L, %L)', test.get('p1_tok'),
    '{"house_rules_ok":true,"privacy_ok":true,"guests":[{"first_name":"A","last_name":"B","nationality":"DEU","gender":"F","birth_date":"1990-01-01","id_no":"C01X00T47","entry_date":"2026-12-01","issuing_country":"1"}]}'))
    like '%nationality_invalid%', 'a wrong issuing country code is refused');
  perform public.checkin_submit(test.get('p1_tok'), '{"lang":"en","house_rules_ok":true,"privacy_ok":true,"guests":[
     {"first_name":"Anna","last_name":"Schmidt","nationality":"DEU","gender":"F","birth_date":"1990-02-03","id_no":"C01X00T47","entry_date":"2026-12-01","photo_b64":"aGVsbG8=","photo_mime":"image/jpeg"},
     {"first_name":"Mina","last_name":"Tester","nationality":"JPN","gender":"F","birth_date":"1992-02-03","id_no":"TZ7654321","entry_date":"2026-12-01","issuing_country":"jpn"}]}');
end $$;
reset role; set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare bk uuid := test.get('p1_bk')::uuid; begin
  perform public.checkin_review((select s.id from public.checkin_submissions s join public.checkin_links l on l.id = s.link_id where l.reservation_id = bk and s.status = 'submitted'), true, null);
  perform test.ok((select count(*) from public.reservation_guests where reservation_id = bk) = 2, 'a co-guest added by hand is filled in, not added again',
    (select count(*)::text from public.reservation_guests where reservation_id = bk));
  perform test.ok((select issuing_country from public.guest_documents where guest_id = test.get('p1_g')::uuid) = 'AUT', 'a known issuing country is kept, not replaced by the nationality');
  perform test.ok((select gd.issuing_country from public.guest_documents gd join public.guests g on g.id = gd.guest_id where g.full_name = 'Mina Tester') = 'JPN', 'the issuing country from the form is stored');
end $$;

-- second form: people in the other order, Mina's passport number corrected, one namesake and one new person
reset role; set role anon;
select set_config('request.jwt.claim.sub', '', false);
do $$ begin
  perform public.checkin_submit(test.get('p1_tok'), '{"lang":"en","house_rules_ok":true,"privacy_ok":true,"guests":[
     {"first_name":"Mina","last_name":"Tester","nationality":"JPN","gender":"F","birth_date":"1992-02-03","id_no":"TZ7654322","entry_date":"2026-12-01"},
     {"first_name":"Anna","middle_name":"Maria","last_name":"Schmidt","nationality":"DEU","gender":"F","birth_date":"1990-02-03","id_no":"C01X00T47","entry_date":"2026-12-01"},
     {"first_name":"Anna","last_name":"Schmidt","nationality":"DEU","gender":"F","birth_date":"2015-06-07","id_no":"C99X00T99","entry_date":"2026-12-01"}]}');
end $$;
reset role; set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare bk uuid := test.get('p1_bk')::uuid; begin
  perform public.checkin_review((select s.id from public.checkin_submissions s join public.checkin_links l on l.id = s.link_id where l.reservation_id = bk and s.status = 'submitted'), true, null);
  perform test.ok((select count(*) from public.reservation_guests where reservation_id = bk) = 3, 'approving again adds only the new person',
    (select string_agg(g.full_name || ' ' || g.birth_date, ', ') from public.reservation_guests rg join public.guests g on g.id = rg.guest_id where rg.reservation_id = bk));
  perform test.ok((select guest_id from public.reservation_guests where reservation_id = bk and is_primary) = test.get('p1_g')::uuid
    and (select full_name from public.guests where id = test.get('p1_g')::uuid) = 'Anna Maria Schmidt', 'the main guest is still the same person, whatever the order of the form');
  perform test.ok((select count(*) from public.guests g join public.reservation_guests rg on rg.guest_id = g.id
                   where rg.reservation_id = bk and g.full_name = 'Mina Tester') = 1
    and (select passport_last4 from public.guest_documents gd join public.guests g on g.id = gd.guest_id where g.full_name = 'Mina Tester') = '4322', 'a corrected passport number updates the same person');
  perform test.ok((select gd.issuing_country is null from public.guest_documents gd join public.guests g on g.id = gd.guest_id where g.full_name = 'Mina Tester'),
    'a different passport does not inherit the old issuing country');
  perform test.ok((select status from public.tm30_status where guest_id = test.get('p1_g')::uuid) = 'reported', 'a person already reported stays reported');
end $$;

-- ---------- passport photos are deleted on time ----------
reset role;
do $$ declare pa uuid := '20000000-0000-0000-0000-00000000000a'; d date := private.today_at(pa); f uuid; begin
  select sg.doc_file_id into f from public.checkin_submission_guests sg join public.checkin_submissions s on s.id = sg.submission_id
    join public.checkin_links l on l.id = s.link_id where l.reservation_id = test.get('p1_bk')::uuid and sg.doc_file_id is not null;
  perform test.put('p1_photo', f::text);
  perform test.ok(private.file_due(f) = d + 402 + 60, 'an approved photo is kept until 60 days after check-out (rule of migration 0043)', private.file_due(f)::text);
  perform private.purge_id_photos_all();
  perform test.ok(exists (select 1 from public.secure_files where id = f), 'a photo that is not due is kept');
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc, purge_after) values (pa, 'slip', 'image/png', 1, '\x00', '\x00', d - 5);
  update public.reservations set check_in_date = d - 62, check_out_date = d - 60 where id = test.get('p1_bk')::uuid;   -- the stay ended 60 days ago
end $$;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a3');
do $$ begin
  perform test.ok(test.err($q$select public.purge_id_photos('20000000-0000-0000-0000-00000000000a')$q$) like '%forbidden%', 'housekeeping cannot delete photos');
  perform test.ok(test.err($q$select public.id_photo_status('20000000-0000-0000-0000-00000000000a')$q$) like '%forbidden%', 'housekeeping cannot see the photo status');
  perform test.ok(test.err($q$select private.purge_id_photos_all()$q$) like '%permission%', 'nobody signed in can run the all-properties job');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  perform test.ok(test.err($q$select public.purge_id_photos('20000000-0000-0000-0000-00000000000a')$q$) like '%forbidden%', 'the owner of another property cannot delete photos');
end $$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
do $$ declare f uuid := test.get('p1_photo')::uuid; n int; begin
  n := private.purge_id_photos_all();
  perform test.ok(n = 1 and not exists (select 1 from public.secure_files where id = f), 'the daily job deletes a photo on its delete date', n::text);
  perform test.ok(exists (select 1 from public.secure_files where kind = 'slip' and data_enc = '\x00'), 'other kinds of files are never touched by the job');
  perform test.ok((select count(*) from public.checkin_submission_guests where first_name = 'Anna' and birth_date = '1990-02-03') = 2, 'the typed details stay after the photo is gone');
  perform test.ok((select count(*) from public.audit_logs where action = 'purge_id_photos' and (after->>'deleted')::int = 1) = 1, 'the deletion is in the audit log');
end $$;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ declare j jsonb := public.id_photo_status('20000000-0000-0000-0000-00000000000a'); begin
  perform test.ok((j->>'overdue')::int = 0, 'no photo is past its delete date', j::text);
end $$;
reset role;
do $$ begin
  perform test.ok(not exists (select 1 from public.audit_logs where entity = 'guests' and after->>'full_name' in ('Anna Schmidt','Anna Maria Schmidt','Mina Tester') and after ? 'birth_date'),
    'birth dates are not copied into the audit log');
  perform test.ok(not exists (select 1 from public.audit_logs where coalesce(before::text,'') || coalesce(after::text,'') ~ 'C01X00T47|TZ765432'), 'passport numbers never appear in the audit log');
end $$;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

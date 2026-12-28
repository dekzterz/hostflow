-- Guest document files (migration 0043), checked on TEST data only: files per person per stay, one result for several people,
-- status words, search, history, permissions, retention and the audit trail.
reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

do $$ declare pa uuid := '20000000-0000-0000-0000-00000000000a'; d date := private.today_at('20000000-0000-0000-0000-00000000000a'); a uuid; b uuid; begin
  a := public.save_reservation(pa, jsonb_build_object('channel','airbnb','external_uid','HMTEST0043','room_id','30000000-0000-0000-0000-000000000103',
         'check_in_date', d + 500, 'check_out_date', d + 502, 'adults', 1, 'primary_guest', jsonb_build_object('full_name','File Alpha','nationality','DEU')));
  b := public.add_co_guest(a, 'File Beta', 'JPN');
  perform public.add_co_guest(a, 'File Thai', 'THA');
  perform public.add_co_guest(a, 'File Unknown', null);
  perform test.put('f_bk', a::text);
  perform test.put('f_a', (select guest_id::text from public.reservation_guests rg join public.guests g on g.id = rg.guest_id where rg.reservation_id = a and g.full_name = 'File Alpha'));
  perform test.put('f_b', (select guest_id::text from public.reservation_guests rg join public.guests g on g.id = rg.guest_id where rg.reservation_id = a and g.full_name = 'File Beta'));
  perform test.put('f_t', (select guest_id::text from public.reservation_guests rg join public.guests g on g.id = rg.guest_id where rg.reservation_id = a and g.full_name = 'File Thai'));
  perform test.put('f_u', (select guest_id::text from public.reservation_guests rg join public.guests g on g.id = rg.guest_id where rg.reservation_id = a and g.full_name = 'File Unknown'));
end $$;

reset role;
create or replace function test.fstat(k text) returns text language sql as
$$ select public.guest_doc_detail(test.get('f_bk')::uuid, test.get(k)::uuid)->>'doc_status' $$;
create or replace function test.att(people jsonb, extra jsonb default '{}') returns text language sql as
$$ select test.err(format('select public.tm30_attach(%L, %L)', '20000000-0000-0000-0000-00000000000a',
     jsonb_build_object('people', people, 'is_result', true, 'is_theirs', true, 'reported_at', now(), 'mime', 'image/png', 'b64', 'cmVzdWx0MQ==') || extra)) $$;
create or replace function test.who(k text, areas jsonb default '[]') returns jsonb language sql as
$$ select jsonb_build_object('stay', test.get('f_bk'), 'guest', test.get(k), 'areas', areas) $$;

set role authenticated;

-- ---------- status words ----------
do $$ begin
  perform test.ok(test.fstat('f_a') = 'wait_passport', 'foreign guest without a photo: waiting for the passport', test.fstat('f_a'));
  perform test.ok(test.fstat('f_t') = 'not_required', 'Thai guest: TM.30 not needed');
  perform test.ok(test.fstat('f_u') = 'review', 'unknown nationality: to check');
  perform test.ok(test.err(format('select public.guest_doc_add(%L,%L,''passport'',''image/png'',''cGFzczE='',null)', test.get('f_bk'), test.get('f_t'))) like '%Thai guests%', 'no passport photo is kept for a Thai guest');
  perform public.guest_doc_add(test.get('f_bk')::uuid, test.get('f_a')::uuid, 'passport', 'image/png', 'cGFzczE=', null);
  perform test.ok(test.fstat('f_a') = 'has_passport', 'photo added, not arrived yet: has passport');
  perform test.ok(test.fstat('f_b') = 'wait_passport', 'the other person in the same booking is not changed');
  perform public.save_tm30_info(test.get('f_bk')::uuid, test.get('f_a')::uuid, jsonb_build_object('first_name','File','last_name','Alpha','gender','F','birth_date','1990-01-01','nationality','DEU','passport_no','PPAAA1111','entry_date','2026-12-01'));
end $$;
reset role;
-- the stay starts now (test shortcut: other test bookings already use the room today)
set session_replication_role = replica;
update public.reservations set check_in_date = private.today_at(property_id), check_out_date = private.today_at(property_id) + 2, status = 'checked_in', actual_check_in_at = now() - interval '1 hour'
 where id = (select v::uuid from test.ctx where k = 'f_bk');
set session_replication_role = origin;
set role authenticated;
do $$ begin
  perform test.ok(test.fstat('f_a') = 'wait_report', 'arrived with full details: waiting for TM.30', test.fstat('f_a'));
end $$;

-- ---------- reported, waiting for the file ----------
do $$ declare s uuid := test.get('f_bk')::uuid; g uuid := test.get('f_a')::uuid; j jsonb; begin
  perform test.ok(test.err(format('select public.tm30_mark_reported(%L,%L,now() + interval ''1 day'',null)', s, g)) like '%future%', 'a reported time in the future is refused');
  perform test.ok(test.err(format('select public.tm30_mark_reported(%L,%L,now(),null)', s, test.get('f_t'))) like '%only a foreign guest%', 'a Thai guest cannot be marked');
  perform public.tm30_mark_reported(s, g, now(), null);
  perform test.ok(test.fstat('f_a') = 'wait_result', 'marked without a file: waiting for the file, not complete');
  perform test.ok((select status from public.tm30_status where reservation_id = s and guest_id = g) = 'awaiting_result', 'the TM.30 list does not call it reported');
  perform test.ok((select confirmed_at is null from public.tm30_reports where reservation_id = s and guest_id = g), 'no confirmation is stored without the file');
end $$;

-- ---------- attaching the official result ----------
do $$ declare s uuid := test.get('f_bk')::uuid; a uuid := test.get('f_a')::uuid; b uuid := test.get('f_b')::uuid; ja jsonb; jb jsonb; box1 jsonb := '[{"p":0,"x":0,"y":0.2,"w":1,"h":0.1}]'; box2 jsonb := '[{"p":0,"x":0,"y":0.4,"w":1,"h":0.1}]'; begin
  perform test.ok(test.att(jsonb_build_array(test.who('f_a')), '{"is_result":false}') like '%official result%', 'refused without confirming it is the official result');
  perform test.ok(test.att(jsonb_build_array(test.who('f_a')), '{"is_theirs":null}') like '%for these people%', 'refused without confirming whose it is');
  perform test.ok(test.att(jsonb_build_array(test.who('f_a')), '{"b64":""}') = 'evidence file is required', 'refused without a file');
  perform test.ok(test.att('[]') like '%at least one%', 'refused without a person');
  perform test.ok(test.att(jsonb_build_array(test.who('f_t'))) like '%only a foreign guest%', 'refused for a Thai guest');
  perform test.ok(test.att(jsonb_build_array(test.who('f_a'), test.who('f_b'))) like '%mark each person%', 'two people in one file: each must be marked');
  perform test.ok(test.att(jsonb_build_array(test.who('f_a', '[{"p":0,"x":0.9,"y":0,"w":0.5,"h":0.1}]'), test.who('f_b', box2))) = 'invalid area', 'an area outside the page is refused');
  perform test.ok(test.fstat('f_a') = 'wait_result' and not exists (select 1 from public.stay_documents where kind = 'tm30' and guest_id in (a, b)), 'nothing was saved by the refused tries');
  perform test.ok(test.att(jsonb_build_array(test.who('f_a', box1), test.who('f_b', box2)), '{"other_areas":[{"p":0,"x":0,"y":0.6,"w":1,"h":0.1}]}') is null, 'one file for two people is saved');
  ja := public.guest_doc_detail(s, a); jb := public.guest_doc_detail(s, b);
  perform test.ok(ja->>'doc_status' = 'complete', 'passport photo + result = complete', ja->>'doc_status');
  perform test.ok(jb->>'doc_status' = 'wait_passport', 'the second person still needs a passport photo', jb->>'doc_status');
  perform test.ok((select e->'mask' from jsonb_array_elements(ja->'docs') e where e->>'kind' = 'tm30') @> '[{"y":0.4},{"y":0.6}]' and not (select e->'mask' from jsonb_array_elements(ja->'docs') e where e->>'kind' = 'tm30') @> '[{"y":0.2}]',
    'person 1: the areas of person 2 and of strangers are covered, not their own', ja->>'docs');
  perform test.ok((select e->'mask' from jsonb_array_elements(jb->'docs') e where e->>'kind' = 'tm30') @> '[{"y":0.2},{"y":0.6}]', 'person 2: the areas of person 1 and of strangers are covered');
  perform test.ok((select count(distinct file_id) = 1 and count(*) = 2 from public.stay_documents where kind = 'tm30' and guest_id in (a, b)), 'the file is stored once');
  perform test.ok(ja->>'reference_no' is null and ja->>'operator' = 'owner', 'reference is optional; the operator is recorded', ja->>'operator');
  perform test.ok(not (ja::text like '%PPAAA1111%'), 'the page data never holds the full passport number');
end $$;

-- ---------- the same file cannot become proof for somebody else ----------
do $$ declare pa uuid := '20000000-0000-0000-0000-00000000000a'; d date := private.today_at('20000000-0000-0000-0000-00000000000a'); r uuid; g uuid; j jsonb; begin
  r := public.save_reservation(pa, jsonb_build_object('channel','direct','room_id','30000000-0000-0000-0000-000000000103',
         'check_in_date', d + 520, 'check_out_date', d + 521, 'adults', 1, 'primary_guest', jsonb_build_object('full_name','File Alpha','nationality','DEU')));
  g := (select guest_id from public.reservation_guests where reservation_id = r);
  perform test.put('f_bk2', r::text); perform test.put('f_a2', g::text);
  perform test.ok(test.att(jsonb_build_array(jsonb_build_object('stay', r, 'guest', g))) like '%already used%', 'a result used before is refused for another stay');
  perform public.save_tm30_info(r, g, jsonb_build_object('nationality','DEU','passport_no','PPAAA1111','entry_date', d));
  j := public.guest_doc_detail(r, g);
  perform test.ok(j->>'doc_status' = 'wait_passport' and jsonb_array_length(j->'other_stays') = 1 and j->'other_stays'->0->>'stay_id' = test.get('f_bk'),
    'a returning guest starts a new file and the earlier stay is listed as history', j->>'other_stays');
  perform test.ok(test.fstat('f_a') = 'complete', 'the earlier stay is unchanged');
  perform test.ok(test.att(jsonb_build_array(jsonb_build_object('stay', r, 'guest', g)), jsonb_build_object('b64', 'cmVzdWx0Mg==')) is null, 'a new result for the new stay is saved');
  perform test.ok(public.guest_doc_detail(r, g)->>'doc_status' = 'review', 'a report dated before check-in is flagged to check');
  perform public.save_tm30_info(test.get('f_bk')::uuid, test.get('f_a')::uuid, jsonb_build_object('nationality','DEU','passport_no','PPNEW2222','entry_date', d));
  perform test.ok(public.guest_doc_detail(test.get('f_bk')::uuid, test.get('f_a')::uuid)->'reported_as'->>'passport_last4' = '1111', 'a later passport change does not rewrite what was reported');
end $$;

-- ---------- search ----------
do $$ declare pa uuid := '20000000-0000-0000-0000-00000000000a'; d date := private.today_at('20000000-0000-0000-0000-00000000000a'); j jsonb; begin
  j := public.guest_docs_search(pa, '{"q":"file alpha"}');
  perform test.ok(jsonb_array_length(j->'rows') = 2, 'search by name finds both stays', jsonb_array_length(j->'rows')::text);
  j := public.guest_docs_search(pa, '{"q":"hmtest0043"}');
  perform test.ok(jsonb_array_length(j->'rows') = 4, 'search by booking code finds everyone in the booking', jsonb_array_length(j->'rows')::text);
  j := public.guest_docs_search(pa, jsonb_build_object('q','file','room','103','from', d + 515,'to', d + 530));
  perform test.ok(jsonb_array_length(j->'rows') = 1, 'search by room and dates');
  j := public.guest_docs_search(pa, '{"q":"file","status":"complete"}');
  perform test.ok(jsonb_array_length(j->'rows') = 1 and (j->'counts'->>'not_required')::int = 1, 'search by status; counts show every status', j->>'counts');
  perform test.ok(not exists (select 1 from jsonb_array_elements(public.guest_docs_search(pa, '{}')->'rows') e where e->>'nationality' = 'THA'), 'Thai guests stay out of the normal list');
end $$;

-- ---------- opening files, permissions, audit ----------
do $$ declare doc uuid; j jsonb; begin
  doc := (select id from public.stay_documents where guest_id = test.get('f_a')::uuid and kind = 'passport' and removed_at is null);
  perform test.put('f_doc', doc::text);
  j := public.guest_doc_open(doc, 'view');
  perform test.ok(j->>'data' = 'cGFzczE=', 'the file comes back unchanged');
  perform public.guest_doc_log(test.get('f_bk')::uuid, test.get('f_a')::uuid, 'download');
  perform test.ok((select count(*) from public.audit_logs where action = 'guest_doc_view' and entity_id = doc::text) = 1
              and (select count(*) from public.audit_logs where action = 'guest_pdf_download' and after->>'guest_id' = test.get('f_a')) = 1, 'viewing and downloading are in the audit log');
  perform test.ok(test.err('select data_enc from public.secure_files') like '%permission denied%', 'the file table cannot be read directly');
  perform test.ok(test.err('insert into public.stay_documents(property_id) values (null)') like '%permission denied%', 'the link table cannot be written directly');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a2');
do $$ begin
  perform test.ok(test.err(format('select public.guest_doc_open(%L,''view'')', test.get('f_doc'))) = 'not found', 'an admin without the TM.30 permission cannot open a file');
  perform test.ok(test.err('select public.guest_docs_search(''20000000-0000-0000-0000-00000000000a'', ''{}'')') = 'forbidden', '... or search');
  perform test.ok((select count(*) from public.stay_documents) = 0, '... or see that files exist');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000b1');
do $$ begin
  perform test.ok(test.err(format('select public.guest_doc_open(%L,''view'')', test.get('f_doc'))) = 'not found', 'the owner of another property cannot open a file');
  perform test.ok(test.err(format('select public.guest_doc_detail(%L,%L)', test.get('f_bk'), test.get('f_a'))) = 'not found', '... or the document page');
  perform test.ok(test.att(jsonb_build_array(test.who('f_a'))) = 'forbidden', '... or attach a result');
  perform test.ok(test.err('select public.set_doc_retention(''20000000-0000-0000-0000-00000000000a'', 1, 1)') = 'forbidden', '... or change how long files are kept');
end $$;
reset role; set role anon; select set_config('request.jwt.claim.sub', '', false);
do $$ begin
  perform test.ok(test.err(format('select public.guest_doc_open(%L,''view'')', test.get('f_doc'))) like '%permission denied%', 'without signing in nothing opens');
end $$;
reset role; set role authenticated;
-- an admin with only the TM.30 permission can attach, but not remove
reset role; update public.memberships set permissions = permissions || '{"tm30":true}' where user_id = '00000000-0000-0000-0000-0000000000a2'; set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a2');
do $$ begin
  perform test.ok(public.guest_doc_open(test.get('f_doc')::uuid, 'view')->>'mime' = 'image/png', 'an admin with the TM.30 permission can open files');
  perform test.ok(test.err(format('select public.guest_doc_remove(%L,''x'')', test.get('f_doc'))) = 'forbidden', '... but only the owner removes them');
end $$;
reset role; update public.memberships set permissions = permissions - 'tm30' where user_id = '00000000-0000-0000-0000-0000000000a2'; set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');

-- ---------- replacing and removing ----------
do $$ declare s uuid := test.get('f_bk')::uuid; a uuid := test.get('f_a')::uuid; b uuid := test.get('f_b')::uuid; old uuid; doc uuid; begin
  perform public.guest_doc_add(s, a, 'passport', 'image/png', 'cGFzczI=', null);
  perform test.ok((select count(*) from public.stay_documents where guest_id = a and kind = 'passport' and coalesce(reservation_id, lease_id) = s and removed_at is null) = 1, 'a new passport photo replaces the old one');
  doc := (select id from public.stay_documents where guest_id = a and kind = 'tm30' and reservation_id = s and removed_at is null);
  perform test.ok(test.err(format('select public.guest_doc_remove(%L,'' '')', doc)) like '%reason%', 'removing needs a reason');
  perform public.guest_doc_remove(doc, 'wrong person');
  perform test.ok(test.fstat('f_a') = 'wait_result', 'without its result the person is no longer "reported"', test.fstat('f_a'));
  perform test.ok((select confirmed_at is not null from public.tm30_reports where reservation_id = s and guest_id = b), 'the other person in the file keeps theirs');
end $$;
reset role;
do $$ begin
  perform test.ok(not exists (select 1 from public.secure_files where kind = 'id_photo' and extensions.pgp_sym_decrypt_bytea(data_enc, private.data_key()) = decode('cGFzczE=', 'base64')), 'the replaced passport photo is really deleted');
end $$;

-- ---------- retention ----------
do $$ declare pa uuid := '20000000-0000-0000-0000-00000000000a'; s uuid := test.get('f_bk')::uuid; a uuid := test.get('f_a')::uuid; b uuid := test.get('f_b')::uuid; d date := private.today_at('20000000-0000-0000-0000-00000000000a'); pf uuid; rf uuid; lf uuid; lg uuid; n int; begin
  pf := (select file_id from public.stay_documents where reservation_id = s and guest_id = a and kind = 'passport' and removed_at is null);
  rf := (select file_id from public.stay_documents where reservation_id = s and guest_id = b and kind = 'tm30' and removed_at is null);
  perform test.ok(private.file_due(pf) = d + 2 + 60 and private.file_due(rf) = d + 2 + 365, 'photo 60 days and result 365 days after check-out');
  -- a running lease has no delete date
  update public.guests set nationality = 'DEU' where id = (select guest_id from public.lease_occupants o join public.leases l on l.id = o.lease_id where l.property_id = pa and l.status = 'active' limit 1) returning id into lg;
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc) values (pa, 'id_photo', 'image/png', 1, '\x01', '\x00') returning id into lf;
  insert into public.stay_documents(property_id, lease_id, guest_id, kind, file_id)
    select pa, l.id, lg, 'passport', lf from public.leases l join public.lease_occupants o on o.lease_id = l.id where o.guest_id = lg and l.status = 'active' limit 1;
  perform test.ok(private.file_due(lf) is null, 'a tenant who still lives here keeps the photo');
  perform set_config('session_replication_role', 'replica', true);
  update public.reservations set check_in_date = d - 70, check_out_date = d - 60 where id = s;
  perform set_config('session_replication_role', 'origin', true);
  n := private.purge_id_photos_all();
  perform test.ok(not exists (select 1 from public.secure_files where id = pf) and exists (select 1 from public.secure_files where id = rf) and exists (select 1 from public.secure_files where id = lf),
    '60 days after check-out only the passport photo goes', n::text);
  perform test.ok((select purged_at is not null and file_id is null from public.stay_documents where reservation_id = s and guest_id = a and kind = 'passport' and removed_at is null), 'the record that a photo was there stays');
  update public.properties set tm30_file_days = 30 where id = pa;
  perform private.purge_id_photos_all();
  perform test.ok(not exists (select 1 from public.secure_files where id = rf), 'the result file follows its own setting');
  update public.properties set tm30_file_days = 365 where id = pa;
  delete from public.stay_documents where file_id = lf; delete from public.secure_files where id = lf;
  perform test.ok(not exists (select 1 from public.audit_logs where coalesce(before::text,'') || coalesce(after::text,'') ~ 'PPAAA1111|PPNEW2222|cGFzc'), 'no passport number or file content in the audit log');
end $$;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

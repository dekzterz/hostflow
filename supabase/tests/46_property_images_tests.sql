-- Property pictures (logo, cover, room photos), checked on TEST data only.
-- Runs after 45_building_electric_tests.sql in the same database.

reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');   -- owner

do $$
declare P uuid := '20000000-0000-0000-0000-00000000000a'; R uuid := '31000000-0000-0000-0000-000000000911';
        png text := 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
        a uuid; b uuid; f1 uuid; f2 uuid; g jsonb;
begin
  a := public.set_property_image(P, 'logo', null, 'image/png', png);
  select file_id into f1 from public.property_images where id = a;
  perform test.ok(f1 is not null, 'owner can upload a logo');
  g := public.file_get(f1);
  perform test.ok(g->>'kind' = 'brand_image' and g->>'mime' = 'image/png' and replace(g->>'data', E'\n', '') = png, 'the picture comes back unchanged');
  b := public.set_property_image(P, 'logo', null, 'image/png', png);
  select file_id into f2 from public.property_images where id = b;
  perform test.ok((select count(*) from public.property_images where property_id = P and slot = 'logo') = 1 and f2 <> f1,
    'replacing the logo keeps one logo');
  perform test.ok(test.err(format($q$select public.file_get(%L)$q$, f1)) like '%not found%', 'the old file is deleted when replaced');
  perform public.set_property_image(P, 'logo_en', null, 'image/png', png);
  perform test.ok((select count(*) from public.property_images where property_id = P and slot in ('logo','logo_en')) = 2, 'a Thai and an English logo live side by side');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'logo_en', %L, 'image/png', %L)$q$, P, R, png)) like '%invalid picture%', 'a logo cannot name a room');
  perform public.remove_property_image(P, 'logo_en', null);
  perform public.set_property_image(P, 'cover', null, 'image/jpeg', png);
  perform public.set_property_image(P, 'room', R, 'image/jpeg', png);
  perform test.ok((select count(*) from public.property_images where property_id = P) = 3, 'logo, cover and a room photo live side by side');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'room', null, 'image/png', %L)$q$, P, png)) like '%invalid picture%', 'a room photo must name a room');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'cover', %L, 'image/png', %L)$q$, P, R, png)) like '%invalid picture%', 'a cover cannot name a room');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'room', '30000000-0000-0000-0000-0000000000ff', 'image/png', %L)$q$, P, png)) like '%room not found%', 'a room of another property is refused');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'logo', null, 'application/pdf', %L)$q$, P, png)) like '%invalid file%', 'only pictures are accepted');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'logo', null, 'image/png', '')$q$, P)) like '%choose a picture%', 'an empty upload is refused');
  perform test.ok(not exists (select 1 from public.audit_logs where entity = 'secure_files' and action = 'read_file' and entity_id = f2::text),
    'viewing a building picture is not written to the audit log');
  perform test.ok(exists (select 1 from public.audit_logs where action = 'set_property_image'), 'uploading a picture is written to the audit log');
  perform public.remove_property_image(P, 'cover', null);
  perform test.ok(not exists (select 1 from public.property_images where property_id = P and slot = 'cover'), 'a picture can be removed');
end $$;

select test.as_user('00000000-0000-0000-0000-0000000000a3');   -- housekeeping
do $$ declare P uuid := '20000000-0000-0000-0000-00000000000a'; f uuid; begin
  select file_id into f from public.property_images where property_id = P and slot = 'logo';
  perform test.ok(f is not null and (public.file_get(f)->>'kind') = 'brand_image', 'housekeeping sees the pictures');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'logo', null, 'image/png', 'AA==')$q$, P)) like 'forbidden%', 'housekeeping cannot change pictures');
  perform test.ok(test.err(format($q$select public.remove_property_image(%L, 'logo', null)$q$, P)) like 'forbidden%', 'housekeeping cannot remove pictures');
end $$;

select test.as_user('00000000-0000-0000-0000-0000000000b1');   -- owner of another property
do $$ declare P uuid := '20000000-0000-0000-0000-00000000000a'; f uuid; begin
  reset role; select file_id into f from public.property_images where property_id = P and slot = 'logo'; set role authenticated;
  perform test.ok((select count(*) from public.property_images where property_id = P) = 0, 'another property sees no picture list');
  perform test.ok(test.err(format($q$select public.file_get(%L)$q$, f)) like 'forbidden%', 'another property cannot open the picture');
  perform test.ok(test.err(format($q$select public.set_property_image(%L, 'logo', null, 'image/png', 'AA==')$q$, P)) like 'forbidden%', 'another property cannot upload');
end $$;

reset role;
set role anon;
do $$ begin
  perform test.ok(test.err($q$select public.set_property_image('20000000-0000-0000-0000-00000000000a', 'logo', null, 'image/png', 'AA==')$q$) is not null, 'not signed in: refused');
end $$;
reset role;

select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

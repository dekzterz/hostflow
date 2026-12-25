-- The owner's bill message (reuses the fixtures of the earlier files).
reset role;
delete from test.results;
set role authenticated;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
update public.properties set bill_msg_th = 'ห้อง {ห้อง} ยอด {ยอด}' where id = '20000000-0000-0000-0000-00000000000a';
do $$ begin
  perform test.ok((select bill_msg_th from public.properties where id = '20000000-0000-0000-0000-00000000000a') = 'ห้อง {ห้อง} ยอด {ยอด}', 'the owner can save the bill message');
  perform test.ok(test.err($q$update public.properties set bill_msg_en = repeat('x', 2001) where id = '20000000-0000-0000-0000-00000000000a'$q$) is not null, 'a too long message is refused');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a3');
update public.properties set bill_msg_th = 'housekeeping' where id = '20000000-0000-0000-0000-00000000000a';
select test.as_user('00000000-0000-0000-0000-0000000000b1');
update public.properties set bill_msg_th = 'other property' where id = '20000000-0000-0000-0000-00000000000a';
do $$ begin
  perform test.ok(not exists (select 1 from public.properties where id = '20000000-0000-0000-0000-00000000000a'), 'another property cannot read it');
end $$;
select test.as_user('00000000-0000-0000-0000-0000000000a1');
do $$ begin
  perform test.ok((select bill_msg_th from public.properties where id = '20000000-0000-0000-0000-00000000000a') = 'ห้อง {ห้อง} ยอด {ยอด}', 'housekeeping and another property cannot change it');
end $$;
reset role;
select n, case when ok then 'PASS' else 'FAIL' end as result, name, detail from test.results order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from test.results;

-- แฟ้มเอกสารแขกต่างชาติ: passport photo + official TM.30 result, kept together per person per stay.
--   1. stay_documents links an encrypted file to one person in one stay (booking or lease). A new stay never touches an old one.
--   2. TM.30 results are stored encrypted in the database (so they are inside the encrypted backup), not in Storage.
--   3. One result file can cover several people; each person gets a list of areas to black out (the other people).
--   4. "Reported, waiting for the file" is its own state. "Reported" still needs the official result file.
--   5. How long files are kept is a setting, counted from check-out / move-out. The nightly job deletes them.
-- Additive: no guest, booking, lease or report already stored is deleted or rewritten by running this file.

-- ---------------------------------------------------------------------
-- 1. Settings, file kinds, table
-- ---------------------------------------------------------------------
alter table public.properties
  add column if not exists passport_photo_days int not null default 60 check (passport_photo_days between 1 and 365),
  add column if not exists tm30_file_days int not null default 365 check (tm30_file_days between 1 and 1825);

alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check
  check (kind in ('slip','id_photo','contract','meter_photo','brand_image','repair_photo','restricted_doc','tm30_result','guest_doc'));

create table public.stay_documents (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  reservation_id uuid,
  lease_id       uuid,
  guest_id       uuid not null,
  kind           text not null check (kind in ('passport','tm30','other')),
  file_id        uuid,                                   -- null after the file was deleted
  label          text check (length(label) <= 120),
  mask           jsonb not null default '[]'::jsonb,     -- areas that belong to other people: [{p,x,y,w,h}] page + fractions 0..1
  shared         boolean not null default false,         -- the file also covers other people
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  purged_at      timestamptz,                            -- deleted by the retention rule
  removed_at     timestamptz,                            -- replaced or removed by a person
  removed_by     uuid,
  removed_reason text,
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id),
  check (num_nonnulls(reservation_id, lease_id) = 1),
  check (jsonb_typeof(mask) = 'array')
);
create index on public.stay_documents (property_id, guest_id);
create index on public.stay_documents (file_id);
create unique index stay_documents_one_live on public.stay_documents (coalesce(reservation_id, lease_id), guest_id, kind)
  where removed_at is null and kind in ('passport','tm30');

alter table public.stay_documents enable row level security;
alter table public.stay_documents force row level security;
create policy sdoc_read on public.stay_documents for select to authenticated using (private.can(property_id, 'tm30'));
revoke all on public.stay_documents from anon, authenticated;
grant select on public.stay_documents to authenticated;
create trigger audit_stay_documents after insert or update or delete on public.stay_documents
  for each row execute function private.audit_row();

-- The reference number is optional now: some official results do not show one. The result file is what proves it.
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.tm30_reports'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) like '%reference_no%' loop
    execute format('alter table public.tm30_reports drop constraint %I', c);
  end loop;
end $$;
alter table public.tm30_reports add constraint tm30_confirmed_has_time check (confirmed_at is null or reported_at is not null);
-- what was reported, as it was at that time: a later stay with a new visa or passport must not change this record
alter table public.tm30_reports add column if not exists reported_as jsonb;

-- ---------------------------------------------------------------------
-- 2. Every stay of every person, past ones included
-- ---------------------------------------------------------------------
create or replace function private.guest_stays(p_property uuid)
returns table (kind text, stay_id uuid, reservation_id uuid, lease_id uuid, guest_id uuid, booking_ref text, channel text,
               room text, check_in date, check_out date, arrived_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select 'daily', r.id, r.id, null::uuid, rg.guest_id, r.external_uid, r.channel::text,
         (select string_agg(rm.code, ', ' order by rm.code) from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = r.id),
         r.check_in_date, r.check_out_date, r.actual_check_in_at
    from public.reservations r join public.reservation_guests rg on rg.reservation_id = r.id
   where r.property_id = p_property and r.status not in ('cancelled','no_show')
  union all
  select 'monthly', l.id, null, l.id, o.guest_id, l.lease_no, 'monthly', rm.code, l.start_date,
         case when l.status = 'ended' then coalesce(l.move_out_date, (l.ended_at at time zone 'Asia/Bangkok')::date, l.end_date)
              else coalesce(l.move_out_date, l.end_date) end, l.moved_in_at
    from public.leases l join public.lease_occupants o on o.lease_id = l.id join public.rooms rm on rm.id = l.room_id
   where l.property_id = p_property and l.status in ('active','notice','ended')
$$;

-- One word per person per stay. Thai people need no TM.30. Nothing here ever turns into "reported" by itself:
-- p_confirmed is set only by a person who attached the official result.
create or replace function private.doc_status(p_nationality text, p_check_in date, p_arrived timestamptz, p_tm30 text, p_passport boolean,
                                              p_reported timestamptz, p_confirmed boolean, p_has_result boolean, p_pending boolean)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_nationality = 'THA' then 'not_required'
    when p_nationality is null or p_pending
      or (p_reported is not null and (p_reported at time zone 'Asia/Bangkok')::date
            < least(p_check_in, coalesce((p_arrived at time zone 'Asia/Bangkok')::date, p_check_in))) then 'review'
    when p_reported is not null and not (p_confirmed and p_has_result) then 'wait_result'
    when not p_passport then 'wait_passport'
    when p_reported is not null then 'complete'
    when p_arrived is not null and p_tm30 in ('ready','overdue') then 'wait_report'
    else 'has_passport' end
$$;

create or replace function private.guest_doc_rows(p_property uuid)
returns table (kind text, stay_id uuid, guest_id uuid, booking_ref text, channel text, room text, check_in date, check_out date,
               arrived_at timestamptz, due_at timestamptz, full_name text, nationality text, passport_last4 text, missing text[],
               has_passport boolean, has_result boolean, reported_at timestamptz, reference_no text, confirmed_at timestamptz,
               operator uuid, evidence_path text, pending boolean, doc_status text)
language sql stable security definer set search_path = '' as $$
  select x.kind, x.stay_id, x.guest_id, x.booking_ref, x.channel, x.room, x.check_in, x.check_out, x.arrived_at, x.arrived_at + interval '24 hours',
         coalesce(t.reported_as->>'full_name', g.full_name), g.nationality::text, coalesce(t.reported_as->>'passport_last4', d.passport_last4), m.missing,
         f.pass, f.res or t.evidence_path is not null, t.reported_at, t.reference_no, t.confirmed_at, t.confirmed_by, t.evidence_path, s.pending,
         private.doc_status(g.nationality::text, x.check_in, x.arrived_at,
           case when x.arrived_at is not null and now() > x.arrived_at + interval '24 hours' then 'overdue'
                when cardinality(m.missing) > 0 then 'waiting_info' else 'ready' end,
           f.pass, t.reported_at, t.confirmed_at is not null, f.res or t.evidence_path is not null, s.pending)
    from private.guest_stays(p_property) x
    join public.guests g on g.id = x.guest_id
    left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
    left join public.tm30_reports t on t.guest_id = g.id and (t.reservation_id = x.reservation_id or t.lease_id = x.lease_id)
    cross join lateral (select private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date) as missing) m
    cross join lateral (select coalesce(bool_or(sd.kind = 'passport'), false) as pass, coalesce(bool_or(sd.kind = 'tm30'), false) as res
                          from public.stay_documents sd
                         where sd.guest_id = g.id and coalesce(sd.reservation_id, sd.lease_id) = x.stay_id and sd.removed_at is null) f
    cross join lateral (select exists (select 1 from public.checkin_submissions cs join public.checkin_links cl on cl.id = cs.link_id
                                        where cs.status = 'submitted' and coalesce(cl.reservation_id, cl.lease_id) = x.stay_id) as pending) s
$$;

create or replace function private.user_label(p_property uuid, p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select a.display_name from public.login_accounts a where a.user_id = p_user and a.property_id = p_property),
                  (select m.role::text from public.memberships m where m.user_id = p_user and m.property_id = p_property))
$$;

-- p: {q, room, from, to, status}. q = name or booking code. Thai people are left out unless asked for by status or by q.
create or replace function public.guest_docs_search(p_property uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare term text := lower(nullif(btrim(p->>'q'), '')); rm text := nullif(btrim(p->>'room'), ''); st text := nullif(p->>'status', ''); a date; b date; res jsonb;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin a := nullif(p->>'from', '')::date; b := nullif(p->>'to', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  with hit as (
    select r.* from private.guest_doc_rows(p_property) r
     where (term is null or position(term in lower(r.full_name)) > 0 or position(term in lower(coalesce(r.booking_ref, ''))) > 0)
       and (rm is null or rm = any (string_to_array(r.room, ', ')))
       and (b is null or r.check_in <= b) and (a is null or coalesce(r.check_out, 'infinity'::date) >= a)
  ), pick as (
    select * from hit where case when st is not null then doc_status = st else doc_status <> 'not_required' or term is not null end
     order by check_in desc, room, full_name limit 300
  )
  select jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(doc_status, n) from (select doc_status, count(*) n from hit group by 1) c), '{}'::jsonb),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'stay_id', stay_id, 'guest_id', guest_id, 'booking_ref', booking_ref, 'channel', channel,
        'room', room, 'check_in', check_in, 'check_out', check_out, 'arrived_at', arrived_at, 'due_at', due_at, 'full_name', full_name, 'nationality', nationality,
        'passport_last4', passport_last4, 'has_passport', has_passport, 'has_result', has_result, 'reported_at', reported_at,
        'reference_no', reference_no, 'doc_status', doc_status) order by check_in desc, room, full_name) from pick), '[]'::jsonb)) into res;
  return res;
end $$;

-- Everything the document page of one person in one stay needs. Never contains a file or a full passport number.
create or replace function public.guest_doc_detail(p_stay uuid, p_guest uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare prop uuid; r record; g record; d record; num text;
begin
  select property_id into prop from public.guests where id = p_guest;
  if prop is null or not private.can(prop, 'tm30') then raise exception 'not found' using errcode = 'P0002'; end if;
  select * into r from private.guest_doc_rows(prop) x where x.stay_id = p_stay and x.guest_id = p_guest;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  select * into g from public.guests where id = p_guest;
  select * into d from public.guest_documents where guest_id = p_guest and doc_type = 'passport';
  num := private.dec(d.passport_no_enc);
  return jsonb_build_object(
    'kind', r.kind, 'stay_id', r.stay_id, 'guest_id', r.guest_id, 'booking_ref', r.booking_ref, 'channel', r.channel, 'room', r.room,
    'check_in', r.check_in, 'check_out', r.check_out, 'arrived_at', r.arrived_at, 'due_at', r.due_at, 'full_name', r.full_name,
    'first_name', g.first_name, 'middle_name', g.middle_name, 'last_name', g.last_name, 'no_last_name', g.no_last_name, 'gender', g.gender,
    'birth_date', g.birth_date, 'nationality', g.nationality, 'missing', to_jsonb(r.missing), 'passport_last4', d.passport_last4,
    'issuing_country', d.issuing_country, 'visa_type', d.visa_type, 'entry_date', d.entry_date, 'point_of_entry', d.point_of_entry,
    'arrival_card_no', d.arrival_card_no, 'stay_permitted_until', d.stay_permitted_until,
    'reference_no', r.reference_no, 'reported_at', r.reported_at, 'confirmed_at', r.confirmed_at, 'evidence_path', r.evidence_path,
    'operator', private.user_label(prop, r.operator), 'pending', r.pending, 'doc_status', r.doc_status,
    'reported_as', (select t.reported_as from public.tm30_reports t where t.guest_id = p_guest and coalesce(t.reservation_id, t.lease_id) = p_stay),
    'status', case when r.nationality is null then 'need_nationality' when r.confirmed_at is not null then 'reported'
                   when r.reported_at is not null then 'awaiting_result'
                   when r.arrived_at is not null and now() > r.due_at then 'overdue'
                   when cardinality(r.missing) > 0 then 'waiting_info' else 'ready' end,
    'docs', coalesce((select jsonb_agg(jsonb_build_object('id', sd.id, 'kind', sd.kind, 'label', sd.label, 'has_file', sd.file_id is not null, 'mime', f.mime,
                 'mask', sd.mask, 'shared', sd.shared, 'created_at', sd.created_at, 'by', private.user_label(prop, sd.created_by),
                 'purged_at', sd.purged_at, 'delete_on', private.file_due(sd.file_id)) order by sd.created_at)
               from public.stay_documents sd left join public.secure_files f on f.id = sd.file_id
              where sd.guest_id = p_guest and coalesce(sd.reservation_id, sd.lease_id) = p_stay and sd.removed_at is null), '[]'::jsonb),
    -- the same person's other stays: the same guest record, or the same passport number
    'other_stays', coalesce((select jsonb_agg(jsonb_build_object('stay_id', o.stay_id, 'guest_id', o.guest_id, 'room', o.room, 'check_in', o.check_in,
                 'check_out', o.check_out, 'doc_status', o.doc_status) order by o.check_in desc)
               from private.guest_doc_rows(prop) o left join public.guest_documents od on od.guest_id = o.guest_id and od.doc_type = 'passport'
              where o.stay_id <> p_stay and (o.guest_id = p_guest
                 or (num is not null and od.passport_last4 = d.passport_last4 and private.dec(od.passport_no_enc) = num))), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 3. How long files are kept
-- ---------------------------------------------------------------------
-- The day a file may be deleted. A file linked to stays: the last check-out + the days in Settings; a lease still running: no date.
-- A photo not linked to a stay (not approved yet, or refused): its own date, 60 days after it was sent.
create or replace function private.file_due(p_file uuid)
returns date language sql stable security definer set search_path = '' as $$
  select case when x.n = 0 then f.purge_after when x.open then null
              else x.last_out + case when f.kind = 'tm30_result' then p.tm30_file_days else p.passport_photo_days end end
    from public.secure_files f join public.properties p on p.id = f.property_id
    cross join lateral (
      select count(*) as n, coalesce(bool_or(l.id is not null and l.status in ('draft','active','notice')), false) as open,
             max(coalesce(r.check_out_date, l.move_out_date, (l.ended_at at time zone 'Asia/Bangkok')::date, l.end_date, (sd.created_at at time zone 'Asia/Bangkok')::date)) as last_out
        from public.stay_documents sd left join public.reservations r on r.id = sd.reservation_id left join public.leases l on l.id = sd.lease_id
       where sd.file_id = f.id) x
   where f.id = p_file
$$;

-- same name as before: the nightly job 'hostflow-purge-id-photos' keeps calling it
create or replace function private.purge_id_photos(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare dead uuid[]; n int;
begin
  select coalesce(array_agg(id), '{}') into dead from public.secure_files
   where property_id = p_property and kind in ('id_photo','tm30_result','guest_doc') and private.file_due(id) <= private.today_at(p_property);
  if cardinality(dead) = 0 then return 0; end if;
  update public.checkin_submission_guests set doc_file_id = null where doc_file_id = any (dead);
  update public.stay_documents set file_id = null, purged_at = now() where file_id = any (dead);
  delete from public.secure_files where id = any (dead);
  get diagnostics n = row_count;
  perform private.audit(p_property, 'purge_id_photos', 'secure_files', null, null, jsonb_build_object('deleted', n));
  return n;
end $$;

create or replace function public.id_photo_status(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r record; job boolean := false; today date;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  today := private.today_at(p_property);
  select count(*) filter (where kind = 'id_photo') as total, count(*) filter (where kind = 'tm30_result') as results,
         count(*) filter (where due < today) as overdue, min(due) as next_on
    into r from (select kind, private.file_due(id) as due from public.secure_files
                  where property_id = p_property and kind in ('id_photo','tm30_result','guest_doc')) f;
  if to_regclass('cron.job') is not null then
    execute $q$select exists (select 1 from cron.job where jobname = 'hostflow-purge-id-photos' and active)$q$ into job;
  end if;
  return (select jsonb_build_object('total', r.total, 'results', r.results, 'overdue', r.overdue, 'next_on', r.next_on, 'auto', job,
                                    'photo_days', p.passport_photo_days, 'result_days', p.tm30_file_days)
            from public.properties p where p.id = p_property);
end $$;

create or replace function public.set_doc_retention(p_property uuid, p_photo int, p_result int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_photo is null or p_result is null or p_photo not between 1 and 365 or p_result not between 1 and 1825 then
    raise exception 'invalid number' using errcode = 'P0001'; end if;
  update public.properties set passport_photo_days = p_photo, tm30_file_days = p_result where id = p_property;
end $$;

-- ---------------------------------------------------------------------
-- 4. Adding, opening and removing files
-- ---------------------------------------------------------------------
create or replace function private.stay_of(p_stay uuid, p_guest uuid)
returns table (property_id uuid, reservation_id uuid, lease_id uuid)
language plpgsql stable security definer set search_path = '' as $$
begin
  return query
    select rg.property_id, rg.reservation_id, null::uuid from public.reservation_guests rg where rg.reservation_id = p_stay and rg.guest_id = p_guest
    union all select o.property_id, null::uuid, o.lease_id from public.lease_occupants o where o.lease_id = p_stay and o.guest_id = p_guest;
  if not found then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
end $$;

-- Deletes a file nobody uses any more.
create or replace function private.drop_unused_file(p_file uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_file is null or exists (select 1 from public.stay_documents where file_id = p_file) then return; end if;
  update public.checkin_submission_guests set doc_file_id = null where doc_file_id = p_file;
  delete from public.secure_files where id = p_file and kind in ('id_photo','tm30_result','guest_doc');
end $$;

-- A passport photo or another needed document, for one person in one stay. A new passport photo replaces the old one of THIS stay only.
create or replace function public.guest_doc_add(p_stay uuid, p_guest uuid, p_kind text, p_mime text, p_b64 text, p_label text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s record; fid uuid; old record; did uuid;
begin
  select * into s from private.stay_of(p_stay, p_guest);
  if not private.can(s.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('passport','other') then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if p_kind = 'other' and nullif(btrim(p_label), '') is null then raise exception 'please name the document' using errcode = 'P0001'; end if;
  if p_kind = 'passport' and exists (select 1 from public.guests where id = p_guest and nationality = 'THA') then
    raise exception 'Thai guests need no passport photo' using errcode = 'P0001'; end if;
  fid := private.store_file(s.property_id, case when p_kind = 'passport' then 'id_photo' else 'guest_doc' end, p_mime, p_b64, null);
  if fid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if p_kind = 'passport' then
    for old in select id, file_id from public.stay_documents
                where coalesce(reservation_id, lease_id) = p_stay and guest_id = p_guest and kind = 'passport' and removed_at is null for update loop
      update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = 'replaced', file_id = null where id = old.id;
      perform private.drop_unused_file(old.file_id);
    end loop;
  end if;
  insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id, label)
  values (s.property_id, s.reservation_id, s.lease_id, p_guest, p_kind, fid, left(nullif(btrim(p_label), ''), 120)) returning id into did;
  return did;
end $$;

create or replace function private.clean_areas(p jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare a jsonb; res jsonb := '[]'::jsonb; pg int; x numeric; y numeric; w numeric; h numeric;
begin
  if p is null or p = 'null'::jsonb then return res; end if;
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 40 then raise exception 'invalid area' using errcode = 'P0001'; end if;
  for a in select * from jsonb_array_elements(p) loop
    begin pg := (a->>'p')::int; x := (a->>'x')::numeric; y := (a->>'y')::numeric; w := (a->>'w')::numeric; h := (a->>'h')::numeric;
    exception when others then raise exception 'invalid area' using errcode = 'P0001'; end;
    if pg is null or x is null or y is null or w is null or h is null or pg not between 0 and 49 or x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > 1.001 or y + h > 1.001 then
      raise exception 'invalid area' using errcode = 'P0001'; end if;
    res := res || jsonb_build_object('p', pg, 'x', round(x, 4), 'y', round(y, 4), 'w', round(w, 4), 'h', round(h, 4));
  end loop;
  return res;
end $$;

create or replace function private.check_reported_at(p_at timestamptz)
returns void language plpgsql stable set search_path = '' as $$
begin
  if p_at is null or p_at > now() + interval '5 minutes' then raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
end $$;

-- What is written on the report, frozen at the time it is recorded.
create or replace function private.report_facts(p_guest uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('full_name', g.full_name, 'nationality', g.nationality, 'passport_last4', d.passport_last4,
           'issuing_country', d.issuing_country, 'visa_type', d.visa_type, 'entry_date', d.entry_date))
    from public.guests g left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport' where g.id = p_guest
$$;

-- "I have reported, the file comes later", or a correction of the time / reference. Never makes anything "reported" without the file.
create or replace function public.tm30_mark_reported(p_stay uuid, p_guest uuid, p_reported_at timestamptz, p_reference text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record; ref text := left(nullif(btrim(p_reference), ''), 100); tid uuid;
begin
  select * into s from private.stay_of(p_stay, p_guest);
  if not private.can(s.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.guests where id = p_guest and (nationality is null or nationality = 'THA')) then
    raise exception 'only a foreign guest needs TM.30' using errcode = 'P0001'; end if;
  perform private.check_reported_at(p_reported_at);
  select id into tid from public.tm30_reports where guest_id = p_guest and coalesce(reservation_id, lease_id) = p_stay for update;
  if tid is null then
    insert into public.tm30_reports(property_id, reservation_id, lease_id, guest_id, reported_at, reference_no, confirmed_by, reported_as)
    values (s.property_id, s.reservation_id, s.lease_id, p_guest, p_reported_at, ref, auth.uid(), private.report_facts(p_guest)) returning id into tid;
  else
    update public.tm30_reports set reported_at = p_reported_at, reference_no = ref, confirmed_by = auth.uid(),
           reported_as = coalesce(reported_as, private.report_facts(p_guest)) where id = tid;
  end if;
  perform private.audit(s.property_id, 'tm30_mark_reported', 'tm30_reports', tid::text, null,
    jsonb_build_object('reported_at', p_reported_at, 'reference_no', ref, 'guest_id', p_guest));
end $$;

-- Attach the official result to one or more people in one step.
-- p: {people: [{stay, guest, areas: [{p,x,y,w,h}]}], other_areas: [...], reported_at, reference, mime, b64, is_result: true, is_theirs: true}
-- areas = where this person's own details are; everyone else's areas are blacked out in this person's PDF.
create or replace function public.tm30_attach(p_property uuid, p jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare e jsonb; s record; fid uuid; at timestamptz; ref text := left(nullif(btrim(p->>'reference'), ''), 100); n int; others jsonb; own jsonb;
        hide jsonb; i int; j int; sh boolean; tid uuid; digest bytea; gid uuid; sid uuid; keys text[] := '{}';
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p->'people') is distinct from 'array' or jsonb_array_length(p->'people') not between 1 and 30 then
    raise exception 'please choose at least one person' using errcode = 'P0001'; end if;
  if p->>'is_result' is distinct from 'true' then raise exception 'please confirm this is the official result' using errcode = 'P0001'; end if;
  if p->>'is_theirs' is distinct from 'true' then raise exception 'please confirm the file is for these people' using errcode = 'P0001'; end if;
  begin at := (p->>'reported_at')::timestamptz; exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  perform private.check_reported_at(at);
  n := jsonb_array_length(p->'people');
  others := private.clean_areas(p->'other_areas');
  sh := n > 1 or jsonb_array_length(others) > 0;

  for e in select * from jsonb_array_elements(p->'people') loop
    sid := private.try_uuid(e->>'stay'); gid := private.try_uuid(e->>'guest');
    select * into s from private.stay_of(sid, gid);
    if s.property_id <> p_property then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
    if exists (select 1 from public.guests where id = gid and (nationality is null or nationality = 'THA')) then
      raise exception 'only a foreign guest needs TM.30' using errcode = 'P0001'; end if;
    if sh and jsonb_array_length(private.clean_areas(e->'areas')) = 0 then
      raise exception 'please mark each person in the file' using errcode = 'P0001'; end if;
    if (sid::text || gid::text) = any (keys) then raise exception 'please choose at least one person' using errcode = 'P0001'; end if;
    keys := keys || (sid::text || gid::text);
  end loop;

  begin digest := extensions.digest(decode(p->>'b64', 'base64'), 'sha256'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  -- the same file cannot quietly become the proof for somebody else, or for another stay
  perform pg_advisory_xact_lock(hashtext('tm30_attach' || p_property::text));
  if exists (select 1 from public.stay_documents sd join public.secure_files f on f.id = sd.file_id
              where f.property_id = p_property and f.sha256 = digest and sd.removed_at is null and sd.kind = 'tm30'
                and (coalesce(sd.reservation_id, sd.lease_id)::text || sd.guest_id::text) <> all (keys)) then
    raise exception 'this result is already used for someone else' using errcode = 'P0001'; end if;
  fid := private.store_file(p_property, 'tm30_result', p->>'mime', p->>'b64', null);
  if fid is null then raise exception 'evidence file is required' using errcode = 'P0001'; end if;

  for i in 0 .. n - 1 loop
    e := p->'people'->i; sid := (e->>'stay')::uuid; gid := (e->>'guest')::uuid;
    select * into s from private.stay_of(sid, gid);
    hide := others;
    for j in 0 .. n - 1 loop
      if j <> i then own := private.clean_areas(p->'people'->j->'areas'); hide := hide || own; end if;
    end loop;
    update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = 'replaced'
     where coalesce(reservation_id, lease_id) = sid and guest_id = gid and kind = 'tm30' and removed_at is null;
    insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id, mask, shared)
    values (p_property, s.reservation_id, s.lease_id, gid, 'tm30', fid, hide, sh);
    select id into tid from public.tm30_reports where guest_id = gid and coalesce(reservation_id, lease_id) = sid for update;
    if tid is null then
      insert into public.tm30_reports(property_id, reservation_id, lease_id, guest_id, reported_at, reference_no, confirmed_by, confirmed_at, reported_as)
      values (p_property, s.reservation_id, s.lease_id, gid, at, ref, auth.uid(), now(), private.report_facts(gid)) returning id into tid;
    else
      update public.tm30_reports set reported_at = at, reference_no = coalesce(ref, reference_no), confirmed_by = auth.uid(), confirmed_at = now(),
             reported_as = private.report_facts(gid) where id = tid;
    end if;
    perform private.audit(p_property, 'confirm_tm30', 'tm30_reports', tid::text, null,
      jsonb_build_object('reported_at', at, 'reference_no', ref, 'guest_id', gid, 'people_in_file', n));
  end loop;
  return n;
end $$;

-- Owner removes a wrong file. A removed TM.30 result takes the "reported" mark away again.
create or replace function public.guest_doc_remove(p_doc uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare d record;
begin
  select * into d from public.stay_documents where id = p_doc for update;
  if not found or not private.can(d.property_id, 'tm30') then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if d.removed_at is not null then raise exception 'not found' using errcode = 'P0002'; end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = left(btrim(p_reason), 200), file_id = null where id = d.id;
  if d.kind = 'tm30' then
    update public.tm30_reports set confirmed_at = null
     where guest_id = d.guest_id and coalesce(reservation_id, lease_id) = coalesce(d.reservation_id, d.lease_id);
  end if;
  perform private.drop_unused_file(d.file_id);
end $$;

-- The file itself, for people with the TM.30 permission. Every opening is logged with who, whose and why.
create or replace function public.guest_doc_open(p_doc uuid, p_purpose text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d record; f record;
begin
  select * into d from public.stay_documents where id = p_doc;
  if not found or not private.can(d.property_id, 'tm30') then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_purpose is null or p_purpose not in ('view','pdf') then raise exception 'invalid' using errcode = 'P0001'; end if;
  select * into f from public.secure_files where id = d.file_id;
  if not found then raise exception 'the file was already deleted' using errcode = 'P0001'; end if;
  perform private.audit(d.property_id, 'guest_doc_' || p_purpose, 'stay_documents', d.id::text, null,
    jsonb_build_object('kind', d.kind, 'guest_id', d.guest_id, 'stay_id', coalesce(d.reservation_id, d.lease_id)));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- The combined PDF is made on the user's own device and never stored here; this records that it was saved or printed.
create or replace function public.guest_doc_log(p_stay uuid, p_guest uuid, p_what text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select * into s from private.stay_of(p_stay, p_guest);
  if not private.can(s.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_what is null or p_what not in ('open','download','print') then raise exception 'invalid' using errcode = 'P0001'; end if;
  perform private.audit(s.property_id, 'guest_pdf_' || p_what, 'stay_documents', null, null, jsonb_build_object('guest_id', p_guest, 'stay_id', p_stay));
end $$;

-- ---------------------------------------------------------------------
-- 5. Online check-in: the passport photo goes into the person's file when the owner approves
-- ---------------------------------------------------------------------
create or replace function private.link_checkin_photo()
returns trigger language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select cl.reservation_id, cl.lease_id into l from public.checkin_submissions cs join public.checkin_links cl on cl.id = cs.link_id where cs.id = new.submission_id;
  update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = 'replaced'
   where coalesce(reservation_id, lease_id) = coalesce(l.reservation_id, l.lease_id) and guest_id = new.guest_id and kind = 'passport' and removed_at is null;
  insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id)
  values (new.property_id, l.reservation_id, l.lease_id, new.guest_id, 'passport', new.doc_file_id);
  update public.secure_files set purge_after = null where id = new.doc_file_id;
  return new;
end $$;
drop trigger if exists link_checkin_photo on public.checkin_submission_guests;
create trigger link_checkin_photo after update of guest_id on public.checkin_submission_guests
  for each row when (old.guest_id is null and new.guest_id is not null and new.doc_file_id is not null and new.id_kind = 'passport')
  execute function private.link_checkin_photo();

-- photos approved before this file existed
insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id, created_by, created_at)
select distinct on (coalesce(cl.reservation_id, cl.lease_id), g.guest_id)
       g.property_id, cl.reservation_id, cl.lease_id, g.guest_id, 'passport', g.doc_file_id, cs.reviewed_by, cs.submitted_at
  from public.checkin_submission_guests g join public.checkin_submissions cs on cs.id = g.submission_id join public.checkin_links cl on cl.id = cs.link_id
 where g.guest_id is not null and g.doc_file_id is not null and g.id_kind = 'passport' and cs.status = 'approved'
 order by coalesce(cl.reservation_id, cl.lease_id), g.guest_id, cs.submitted_at desc;
update public.secure_files set purge_after = null where id in (select file_id from public.stay_documents);

-- ---------------------------------------------------------------------
-- 6. The TM.30 page: "reported, waiting for the file" is not "to report" and not "reported"
-- ---------------------------------------------------------------------
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when t.reported_at is not null then 'awaiting_result'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when cardinality(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)) > 0 then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id,
       private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date) as missing
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA')
union all
select g.property_id, null::uuid, g.id, t.id, l.moved_in_at, (l.moved_in_at + interval '24 hours'),
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when t.reported_at is not null then 'awaiting_result'
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when cardinality(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)) > 0 then 'waiting_info'
         else 'ready'
       end,
       l.id,
       private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

-- guests read how long their photo is kept on the check-in page
create or replace function public.checkin_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; v jsonb; ci date; co date; room text;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions;
  if not found then return jsonb_build_object('ok', false); end if;
  update public.checkin_links set opened_at = coalesce(opened_at, now()) where id = l.id;
  if l.reservation_id is not null then
    select r.check_in_date, r.check_out_date, (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = r.id)
      into ci, co, room from public.reservations r where r.id = l.reservation_id;
  else
    select ls.start_date, coalesce(ls.move_out_date, ls.end_date), rm.code into ci, co, room
      from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id;
  end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'expected_guests', l.expected_guests,
           'kind', case when l.lease_id is null then 'daily' else 'monthly' end,
           'room', room, 'check_in', ci, 'check_out', co,
           'check_in_time', to_char(p.check_in_time, 'HH24:MI'), 'check_out_time', to_char(p.check_out_time, 'HH24:MI'),
           'house_rules_th', p.house_rules_th, 'house_rules_en', p.house_rules_en,
           'guide_th', p.guest_guide_th, 'guide_en', p.guest_guide_en,
           'photo_days', p.passport_photo_days, 'result_days', p.tm30_file_days,
           'already_sent', l.submissions)
    into v from public.properties p where p.id = l.property_id;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- 7. Who may call what
-- ---------------------------------------------------------------------
revoke all on function private.guest_stays(uuid), private.guest_doc_rows(uuid), private.user_label(uuid, uuid), private.file_due(uuid),
  private.purge_id_photos(uuid), private.stay_of(uuid, uuid), private.drop_unused_file(uuid), private.clean_areas(jsonb),
  private.check_reported_at(timestamptz), private.report_facts(uuid), private.link_checkin_photo(),
  private.doc_status(text, date, timestamptz, text, boolean, timestamptz, boolean, boolean, boolean) from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['public.guest_docs_search(uuid, jsonb)','public.guest_doc_detail(uuid, uuid)','public.set_doc_retention(uuid, int, int)',
    'public.guest_doc_add(uuid, uuid, text, text, text, text)','public.tm30_mark_reported(uuid, uuid, timestamptz, text)','public.tm30_attach(uuid, jsonb)',
    'public.guest_doc_remove(uuid, text)','public.guest_doc_open(uuid, text)','public.guest_doc_log(uuid, uuid, text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

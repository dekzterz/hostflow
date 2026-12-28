-- =====================================================================
-- HostFlow · TM30 Manager, Phase 1 (approved by the owner 2026-12-28)
--   1. Passport photos are really deleted when their delete date comes (daily job, was never scheduled)
--   2. "Ready to report" checks every detail the TM.30 form needs, and says which ones are missing
--   3. A person counts as reported only with an evidence file, not only a reference number
--   4. Approving a check-in again updates the same people instead of adding them twice
--   5. The passport's issuing country is what the passport says, never copied from the nationality
-- Additive: no stored guest, booking, lease, bill or report is changed or deleted by running this file.
-- The delete date of passport photos already kept moves from 90 to 60 days after they were sent (owner, 2026-12-29):
-- encrypted backups live 30 days longer, so a photo is gone everywhere within the 90 days promised to guests.
-- (From then on the daily job deletes passport photos whose delete date has come.)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. New columns
-- ---------------------------------------------------------------------
-- some passports have no last name (e.g. many from Myanmar): say so instead of leaving the detail "missing"
alter table public.guests add column if not exists no_last_name boolean not null default false;
alter table public.checkin_submission_guests add column if not exists issuing_country char(3)
  check (issuing_country is null or issuing_country ~ '^[A-Z]{3}$');

-- The append-only audit log keeps who changed a guest and when, but no longer a copy of the birth date.
create or replace function private.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare b jsonb; a jsonb; pid uuid;
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'pin_enc' - 'passport_no_enc' - 'birth_date' end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'pin_enc' - 'passport_no_enc' - 'birth_date' end;
  pid := coalesce((a ->> 'property_id')::uuid, (b ->> 'property_id')::uuid);
  perform private.audit(pid, lower(tg_op), tg_table_name, coalesce(a ->> 'id', b ->> 'id'), b, a);
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------------
-- 1. Passport / ID photos: delete when the delete date comes
-- ---------------------------------------------------------------------
create or replace function private.purge_id_photos(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int; today date := private.today_at(p_property);
begin
  update public.checkin_submission_guests set doc_file_id = null
   where doc_file_id in (select id from public.secure_files
                          where property_id = p_property and kind = 'id_photo' and purge_after <= today);
  delete from public.secure_files where property_id = p_property and kind = 'id_photo' and purge_after <= today;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.audit(p_property, 'purge_id_photos', 'secure_files', null, null, jsonb_build_object('deleted', n));
  end if;
  return n;
end $$;

-- photos already kept: same 60 days as new ones (the date only ever moves earlier)
update public.secure_files set purge_after = (created_at at time zone 'Asia/Bangkok')::date + 60
 where kind = 'id_photo' and purge_after > (created_at at time zone 'Asia/Bangkok')::date + 60;

-- every property (called by the daily job; nobody signed in can call it)
create or replace function private.purge_id_photos_all()
returns int language sql security definer set search_path = '' as $$
  select coalesce(sum(private.purge_id_photos(p.id)), 0)::int from public.properties p
$$;

-- the Owner can also delete due photos by hand
create or replace function public.purge_id_photos(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return private.purge_id_photos(p_property);
end $$;

-- What the TM.30 page shows: photos kept, next delete date, photos past their date, and whether the daily job is on.
create or replace function public.id_photo_status(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r record; job boolean := false; today date;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  today := private.today_at(p_property);
  select count(*) as total, count(*) filter (where purge_after < today) as overdue, min(purge_after) as next_on
    into r from public.secure_files where property_id = p_property and kind = 'id_photo';
  if to_regclass('cron.job') is not null then
    execute $q$select exists (select 1 from cron.job where jobname = 'hostflow-purge-id-photos' and active)$q$ into job;
  end if;
  return jsonb_build_object('total', r.total, 'overdue', r.overdue, 'next_on', r.next_on, 'auto', job);
end $$;

-- Daily at 03:30 Bangkok time (20:30 UTC), inside the database: no extra service, key or cost.
-- Where pg_cron does not exist (plain PostgreSQL used by the tests and the restore drill) it is skipped,
-- and id_photo_status().auto stays false so the TM.30 page says so.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron with schema pg_catalog;
      perform cron.schedule('hostflow-purge-id-photos', '30 20 * * *', 'select private.purge_id_photos_all()');
    exception when others then
      raise warning 'HostFlow: automatic photo deletion is NOT scheduled: %', sqlerrm;
    end;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. Which details are still missing for one person
-- ---------------------------------------------------------------------
create or replace function private.tm30_missing(p_first text, p_last text, p_no_last boolean, p_gender text, p_birth date,
                                               p_nationality text, p_passport_last4 text, p_entry date)
returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[
    case when coalesce(btrim(p_first), '') = '' then 'first_name' end,
    case when coalesce(btrim(p_last), '') = '' and not coalesce(p_no_last, false) then 'last_name' end,
    case when p_gender is null then 'gender' end,
    case when p_birth is null then 'birth_date' end,
    case when p_nationality is null then 'nationality' end,
    case when p_passport_last4 is null then 'passport_no' end,
    case when p_entry is null then 'entry_date' end], null)
$$;

-- "overdue" still comes first (the deadline matters most); the new column "missing" says what to fill in.
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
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

create or replace function public.tm30_people(p_property uuid, p_from date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object(
      'kind', case when s.lease_id is null then 'daily' else 'monthly' end,
      'stay_id', coalesce(s.reservation_id, s.lease_id), 'guest_id', s.guest_id,
      'full_name', g.full_name, 'first_name', g.first_name, 'middle_name', g.middle_name, 'last_name', g.last_name,
      'no_last_name', g.no_last_name, 'missing', to_jsonb(s.missing),
      'gender', g.gender, 'birth_date', g.birth_date, 'nationality', g.nationality,
      'room', case when s.lease_id is null then (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = s.reservation_id)
                   else (select rm.code from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = s.lease_id) end,
      'check_in', coalesce(r.check_in_date, l.start_date), 'check_out', coalesce(r.check_out_date, l.move_out_date, l.end_date),
      'arrived_at', s.actual_check_in_at, 'due_at', s.due_at, 'status', s.status,
      'passport_last4', d.passport_last4, 'issuing_country', d.issuing_country, 'visa_type', d.visa_type,
      'entry_date', d.entry_date, 'point_of_entry', d.point_of_entry, 'arrival_card_no', d.arrival_card_no,
      'stay_permitted_until', d.stay_permitted_until,
      'reference_no', t.reference_no, 'reported_at', t.reported_at, 'evidence_path', t.evidence_path, 'confirmed_at', t.confirmed_at) x,
      (s.status = 'reported') o1, s.due_at o2, g.full_name o3
    from public.tm30_status s
    join public.guests g on g.id = s.guest_id
    left join public.reservations r on r.id = s.reservation_id
    left join public.leases l on l.id = s.lease_id
    left join public.guest_documents d on d.guest_id = s.guest_id and d.doc_type = 'passport'
    left join public.tm30_reports t on t.id = s.report_id
    where s.property_id = p_property
      and (coalesce(r.check_out_date, l.move_out_date, l.end_date, 'infinity'::date) >= p_from or (t.confirmed_at is null and (r.status = 'checked_in' or l.id is not null)))
    order by o1, o2 nulls last, o3) q), '[]'::jsonb);
end $$;

-- the first name is no longer filled with the whole name when it is unknown: the page shows it as missing
create or replace function public.tm30_export_rows(p_property uuid, p_guests uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_agg(jsonb_build_object('guest_id', g.id, 'first_name', g.first_name, 'middle_name', g.middle_name,
           'last_name', g.last_name, 'no_last_name', g.no_last_name, 'full_name', g.full_name,
           'missing', to_jsonb(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)), 'gender', g.gender, 'passport_no', private.dec(d.passport_no_enc), 'nationality', g.nationality,
           'birth_date', g.birth_date, 'stay_until', s.co, 'phone', g.phone) order by g.full_name)
    into res
    from public.guests g
    join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
    join lateral (select max(coalesce(r.check_out_date, l.move_out_date, l.end_date)) co from public.tm30_status t
                  left join public.reservations r on r.id = t.reservation_id left join public.leases l on l.id = t.lease_id
                  where t.guest_id = g.id) s on true
   where g.property_id = p_property and g.id = any(p_guests);
  perform private.audit(p_property, 'tm30_export', 'guest_documents', null, null, jsonb_build_object('people', coalesce(array_length(p_guests, 1), 0)));
  return coalesce(res, '[]'::jsonb);
end $$;

-- Staff can now also fix the name, gender and birth date here (same permission as the passport: 'tm30').
create or replace function public.save_tm30_info(p_reservation uuid, p_guest uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; g record; d record; nat text; pass text; country text; entry date; until date; prop uuid;
        fn text; mn text; ln text; gen text; bd date; nolast boolean; today date;
begin
  -- p_reservation may be a booking id or (Phase 2A) a monthly lease id
  select property_id into prop from public.reservations where id = p_reservation;
  if prop is null then select property_id into prop from public.leases where id = p_reservation; end if;
  if prop is null then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(prop, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select gu.* into g from public.guests gu
   where gu.id = p_guest and gu.property_id = prop
     and (exists (select 1 from public.reservation_guests rg where rg.reservation_id = p_reservation and rg.guest_id = gu.id)
       or exists (select 1 from public.lease_occupants lo where lo.lease_id = p_reservation and lo.guest_id = gu.id));
  if not found then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  select prop as property_id into r;
  today := private.today_at(prop);

  nat := upper(nullif(trim(p->>'nationality'), ''));
  country := upper(nullif(trim(p->>'issuing_country'), ''));
  pass := upper(regexp_replace(coalesce(p->>'passport_no', ''), '\s', '', 'g'));
  if nat is not null and nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if country is not null and country !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if pass <> '' and pass !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
  begin
    entry := nullif(p->>'entry_date', '')::date;
    until := nullif(p->>'stay_permitted_until', '')::date;
    bd := nullif(p->>'birth_date', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if entry is not null and entry > today then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
  if entry is not null and until is not null and until < entry then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;

  -- name, gender, birth date: only the keys that were sent are changed
  if p ? 'first_name' or p ? 'last_name' or p ? 'gender' or p ? 'birth_date' then
    fn  := case when p ? 'first_name'  then nullif(btrim(p->>'first_name'), '')  else g.first_name end;
    mn  := case when p ? 'middle_name' then nullif(btrim(p->>'middle_name'), '') else g.middle_name end;
    ln  := case when p ? 'last_name'   then nullif(btrim(p->>'last_name'), '')   else g.last_name end;
    gen := case when p ? 'gender'      then nullif(p->>'gender', '')             else g.gender end;
    bd  := case when p ? 'birth_date'  then bd else g.birth_date end;
    nolast := ln is null and coalesce(p->>'no_last_name' in ('1','true','on'), false);
    if length(fn) > 80 or length(mn) > 80 or length(ln) > 80 then raise exception 'name is too long' using errcode = 'P0001'; end if;
    if gen is not null and gen not in ('M','F','X') then raise exception 'gender is required' using errcode = 'P0001'; end if;
    if bd is not null and (bd > today or bd < date '1900-01-01') then raise exception 'invalid date' using errcode = 'P0001'; end if;
    update public.guests set first_name = fn, middle_name = mn, last_name = ln, no_last_name = nolast, gender = gen, birth_date = bd,
           full_name = case when fn is not null and (ln is not null or nolast)
                            then concat_ws(' ', fn, mn, ln) else full_name end
     where id = g.id;
  end if;

  if nat is distinct from g.nationality and nat is not null then
    update public.guests set nationality = nat where id = g.id;
  end if;

  select * into d from public.guest_documents where guest_id = g.id and doc_type = 'passport';
  if pass = '' and d.passport_no_enc is null then
    -- no passport yet: store the other details, passport can follow later
    insert into public.guest_documents(property_id, guest_id, issuing_country, visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set issuing_country = excluded.issuing_country, visa_type = excluded.visa_type,
      entry_date = excluded.entry_date, point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  else
    insert into public.guest_documents(property_id, guest_id, passport_no_enc, passport_last4, issuing_country, visa_type,
                                       entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, case when pass <> '' then private.enc(pass) end, case when pass <> '' then right(pass, 4) end,
            country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set
      passport_no_enc = coalesce(excluded.passport_no_enc, public.guest_documents.passport_no_enc),
      passport_last4 = coalesce(excluded.passport_last4, public.guest_documents.passport_last4),
      issuing_country = excluded.issuing_country, visa_type = excluded.visa_type, entry_date = excluded.entry_date,
      point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  end if;
  perform private.audit(g.property_id, 'save_tm30_info', 'guest_documents', g.id::text, null,
    jsonb_build_object('passport_changed', pass <> '', 'nationality', nat));
end $$;

-- ---------------------------------------------------------------------
-- 3. "Reported" needs an evidence file that is really in the private storage
-- ---------------------------------------------------------------------
-- Returns the evidence path to store: the new file, or the one already recorded when only correcting the reference.
create or replace function private.tm30_evidence(p_property uuid, p_new text, p_old text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v text := nullif(btrim(p_new), ''); found_file boolean := true;
begin
  if v is null then
    if p_old is null then raise exception 'evidence file is required' using errcode = 'P0001'; end if;
    return p_old;
  end if;
  if split_part(v, '/', 1) <> p_property::text then raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  if to_regclass('storage.objects') is not null then
    execute 'select exists (select 1 from storage.objects where bucket_id = ''tm30'' and name = $1)' into found_file using v;
  end if;
  if not found_file then raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  return v;
end $$;

create or replace function public.confirm_tm30(p_reservation uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; tid uuid; ref text := nullif(trim(p_reference), ''); ev text;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.reservation_guests where reservation_id = r.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  ev := private.tm30_evidence(r.property_id, p_evidence,
          (select evidence_path from public.tm30_reports where reservation_id = r.id and guest_id = p_guest));
  insert into public.tm30_reports(property_id, reservation_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (r.property_id, r.id, p_guest, p_reported_at, ref, ev, auth.uid(), now())
  on conflict (reservation_id, guest_id) do update set reported_at = excluded.reported_at,
    reference_no = excluded.reference_no, evidence_path = excluded.evidence_path,
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(r.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest));
  return tid;
end $$;

create or replace function public.confirm_tm30_lease(p_lease uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; tid uuid; ref text := nullif(trim(p_reference), ''); ev text;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.lease_occupants where lease_id = l.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  ev := private.tm30_evidence(l.property_id, p_evidence,
          (select evidence_path from public.tm30_reports where lease_id = l.id and guest_id = p_guest));
  insert into public.tm30_reports(property_id, lease_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (l.property_id, l.id, p_guest, p_reported_at, ref, ev, auth.uid(), now())
  on conflict (lease_id, guest_id) do update set reported_at = excluded.reported_at, reference_no = excluded.reference_no,
    evidence_path = excluded.evidence_path,
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(l.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest, 'lease_id', l.id));
  return tid;
end $$;

-- ---------------------------------------------------------------------
-- 4 + 5. Online check-in: real issuing country, and no duplicate people
-- ---------------------------------------------------------------------
create or replace function public.checkin_submit(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; sid uuid; g jsonb; n int := 0; nat text; idno text; kind text; bd date; today date; fid uuid;
        fn text; ln text; ed date; until date; iss text;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  today := private.today_at(l.property_id);
  if jsonb_typeof(p->'guests') <> 'array' or jsonb_array_length(p->'guests') not between 1 and l.expected_guests + 2 then
    raise exception 'guests required' using errcode = 'P0001'; end if;
  if not coalesce((p->>'house_rules_ok')::boolean, false) or not coalesce((p->>'privacy_ok')::boolean, false) then
    raise exception 'please accept the house rules and privacy notice' using errcode = 'P0001'; end if;
  insert into public.checkin_submissions(property_id, link_id, arrival_date, arrival_time, house_rules_ok, privacy_ok, lang)
  values (l.property_id, l.id, nullif(p->>'arrival_date','')::date, nullif(p->>'arrival_time','')::time, true, true,
          case when p->>'lang' = 'en' then 'en' else 'th' end)
  returning id into sid;
  for g in select * from jsonb_array_elements(p->'guests') loop
    n := n + 1;
    iss := nullif(upper(btrim(coalesce(g->>'issuing_country', ''))), '');
    fn := btrim(coalesce(g->>'first_name', '')); ln := btrim(coalesce(g->>'last_name', ''));
    nat := upper(btrim(coalesce(g->>'nationality', '')));
    idno := upper(regexp_replace(coalesce(g->>'id_no', ''), '[\s-]', '', 'g'));
    if fn = '' or ln = '' or length(fn) > 80 or length(ln) > 80 then raise exception 'name is required' using errcode = 'P0001'; end if;
    if nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
    if iss is not null and iss !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
    if coalesce(g->>'gender', '') not in ('M','F','X') then raise exception 'gender is required' using errcode = 'P0001'; end if;
    begin bd := (g->>'birth_date')::date; ed := nullif(g->>'entry_date','')::date; until := nullif(g->>'stay_permitted_until','')::date;
    exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
    if bd is null or bd > today or bd < date '1900-01-01' then raise exception 'invalid date' using errcode = 'P0001'; end if;
    if nat = 'THA' then
      kind := 'thai_id';
      if not private.thai_id_ok(idno) then raise exception 'Thai ID number is not valid' using errcode = 'P0001'; end if;
    else
      kind := 'passport';
      if idno !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
      if ed is null then raise exception 'entry date is required' using errcode = 'P0001'; end if;
      if ed > today then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
      if until is not null and until < ed then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;
    end if;
    fid := private.store_file(l.property_id, 'id_photo', g->>'photo_mime', g->>'photo_b64', today + 60);
    insert into public.checkin_submission_guests(property_id, submission_id, is_primary, first_name, middle_name, last_name,
      nationality, gender, birth_date, phone, id_kind, id_no_enc, id_last4, entry_date, visa_type, point_of_entry,
      arrival_card_no, stay_permitted_until, issuing_country, doc_file_id)
    values (l.property_id, sid, n = 1, fn, nullif(btrim(g->>'middle_name'), ''), ln, nat, g->>'gender', bd,
      nullif(left(btrim(g->>'phone'), 30), ''), kind, private.enc(idno), right(idno, 4),
      case when kind = 'passport' then ed end, case when kind = 'passport' then nullif(left(btrim(g->>'visa_type'), 40), '') end,
      case when kind = 'passport' then nullif(left(btrim(g->>'point_of_entry'), 80), '') end,
      case when kind = 'passport' then nullif(upper(left(btrim(g->>'arrival_card_no'), 40)), '') end,
      case when kind = 'passport' then until end, case when kind = 'passport' then iss end, fid);
  end loop;
  update public.checkin_links set submissions = submissions + 1 where id = l.id;
  perform private.notify(l.property_id, 'tm30', 'checkin_submitted', jsonb_build_object('submission_id', sid, 'guests', n));
  return jsonb_build_object('ok', true, 'guests', n);
end $$;

create or replace function public.checkin_inbox(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x->>'submitted_at' desc) from (
    select jsonb_build_object('id', s.id, 'status', s.status, 'submitted_at', s.submitted_at, 'arrival_date', s.arrival_date,
      'arrival_time', s.arrival_time, 'lang', s.lang, 'reject_reason', s.reject_reason,
      'kind', case when l.lease_id is null then 'daily' else 'monthly' end, 'reservation_id', l.reservation_id, 'lease_id', l.lease_id,
      'room', coalesce((select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = l.reservation_id),
                       (select rm.code from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id)),
      'guests', (select jsonb_agg(jsonb_build_object('id', g.id, 'is_primary', g.is_primary, 'first_name', g.first_name,
                  'middle_name', g.middle_name, 'last_name', g.last_name, 'nationality', g.nationality, 'gender', g.gender,
                  'birth_date', g.birth_date, 'phone', g.phone, 'id_kind', g.id_kind, 'id_last4', g.id_last4,
                  'entry_date', g.entry_date, 'visa_type', g.visa_type, 'point_of_entry', g.point_of_entry,
                  'arrival_card_no', g.arrival_card_no, 'stay_permitted_until', g.stay_permitted_until, 'issuing_country', g.issuing_country,
                  'has_photo', g.doc_file_id is not null, 'doc_file_id', g.doc_file_id) order by g.is_primary desc, g.last_name)
                 from public.checkin_submission_guests g where g.submission_id = s.id)) x
    from public.checkin_submissions s join public.checkin_links l on l.id = s.link_id
    where s.property_id = p_property and s.submitted_at > now() - interval '120 days') q), '[]'::jsonb);
end $$;

-- Approve: people already in the stay are updated, only new people are added.
create or replace function public.checkin_review(p_submission uuid, p_approve boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record; l record; g record; gid uuid; prim uuid; fullname text; prop uuid;
        stay uuid; who jsonb := '{}'::jsonb; used uuid[] := '{}';
begin
  select * into s from public.checkin_submissions where id = p_submission for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  prop := s.property_id;
  if not (private.can(prop, 'tm30') and private.can(prop, 'guests')) then raise exception 'forbidden' using errcode = '42501'; end if;
  if s.status <> 'submitted' then raise exception 'already reviewed' using errcode = 'P0001'; end if;
  select * into l from public.checkin_links where id = s.link_id;
  if not p_approve then
    if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.checkin_submissions set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), reject_reason = btrim(p_reason) where id = s.id;
    perform private.audit(prop, 'checkin_reject', 'checkin_submissions', s.id::text, null, jsonb_build_object('reason', p_reason));
    return;
  end if;
  stay := coalesce(l.reservation_id, l.lease_id);
  -- one approval at a time per stay, so two approvals cannot both add the same person
  if l.reservation_id is not null then
    perform 1 from public.reservations where id = stay for update;
    select guest_id into prim from public.reservation_guests where reservation_id = stay and is_primary;
  else
    perform 1 from public.leases where id = stay for update;
    select guest_id into prim from public.lease_occupants where lease_id = stay and is_primary;
  end if;

  -- Who is already in this stay? First by the same document number, for everyone ...
  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name, id loop
    select x.guest_id into gid
      from (select guest_id from public.reservation_guests where reservation_id = stay
            union all select guest_id from public.lease_occupants where lease_id = stay) x
      join public.guest_documents gd on gd.guest_id = x.guest_id and gd.doc_type = g.id_kind
     where gd.passport_no_enc is not null and private.dec(gd.passport_no_enc) = private.dec(g.id_no_enc) and x.guest_id <> all(used)
     order by (x.guest_id = prim) desc nulls last limit 1;
    if gid is not null then who := who || jsonb_build_object(g.id::text, gid); used := used || gid; end if;
  end loop;
  -- ... then by the same name. A different nationality or birth date is another person, and a different
  -- document number counts as the same person only when the birth date is known and equal.
  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name, id loop
    continue when who ? g.id::text;
    select x.guest_id into gid
      from (select guest_id from public.reservation_guests where reservation_id = stay
            union all select guest_id from public.lease_occupants where lease_id = stay) x
      join public.guests gu on gu.id = x.guest_id
     where x.guest_id <> all(used)
       and lower(regexp_replace(btrim(gu.full_name), '\s+', ' ', 'g'))
           in (lower(regexp_replace(concat_ws(' ', g.first_name, g.middle_name, g.last_name), '\s+', ' ', 'g')),
               lower(regexp_replace(concat_ws(' ', g.first_name, g.last_name), '\s+', ' ', 'g')))
       and (gu.nationality is null or gu.nationality = g.nationality)
       and (gu.birth_date = g.birth_date
            or (gu.birth_date is null and not exists (select 1 from public.guest_documents gd
                                                       where gd.guest_id = gu.id and gd.passport_no_enc is not null)))
     order by (x.guest_id = prim) desc nulls last limit 1;
    if gid is not null then who := who || jsonb_build_object(g.id::text, gid); used := used || gid; end if;
  end loop;

  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name, id loop
    fullname := concat_ws(' ', g.first_name, g.middle_name, g.last_name);
    gid := (who->>g.id::text)::uuid;
    -- the main person of the form fills the booking's main guest, unless that is someone else on this form
    if gid is null and g.is_primary and prim is not null and prim <> all(used) then gid := prim; used := used || gid; end if;
    if gid is not null then
      update public.guests set full_name = fullname, first_name = g.first_name, middle_name = g.middle_name, last_name = g.last_name,
             no_last_name = false, nationality = g.nationality, gender = g.gender, birth_date = g.birth_date,
             phone = coalesce(g.phone, phone), consent_at = s.submitted_at
       where id = gid;
    else
      insert into public.guests(property_id, full_name, first_name, middle_name, last_name, nationality, gender, birth_date, phone, consent_at)
      values (prop, fullname, g.first_name, g.middle_name, g.last_name, g.nationality, g.gender, g.birth_date, g.phone, s.submitted_at)
      returning id into gid;
      if l.reservation_id is not null then
        insert into public.reservation_guests(property_id, reservation_id, guest_id, is_primary)
        values (prop, l.reservation_id, gid, prim is null and g.is_primary);
      else
        insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary)
        values (prop, l.lease_id, gid, prim is null and g.is_primary);
      end if;
    end if;
    insert into public.guest_documents(property_id, guest_id, doc_type, passport_no_enc, passport_last4, issuing_country,
        visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (prop, gid, g.id_kind, g.id_no_enc, g.id_last4, g.issuing_country,
        g.visa_type, g.entry_date, g.point_of_entry, g.arrival_card_no, g.stay_permitted_until, now())
    on conflict (guest_id, doc_type) do update set passport_no_enc = excluded.passport_no_enc, passport_last4 = excluded.passport_last4,
        -- keep a known country when the same passport is sent again without one
        issuing_country = coalesce(excluded.issuing_country,
          case when private.dec(public.guest_documents.passport_no_enc) = private.dec(excluded.passport_no_enc)
               then public.guest_documents.issuing_country end), visa_type = excluded.visa_type, entry_date = excluded.entry_date,
        point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
        stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
    update public.checkin_submission_guests set guest_id = gid where id = g.id;
  end loop;
  if l.reservation_id is not null and s.arrival_time is not null then
    update public.reservations set expected_arrival_time = s.arrival_time where id = l.reservation_id and expected_arrival_time is null;
  end if;
  update public.checkin_submissions set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now() where id = s.id;
  perform private.audit(prop, 'checkin_approve', 'checkin_submissions', s.id::text, null, null);
end $$;

-- ---------------------------------------------------------------------
-- 6. Who may call what
-- ---------------------------------------------------------------------
revoke all on function private.purge_id_photos(uuid), private.purge_id_photos_all(),
  private.tm30_evidence(uuid, text, text) from public, anon, authenticated;
revoke all on function private.tm30_missing(text, text, boolean, text, date, text, text, date) from public, anon;
grant execute on function private.tm30_missing(text, text, boolean, text, date, text, text, date) to authenticated;
revoke all on function public.purge_id_photos(uuid), public.id_photo_status(uuid) from public, anon;
grant execute on function public.purge_id_photos(uuid), public.id_photo_status(uuid) to authenticated;

-- =====================================================================
-- HostFlow · Phase 2A · part 2: links for people without an account
--   * Online check-in: the guest/tenant types their own details (Thai or foreign, several people)
--   * Tenant bill link: see own bills, attach a transfer slip (owner approves)
--   * TM.30 per person for daily AND monthly stays, prepared from check-in data
--
-- Link safety: only the SHA-256 of a link token is stored. A link opens exactly one stay,
-- expires, can be revoked, and wrong / expired / revoked tokens all answer the same way.
-- Files (slips, ID photos) are stored encrypted inside the database, read only through
-- a permission-checked function. ID photos have a delete date (PDPA).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Encrypted private files (slips, optional ID photos)
-- ---------------------------------------------------------------------
create table public.secure_files (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  kind         text not null check (kind in ('slip','id_photo')),
  mime         text not null check (mime in ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes   int not null check (size_bytes between 1 and 3145728),   -- 3 MB
  sha256       bytea not null,
  data_enc     bytea not null,
  purge_after  date,
  created_at   timestamptz not null default now(),
  unique (property_id, id)
);
create index on public.secure_files (property_id, sha256);

create or replace function private.store_file(p_property uuid, p_kind text, p_mime text, p_b64 text, p_purge date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare raw bytea; fid uuid;
begin
  if p_b64 is null or p_b64 = '' then return null; end if;
  begin raw := decode(p_b64, 'base64'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if length(raw) > 3145728 then raise exception 'file is too large' using errcode = 'P0001'; end if;
  if p_mime not in ('image/jpeg','image/png','image/webp','application/pdf') then raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc, purge_after)
  values (p_property, p_kind, p_mime, length(raw), extensions.digest(raw, 'sha256'),
          extensions.pgp_sym_encrypt_bytea(raw, private.data_key()), p_purge)
  returning id into fid;
  return fid;
end $$;

-- Read a file (base64). Slip: finance_view. ID photo: tm30. Every read is logged.
create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(f.property_id, case f.kind when 'slip' then 'finance_view' else 'tm30' end) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- PDPA: delete files past their delete date (run daily by the backup job, or by hand).
create or replace function public.purge_expired_files(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.checkin_submission_guests set doc_file_id = null
   where doc_file_id in (select id from public.secure_files where property_id = p_property and purge_after < private.today_at(p_property));
  delete from public.secure_files where property_id = p_property and purge_after < private.today_at(p_property);
  get diagnostics n = row_count;
  perform private.audit(p_property, 'purge_files', 'secure_files', null, null, jsonb_build_object('deleted', n));
  return n;
end $$;

-- ---------------------------------------------------------------------
-- 2. Person details needed for TM.30 / guest register (typed by the guest)
-- ---------------------------------------------------------------------
alter table public.guests
  add column first_name  text,
  add column middle_name text,
  add column last_name   text,
  add column gender      text check (gender is null or gender in ('M','F','X')),
  add column birth_date  date;

alter table public.properties
  add column house_rules_th text,
  add column house_rules_en text;

create or replace function private.notify(p_property uuid, p_perm text, p_type text, p_payload jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications(property_id, user_id, type, payload)
  select p_property, m.user_id, p_type, p_payload from public.memberships m
  where m.property_id = p_property
    and (m.role = 'owner' or (m.role = 'admin' and coalesce((m.permissions->>p_perm)::boolean, false)))
$$;

create or replace function private.token_hash(p text)
returns bytea language sql immutable set search_path = '' as $$
  select extensions.digest(coalesce(p, ''), 'sha256')
$$;

create or replace function private.new_token()
returns text language sql volatile set search_path = '' as $$
  select translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_')
$$;

-- Thai national ID checksum (13 digits)
create or replace function private.thai_id_ok(p text)
returns boolean language plpgsql immutable as $$
declare s int := 0; i int;
begin
  if p !~ '^[0-9]{13}$' then return false; end if;
  for i in 1..12 loop s := s + substr(p, i, 1)::int * (14 - i); end loop;
  return (11 - s % 11) % 10 = substr(p, 13, 1)::int;
end $$;

-- ---------------------------------------------------------------------
-- 3. Online check-in links and submissions
-- ---------------------------------------------------------------------
create type public.checkin_status as enum ('submitted','approved','rejected');

create table public.checkin_links (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  reservation_id  uuid,
  lease_id        uuid,
  token_hash      bytea not null unique,
  expected_guests int not null default 1 check (expected_guests between 1 and 10),
  expires_at      timestamptz not null,
  revoked_at      timestamptz,
  max_submissions int not null default 3 check (max_submissions between 1 and 10),
  submissions     int not null default 0,
  opened_at       timestamptz,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  check (num_nonnulls(reservation_id, lease_id) = 1),
  check (expires_at <= created_at + interval '60 days'),
  unique (property_id, id)
);

create table public.checkin_submissions (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  link_id         uuid not null,
  status          public.checkin_status not null default 'submitted',
  arrival_date    date,
  arrival_time    time,
  house_rules_ok  boolean not null check (house_rules_ok),
  privacy_ok      boolean not null check (privacy_ok),
  lang            text not null default 'th' check (lang in ('th','en')),
  reviewed_by     uuid,
  reviewed_at     timestamptz,
  reject_reason   text,
  submitted_at    timestamptz not null default now(),
  foreign key (property_id, link_id) references public.checkin_links(property_id, id) on delete cascade,
  unique (property_id, id)
);

create table public.checkin_submission_guests (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null,
  submission_id    uuid not null,
  is_primary       boolean not null default false,
  first_name       text not null,
  middle_name      text,
  last_name        text not null,
  nationality      char(3) not null check (nationality ~ '^[A-Z]{3}$'),
  gender           text not null check (gender in ('M','F','X')),
  birth_date       date not null,
  phone            text,
  id_kind          text not null check (id_kind in ('thai_id','passport')),
  id_no_enc        bytea not null,
  id_last4         text not null,
  -- foreigners only (TM.30)
  entry_date       date,
  visa_type        text,
  point_of_entry   text,
  arrival_card_no  text,
  stay_permitted_until date,
  doc_file_id      uuid,
  guest_id         uuid,                         -- set when the owner approves
  foreign key (property_id, submission_id) references public.checkin_submissions(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  foreign key (property_id, doc_file_id) references public.secure_files(property_id, id)
);

-- Owner / admin(tm30) creates a link. Returns the raw token ONCE (only its hash is stored).
create or replace function public.create_checkin_link(p_kind text, p_stay uuid, p_guests int, p_days int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare prop uuid; tok text := private.new_token(); lid uuid; exp timestamptz; co date;
begin
  if p_kind = 'daily' then
    select property_id, check_out_date into prop, co from public.reservations where id = p_stay and status in ('confirmed','checked_in');
  elsif p_kind = 'monthly' then
    select property_id, coalesce(move_out_date, end_date) into prop, co from public.leases where id = p_stay and status in ('active','notice','draft');
  end if;
  if prop is null then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(prop, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  exp := now() + make_interval(days => least(greatest(coalesce(p_days, 7), 1), 60));
  if co is not null then exp := least(exp, (co + 1)::timestamp at time zone 'Asia/Bangkok'); end if;
  if exp <= now() then raise exception 'this stay has already ended' using errcode = 'P0001'; end if;
  insert into public.checkin_links(property_id, reservation_id, lease_id, token_hash, expected_guests, expires_at)
  values (prop, case when p_kind = 'daily' then p_stay end, case when p_kind = 'monthly' then p_stay end,
          private.token_hash(tok), least(greatest(coalesce(p_guests, 1), 1), 10), exp)
  returning id into lid;
  perform private.audit(prop, 'create_checkin_link', 'checkin_links', lid::text, null, jsonb_build_object('expires_at', exp));
  return jsonb_build_object('id', lid, 'token', tok, 'expires_at', exp);
end $$;

create or replace function public.revoke_checkin_link(p_link uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.checkin_links where id = p_link;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.checkin_links set revoked_at = coalesce(revoked_at, now()) where id = l.id;
  perform private.audit(l.property_id, 'revoke_checkin_link', 'checkin_links', l.id::text, null, null);
end $$;

-- Guest side (anon). Shows ONLY: property name, room code, dates, house rules. No names, no other stays.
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
           'already_sent', l.submissions)
    into v from public.properties p where p.id = l.property_id;
  return v;
end $$;

-- p: {lang, arrival_date, arrival_time, house_rules_ok, privacy_ok,
--     guests: [{first_name, middle_name?, last_name, nationality (ISO-3), gender M/F/X, birth_date, phone?,
--               id_no, entry_date?, visa_type?, point_of_entry?, arrival_card_no?, stay_permitted_until?,
--               photo_b64?, photo_mime?}]}
create or replace function public.checkin_submit(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; sid uuid; g jsonb; n int := 0; nat text; idno text; kind text; bd date; today date; fid uuid;
        fn text; ln text; ed date; until date;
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
    fn := btrim(coalesce(g->>'first_name', '')); ln := btrim(coalesce(g->>'last_name', ''));
    nat := upper(btrim(coalesce(g->>'nationality', '')));
    idno := upper(regexp_replace(coalesce(g->>'id_no', ''), '[\s-]', '', 'g'));
    if fn = '' or ln = '' or length(fn) > 80 or length(ln) > 80 then raise exception 'name is required' using errcode = 'P0001'; end if;
    if nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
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
    fid := private.store_file(l.property_id, 'id_photo', g->>'photo_mime', g->>'photo_b64', today + 90);
    insert into public.checkin_submission_guests(property_id, submission_id, is_primary, first_name, middle_name, last_name,
      nationality, gender, birth_date, phone, id_kind, id_no_enc, id_last4, entry_date, visa_type, point_of_entry,
      arrival_card_no, stay_permitted_until, doc_file_id)
    values (l.property_id, sid, n = 1, fn, nullif(btrim(g->>'middle_name'), ''), ln, nat, g->>'gender', bd,
      nullif(left(btrim(g->>'phone'), 30), ''), kind, private.enc(idno), right(idno, 4),
      case when kind = 'passport' then ed end, case when kind = 'passport' then nullif(left(btrim(g->>'visa_type'), 40), '') end,
      case when kind = 'passport' then nullif(left(btrim(g->>'point_of_entry'), 80), '') end,
      case when kind = 'passport' then nullif(upper(left(btrim(g->>'arrival_card_no'), 40)), '') end,
      case when kind = 'passport' then until end, fid);
  end loop;
  update public.checkin_links set submissions = submissions + 1 where id = l.id;
  perform private.notify(l.property_id, 'tm30', 'checkin_submitted', jsonb_build_object('submission_id', sid, 'guests', n));
  return jsonb_build_object('ok', true, 'guests', n);
end $$;

-- Owner reviews: list with masked ID (last 4) only.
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
                  'arrival_card_no', g.arrival_card_no, 'stay_permitted_until', g.stay_permitted_until,
                  'has_photo', g.doc_file_id is not null, 'doc_file_id', g.doc_file_id) order by g.is_primary desc, g.last_name)
                 from public.checkin_submission_guests g where g.submission_id = s.id)) x
    from public.checkin_submissions s join public.checkin_links l on l.id = s.link_id
    where s.property_id = p_property and s.submitted_at > now() - interval '120 days') q), '[]'::jsonb);
end $$;

-- Approve: people become guests of the booking / tenants of the lease, with encrypted ID documents.
-- The first submitted person fills the booking's primary guest (no duplicate person).
create or replace function public.checkin_review(p_submission uuid, p_approve boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record; l record; g record; gid uuid; prim uuid; fullname text; prop uuid;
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
  if l.reservation_id is not null then
    select guest_id into prim from public.reservation_guests where reservation_id = l.reservation_id and is_primary;
  else
    select guest_id into prim from public.lease_occupants where lease_id = l.lease_id and is_primary;
  end if;
  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name loop
    fullname := btrim(g.first_name || ' ' || coalesce(g.middle_name || ' ', '') || g.last_name);
    if g.is_primary and prim is not null then
      gid := prim;
      update public.guests set full_name = fullname, first_name = g.first_name, middle_name = g.middle_name, last_name = g.last_name,
             nationality = g.nationality, gender = g.gender, birth_date = g.birth_date, phone = coalesce(g.phone, phone), consent_at = s.submitted_at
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
    values (prop, gid, g.id_kind, g.id_no_enc, g.id_last4, case when g.id_kind = 'passport' then g.nationality end,
        g.visa_type, g.entry_date, g.point_of_entry, g.arrival_card_no, g.stay_permitted_until, now())
    on conflict (guest_id, doc_type) do update set passport_no_enc = excluded.passport_no_enc, passport_last4 = excluded.passport_last4,
        issuing_country = excluded.issuing_country, visa_type = excluded.visa_type, entry_date = excluded.entry_date,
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
-- 4. TM.30 per person for daily and monthly stays
--    HostFlow never submits to Immigration. It prepares the data, shows the 24-hour deadline
--    and records the official reference number + evidence after the owner reports.
-- ---------------------------------------------------------------------
alter table public.tm30_reports
  alter column reservation_id drop not null,
  add column lease_id uuid,
  add foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  add constraint tm30_one_stay check (num_nonnulls(reservation_id, lease_id) = 1),
  add constraint tm30_lease_guest unique (lease_id, guest_id);

-- daily part unchanged; monthly tenants added (arrival = key hand-over time)
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or d.arrival_card_no is null or g.nationality is null then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id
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
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or g.nationality is null then 'waiting_info'
         else 'ready'
       end,
       l.id
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

-- One list for the TM.30 screen (daily + monthly). Passport: last 4 only.
create or replace function public.tm30_people(p_property uuid, p_from date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object(
      'kind', case when s.lease_id is null then 'daily' else 'monthly' end,
      'stay_id', coalesce(s.reservation_id, s.lease_id), 'guest_id', s.guest_id,
      'full_name', g.full_name, 'first_name', g.first_name, 'middle_name', g.middle_name, 'last_name', g.last_name,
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

-- Record the official reference for a monthly tenant (daily keeps confirm_tm30).
create or replace function public.confirm_tm30_lease(p_lease uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; tid uuid; ref text := nullif(trim(p_reference), '');
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.lease_occupants where lease_id = l.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  if p_evidence is not null and split_part(p_evidence, '/', 1) <> l.property_id::text then
    raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  insert into public.tm30_reports(property_id, lease_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (l.property_id, l.id, p_guest, p_reported_at, ref, p_evidence, auth.uid(), now())
  on conflict (lease_id, guest_id) do update set reported_at = excluded.reported_at, reference_no = excluded.reference_no,
    evidence_path = coalesce(excluded.evidence_path, public.tm30_reports.evidence_path),
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(l.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest, 'lease_id', l.id));
  return tid;
end $$;

-- Edit passport details for a daily guest or a monthly tenant.
create or replace function public.save_tm30_info(p_reservation uuid, p_guest uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; g record; d record; nat text; pass text; country text; entry date; until date; prop uuid;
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

  nat := upper(nullif(trim(p->>'nationality'), ''));
  country := upper(nullif(trim(p->>'issuing_country'), ''));
  pass := upper(regexp_replace(coalesce(p->>'passport_no', ''), '\s', '', 'g'));
  if nat is not null and nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if country is not null and country !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if pass <> '' and pass !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
  begin
    entry := nullif(p->>'entry_date', '')::date;
    until := nullif(p->>'stay_permitted_until', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if entry is not null and entry > private.today_at(r.property_id) then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
  if entry is not null and until is not null and until < entry then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;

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

-- Rows for the owner to copy into the official TM.30 form (passport number decrypted; logged).
create or replace function public.tm30_export_rows(p_property uuid, p_guests uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_agg(jsonb_build_object('guest_id', g.id, 'first_name', coalesce(g.first_name, g.full_name), 'middle_name', g.middle_name,
           'last_name', g.last_name, 'gender', g.gender, 'passport_no', private.dec(d.passport_no_enc), 'nationality', g.nationality,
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

-- ---------------------------------------------------------------------
-- 5. Tenant bill link + transfer slips
-- ---------------------------------------------------------------------
create table public.bill_links (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  lease_id     uuid not null,
  invoice_id   uuid,                               -- kept for void handling; link shows the lease's bills
  token_hash   bytea not null unique,
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  opened_at    timestamptz,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, invoice_id) references public.invoices(property_id, id),
  check (expires_at <= created_at + interval '370 days'),
  unique (property_id, id)
);

create table public.payment_slips (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null,
  lease_id       uuid not null,
  invoice_id     uuid,
  link_id        uuid,
  amount         numeric(12,2) not null check (amount > 0),
  transfer_date  date not null,
  note           text,
  file_id        uuid not null,
  file_sha256    bytea not null,
  flags          text[] not null default '{}',     -- amount_mismatch, duplicate_amount_date
  status         text not null default 'pending' check (status in ('pending','approved','rejected')),
  payment_id     uuid,
  reviewed_by    uuid,
  reviewed_at    timestamptz,
  reject_reason  text,
  submitted_at   timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, invoice_id) references public.invoices(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id),
  foreign key (property_id, payment_id) references public.payments(property_id, id),
  check (status <> 'rejected' or length(trim(coalesce(reject_reason,''))) > 0)
);
-- the same slip image cannot be used twice (unless the earlier one was rejected)
create unique index one_live_slip_file on public.payment_slips (property_id, file_sha256) where status <> 'rejected';

create or replace function public.create_bill_link(p_lease uuid, p_days int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l record; tok text := private.new_token(); bid uuid; exp timestamptz;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  exp := now() + make_interval(days => least(greatest(coalesce(p_days, 120), 1), 365));
  update public.bill_links set revoked_at = now() where lease_id = l.id and revoked_at is null;   -- one live link per lease
  insert into public.bill_links(property_id, lease_id, token_hash, expires_at) values (l.property_id, l.id, private.token_hash(tok), exp)
  returning id into bid;
  perform private.audit(l.property_id, 'create_bill_link', 'bill_links', bid::text, null, jsonb_build_object('expires_at', exp));
  return jsonb_build_object('id', bid, 'token', tok, 'expires_at', exp);
end $$;

create or replace function public.revoke_bill_link(p_link uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.bill_links where id = p_link;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(b.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.bill_links set revoked_at = coalesce(revoked_at, now()) where id = b.id;
  perform private.audit(b.property_id, 'revoke_bill_link', 'bill_links', b.id::text, null, null);
end $$;

-- Tenant side (anon): room, issued bills of THIS lease (last 12 months), pay-to accounts, own pending slips.
-- No names, no phone numbers, nothing about other rooms.
create or replace function public.bill_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; v jsonb;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  update public.bill_links set opened_at = coalesce(opened_at, now()) where id = b.id;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', rm.code, 'pay_to', p.pay_to, 'note', p.bill_note,
    'bills', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'number', i.invoice_no, 'period_month', i.period_month,
                'issue_date', i.issue_date, 'due_date', i.due_date, 'status', i.status, 'total', i.total, 'paid', i.paid,
                'balance', i.total - i.paid, 'lines', i.snapshot->'lines') order by i.period_month desc nulls last, i.issue_date desc)
              from public.invoices i where i.lease_id = b.lease_id and i.status in ('issued','partial','paid')
                and i.issue_date > private.today_at(b.property_id) - 370), '[]'::jsonb),
    'slips', coalesce((select jsonb_agg(jsonb_build_object('amount', s.amount, 'transfer_date', s.transfer_date, 'status', s.status,
                'reject_reason', s.reject_reason, 'submitted_at', s.submitted_at) order by s.submitted_at desc)
              from public.payment_slips s where s.lease_id = b.lease_id and s.submitted_at > now() - interval '120 days'), '[]'::jsonb))
    into v
    from public.leases l join public.properties p on p.id = l.property_id join public.rooms rm on rm.id = l.room_id
   where l.id = b.lease_id;
  return v;
end $$;

-- p: {invoice_id?, amount, transfer_date, note?, file_b64, file_mime}
create or replace function public.bill_submit_slip(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; amt numeric; d date; inv record; fid uuid; sha bytea; flags text[] := '{}'; sid uuid; today date;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now()
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  today := private.today_at(b.property_id);
  if (select count(*) from public.payment_slips where lease_id = b.lease_id and status = 'pending') >= 5 then
    raise exception 'too many slips waiting for review' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'transfer_date')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null or d > today or d < today - 120 then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if coalesce(p->>'file_b64', '') = '' then raise exception 'please attach the slip' using errcode = 'P0001'; end if;
  if p->>'invoice_id' is not null then
    select * into inv from public.invoices where id = private.try_uuid(p->>'invoice_id') and lease_id = b.lease_id and status in ('issued','partial');
    if not found then raise exception 'invoice not payable' using errcode = 'P0001'; end if;
    if amt <> inv.total - inv.paid then flags := flags || 'amount_mismatch'::text; end if;
  end if;
  begin sha := extensions.digest(decode(p->>'file_b64', 'base64'), 'sha256');
  exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if exists (select 1 from public.payment_slips where property_id = b.property_id and file_sha256 = sha and status <> 'rejected') then
    raise exception 'this slip was already sent' using errcode = 'P0001'; end if;
  if exists (select 1 from public.payment_slips where lease_id = b.lease_id and amount = amt and transfer_date = d and status <> 'rejected') then
    flags := flags || 'duplicate_amount_date'::text; end if;
  fid := private.store_file(b.property_id, 'slip', p->>'file_mime', p->>'file_b64', null);
  insert into public.payment_slips(property_id, lease_id, invoice_id, link_id, amount, transfer_date, note, file_id, file_sha256, flags)
  values (b.property_id, b.lease_id, inv.id, b.id, amt, d, nullif(left(btrim(p->>'note'), 300), ''), fid, sha, flags)
  returning id into sid;
  perform private.notify(b.property_id, 'finance_edit', 'slip_submitted', jsonb_build_object('slip_id', sid, 'amount', amt));
  return jsonb_build_object('ok', true, 'flags', flags);
end $$;

-- Owner approves (money is recorded on the bill) or rejects with a reason.
create or replace function public.slip_review(p_slip uuid, p_approve boolean, p_reason text, p_amount numeric default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s record; pid uuid;
begin
  select * into s from public.payment_slips where id = p_slip for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(s.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if s.status <> 'pending' then raise exception 'already reviewed' using errcode = 'P0001'; end if;
  if not p_approve then
    if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.payment_slips set status = 'rejected', reject_reason = btrim(p_reason), reviewed_by = auth.uid(), reviewed_at = now() where id = s.id;
    perform private.audit(s.property_id, 'slip_reject', 'payment_slips', s.id::text, null, jsonb_build_object('reason', p_reason));
    return null;
  end if;
  pid := private.lease_payment(s.lease_id, jsonb_build_object('amount', coalesce(p_amount, s.amount), 'method', 'transfer',
           'received_on', s.transfer_date, 'idempotency_key', s.id, 'note', 'สลิปจากลิงก์บิล',
           'invoice_ids', case when s.invoice_id is null then null else jsonb_build_array(s.invoice_id) end), false, s.id);
  update public.payment_slips set status = 'approved', payment_id = pid, reviewed_by = auth.uid(), reviewed_at = now() where id = s.id;
  perform private.audit(s.property_id, 'slip_approve', 'payment_slips', s.id::text, null, jsonb_build_object('payment_id', pid));
  return pid;
end $$;

-- ---------------------------------------------------------------------
-- RLS, privileges
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['secure_files','checkin_links','checkin_submissions','checkin_submission_guests','bill_links','payment_slips']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

create policy cl_read on public.checkin_links for select to authenticated using (private.can(property_id,'tm30'));
create policy cs_read on public.checkin_submissions for select to authenticated using (private.can(property_id,'tm30'));
create policy bl_read on public.bill_links for select to authenticated using (private.can(property_id,'finance_view'));
create policy ps_read on public.payment_slips for select to authenticated using (private.can(property_id,'finance_view'));
-- secure_files and checkin_submission_guests: no direct reads at all (functions only)

revoke all on public.secure_files, public.checkin_submission_guests from authenticated, anon;
revoke insert, update, delete on public.checkin_links, public.checkin_submissions, public.bill_links, public.payment_slips
  from authenticated, anon;
revoke select (token_hash) on public.checkin_links from authenticated;
revoke select (token_hash) on public.bill_links from authenticated;
revoke select (file_sha256) on public.payment_slips from authenticated;
revoke select on public.checkin_links, public.bill_links, public.payment_slips from authenticated;
grant select (id, property_id, reservation_id, lease_id, expected_guests, expires_at, revoked_at, max_submissions, submissions,
              opened_at, created_by, created_at) on public.checkin_links to authenticated;
grant select (id, property_id, lease_id, invoice_id, expires_at, revoked_at, opened_at, created_by, created_at) on public.bill_links to authenticated;
grant select (id, property_id, lease_id, invoice_id, link_id, amount, transfer_date, note, file_id, flags, status, payment_id,
              reviewed_by, reviewed_at, reject_reason, submitted_at) on public.payment_slips to authenticated;

do $$
declare t text;
begin
  foreach t in array array['checkin_links','checkin_submissions','bill_links','payment_slips']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit_row()', 'audit_' || t, t);
  end loop;
end $$;

revoke all on function private.store_file(uuid, text, text, text, date), private.notify(uuid, text, text, jsonb),
  private.token_hash(text), private.new_token(), private.thai_id_ok(text) from public, anon;

do $$
declare f text;
begin
  foreach f in array array['public.file_get(uuid)','public.purge_expired_files(uuid)','public.create_checkin_link(text, uuid, int, int)',
    'public.revoke_checkin_link(uuid)','public.checkin_inbox(uuid)','public.checkin_review(uuid, boolean, text)',
    'public.tm30_people(uuid, date)','public.confirm_tm30_lease(uuid, uuid, text, timestamptz, text)',
    'public.tm30_export_rows(uuid, uuid[])','public.create_bill_link(uuid, int)','public.revoke_bill_link(uuid)',
    'public.slip_review(uuid, boolean, text, numeric)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  -- the only functions a signed-out visitor can call: open / submit with a valid link token
  foreach f in array array['public.checkin_open(text)','public.checkin_submit(text, jsonb)','public.bill_open(text)',
    'public.bill_submit_slip(text, jsonb)']
  loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;

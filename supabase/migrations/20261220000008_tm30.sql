-- =====================================================================
-- HostFlow · Phase 1G · TM.30 (notification of a foreigner's residence)
-- HostFlow never submits anything to Immigration. It keeps the data the owner
-- needs, shows the 24-hour deadline per person, and records the official
-- reference number + evidence after the owner has reported on the official site.
-- =====================================================================

-- One list for the TM.30 screen. Needs the 'tm30' permission. Passport shows last 4 digits only.
create or replace function public.tm30_list(p_property uuid, p_from date)
returns table (reservation_id uuid, guest_id uuid, full_name text, nationality char(3), is_primary boolean,
               rooms text, check_in_date date, check_out_date date, booking_status public.booking_status,
               actual_check_in_at timestamptz, due_at timestamptz, status text,
               passport_last4 text, issuing_country char(3), visa_type text, entry_date date, point_of_entry text,
               arrival_card_no text, stay_permitted_until date,
               reference_no text, reported_at timestamptz, evidence_path text, confirmed_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
  select s.reservation_id, s.guest_id, g.full_name, g.nationality, rg.is_primary,
         (select string_agg(rm.code, ', ' order by rm.code) from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id
           where rr.reservation_id = s.reservation_id),
         r.check_in_date, r.check_out_date, r.status, s.actual_check_in_at, s.due_at, s.status,
         d.passport_last4, d.issuing_country, d.visa_type, d.entry_date, d.point_of_entry, d.arrival_card_no, d.stay_permitted_until,
         t.reference_no, t.reported_at, t.evidence_path, t.confirmed_at
  from public.tm30_status s
  join public.guests g on g.id = s.guest_id
  join public.reservations r on r.id = s.reservation_id
  join public.reservation_guests rg on rg.reservation_id = s.reservation_id and rg.guest_id = s.guest_id
  left join public.guest_documents d on d.guest_id = s.guest_id and d.doc_type = 'passport'
  left join public.tm30_reports t on t.reservation_id = s.reservation_id and t.guest_id = s.guest_id
  where s.property_id = p_property
    and (r.check_out_date >= p_from or (t.confirmed_at is null and r.status = 'checked_in'))
  order by (s.status = 'reported'), s.due_at nulls last, r.check_in_date, g.full_name;
end $$;

-- Save the guest's nationality and passport details in one step.
-- Blank passport number = keep the one already stored.
create or replace function public.save_tm30_info(p_reservation uuid, p_guest uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; g record; d record; nat text; pass text; country text; entry date; until date;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select gu.* into g from public.guests gu join public.reservation_guests rg on rg.guest_id = gu.id
   where rg.reservation_id = r.id and gu.id = p_guest;
  if not found then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;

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

-- Record that the owner HAS reported on the official system (never automatic).
create or replace function public.confirm_tm30(p_reservation uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; tid uuid; ref text := nullif(trim(p_reference), '');
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.reservation_guests where reservation_id = r.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  if p_evidence is not null and split_part(p_evidence, '/', 1) <> r.property_id::text then
    raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  insert into public.tm30_reports(property_id, reservation_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (r.property_id, r.id, p_guest, p_reported_at, ref, p_evidence, auth.uid(), now())
  on conflict (reservation_id, guest_id) do update set reported_at = excluded.reported_at,
    reference_no = excluded.reference_no, evidence_path = coalesce(excluded.evidence_path, public.tm30_reports.evidence_path),
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(r.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest));
  return tid;
end $$;

-- Owner's link to the official reporting website (HostFlow does not guess it).
create or replace function public.set_tm30_portal(p_property uuid, p_url text)
returns void language plpgsql security definer set search_path = '' as $$
declare u text := nullif(trim(p_url), '');
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if u is not null and (u !~ '^https://[^\s/]+\.[^\s]+$' or length(u) > 300) then
    raise exception 'link must start with https://' using errcode = 'P0001'; end if;
  update public.properties set tm30_portal_url = u where id = p_property;
  perform private.audit(p_property, 'set_tm30_portal', 'properties', p_property::text, null, jsonb_build_object('url', u));
end $$;

-- Private storage for TM.30 evidence (screenshot / PDF of the official confirmation).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('tm30', 'tm30', false, 8388608, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
    on conflict (id) do nothing;
    execute 'drop policy if exists hf_tm30_read on storage.objects';
    execute 'drop policy if exists hf_tm30_write on storage.objects';
    execute $p$create policy hf_tm30_read on storage.objects for select to authenticated using (
      bucket_id = 'tm30' and private.can(private.try_uuid(split_part(name, '/', 1)), 'tm30'))$p$;
    execute $p$create policy hf_tm30_write on storage.objects for insert to authenticated with check (
      bucket_id = 'tm30' and private.can(private.try_uuid(split_part(name, '/', 1)), 'tm30'))$p$;
  end if;
end $$;

revoke all on function public.tm30_list(uuid, date), public.save_tm30_info(uuid, uuid, jsonb),
  public.confirm_tm30(uuid, uuid, text, timestamptz, text), public.set_tm30_portal(uuid, text) from public, anon;
grant execute on function public.tm30_list(uuid, date), public.save_tm30_info(uuid, uuid, jsonb),
  public.confirm_tm30(uuid, uuid, text, timestamptz, text), public.set_tm30_portal(uuid, text) to authenticated;
-- passport details are written only through save_tm30_info / set_passport
revoke execute on function public.set_passport(uuid, text, char, text, date, text, text, date) from anon, public;

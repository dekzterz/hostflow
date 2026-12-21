-- สัญญาและเอกสาร: every rental contract found, kept per room, with the original file (Word or PDF)
-- and a PDF copy for viewing on the web. Nothing is re-typed or re-created: the original file is kept as is.
-- Groups: current tenant / previous tenant / waiting for review. "Expired" is worked out from the end date.

-- 1. Files: Word originals for contracts, and a restricted kind that only the owner can open
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check
  check (kind in ('slip','id_photo','contract','meter_photo','brand_image','repair_photo','restricted_doc'));
alter table public.secure_files drop constraint if exists secure_files_mime_check;
alter table public.secure_files add constraint secure_files_mime_check
  check (mime in ('image/jpeg','image/png','image/webp','application/pdf') or (kind in ('contract','restricted_doc') and mime in
         ('application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document')));
alter table public.secure_files drop constraint if exists secure_files_size_bytes_check;
alter table public.secure_files add constraint secure_files_size_bytes_check
  check (size_bytes >= 1 and size_bytes <= case when kind in ('contract','restricted_doc') then 10485760 else 3145728 end);

create or replace function private.store_file(p_property uuid, p_kind text, p_mime text, p_b64 text, p_purge date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare raw bytea; fid uuid;
begin
  if p_b64 is null or p_b64 = '' then return null; end if;
  begin raw := decode(p_b64, 'base64'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if length(raw) > (case when p_kind in ('contract','restricted_doc') then 10485760 else 3145728 end) then raise exception 'file is too large' using errcode = 'P0001'; end if;
  if not (p_mime in ('image/jpeg','image/png','image/webp','application/pdf')
          or (p_kind in ('contract','restricted_doc') and p_mime in ('application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'))) then
    raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc, purge_after)
  values (p_property, p_kind, p_mime, length(raw), extensions.digest(raw, 'sha256'),
          extensions.pgp_sym_encrypt_bytea(raw, private.data_key()), p_purge)
  returning id into fid;
  return fid;
end $$;

create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    when 'restricted_doc' then private.is_owner(f.property_id)
                    when 'meter_photo' then private.is_member(f.property_id)
                    when 'brand_image' then private.is_member(f.property_id)
                    when 'repair_photo' then private.is_member(f.property_id)
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  if f.kind <> 'brand_image' then
    perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  end if;
  return jsonb_build_object('mime', f.mime, 'kind', f.kind,
                            'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- 2. Documents per room
create table public.room_documents (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  room_code        text not null,
  lease_id         uuid,
  category         text not null check (category in ('current','previous','review')),
  restricted       boolean not null default false,          -- owner only (e.g. a passport number inside)
  title            text not null check (length(btrim(title)) between 1 and 200),
  tenant_name      text check (length(tenant_name) <= 200),
  period_from      date,
  period_to        date,
  monthly_rent     numeric(12,2) check (monthly_rent is null or monthly_rent >= 0),
  deposit_amount   numeric(12,2) check (deposit_amount is null or deposit_amount >= 0),
  original_file_id uuid not null,
  original_name    text check (length(original_name) <= 200),
  pdf_file_id      uuid,
  note             text check (length(note) <= 1000),
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  removed_at       timestamptz,
  removed_reason   text,
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, original_file_id) references public.secure_files(property_id, id),
  foreign key (property_id, pdf_file_id) references public.secure_files(property_id, id),
  check (period_to is null or period_from is null or period_to >= period_from),
  check (removed_at is null or length(btrim(coalesce(removed_reason, ''))) > 0)
);
create index on public.room_documents (property_id, room_code);

alter table public.room_documents enable row level security;
alter table public.room_documents force row level security;
create policy rdoc_read on public.room_documents for select to authenticated
  using (private.can(property_id, 'contracts') and ((category <> 'review' and not restricted) or private.is_owner(property_id)));
revoke all on public.room_documents from anon, authenticated;
grant select on public.room_documents to authenticated;
create trigger audit_room_documents after insert or update or delete on public.room_documents
  for each row execute function private.audit_row();

-- 3. Add a document (from the room page). p: {room, category, title, tenant_name, period_from, period_to,
--    monthly_rent, deposit_amount, lease_id, note, original: {mime, b64, name}, pdf: {mime, b64}}
create or replace function public.room_document_add(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare room text := btrim(coalesce(p->>'room', '')); cat text := coalesce(nullif(p->>'category', ''), 'current');
        restr boolean := coalesce((p->>'restricted')::boolean, false); k text; ofid uuid; pfid uuid; did uuid; lid uuid;
        omime text := p->'original'->>'mime';
begin
  if not private.can(p_property, 'contracts') then raise exception 'forbidden' using errcode = '42501'; end if;
  if (cat = 'review' or restr) and not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if cat not in ('current','previous','review') then raise exception 'invalid' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = room) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  lid := private.try_uuid(p->>'lease_id');
  if lid is not null and not exists (select 1 from public.leases l join public.rooms r on r.id = l.room_id
                                     where l.id = lid and l.property_id = p_property and r.code = room) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  k := case when cat = 'review' or restr then 'restricted_doc' else 'contract' end;
  ofid := private.store_file(p_property, k, omime, p->'original'->>'b64', null);
  if ofid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if omime = 'application/pdf' then pfid := ofid;
  elsif p->'pdf' is not null and p->'pdf'->>'b64' is not null then
    if p->'pdf'->>'mime' <> 'application/pdf' then raise exception 'invalid file' using errcode = 'P0001'; end if;
    pfid := private.store_file(p_property, k, 'application/pdf', p->'pdf'->>'b64', null);
  end if;
  insert into public.room_documents(property_id, room_code, lease_id, category, restricted, title, tenant_name, period_from, period_to,
      monthly_rent, deposit_amount, original_file_id, original_name, pdf_file_id, note)
  values (p_property, room, lid, cat, restr,
      coalesce(nullif(btrim(p->>'title'), ''), 'สัญญาเช่า'), nullif(btrim(p->>'tenant_name'), ''),
      nullif(p->>'period_from', '')::date, nullif(p->>'period_to', '')::date,
      private.money_or_null(p->>'monthly_rent'), private.money_or_null(p->>'deposit_amount'),
      ofid, left(nullif(btrim(p->'original'->>'name'), ''), 200), pfid, nullif(btrim(p->>'note'), ''))
  returning id into did;
  return did;
end $$;
revoke all on function public.room_document_add(uuid, jsonb) from public, anon;
grant execute on function public.room_document_add(uuid, jsonb) to authenticated;

-- 4. Owner moves a document between groups (e.g. review -> previous). Never deletes; hiding needs a reason.
create or replace function public.room_document_set(p_doc uuid, p_category text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare d record;
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_category = 'hidden' then
    if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.room_documents set removed_at = now(), removed_reason = btrim(p_reason) where id = d.id and removed_at is null;
  elsif p_category in ('current','previous','review') then
    update public.room_documents set category = p_category, removed_at = null, removed_reason = null where id = d.id;
  else raise exception 'invalid' using errcode = 'P0001'; end if;
end $$;
revoke all on function public.room_document_set(uuid, text, text) from public, anon;
grant execute on function public.room_document_set(uuid, text, text) to authenticated;

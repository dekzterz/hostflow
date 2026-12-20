-- HostFlow รูปและโลโก้ของที่พัก: อัปเกรดฐานข้อมูลที่ติดตั้งค่าไฟทั้งอาคารแล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0018* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261228000018_property_images.sql =====
-- =====================================================================
-- HostFlow · Property pictures (logo, cover photo, room photos)
--   * the owner / admin uploads and changes them in Settings; no code change needed
--   * stored encrypted in secure_files like every other file; only staff of the property can see them
--   * one live picture per slot (logo, cover, each room); replacing deletes the old file
--   * pictures of the building are not personal data: reading them is not written to the audit log
--     (changes are), so the log is not flooded on every page view
-- =====================================================================

alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check
  check (kind in ('slip','id_photo','contract','meter_photo','brand_image'));

create table if not exists public.property_images (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  slot         text not null check (slot in ('logo','cover','room')),
  room_id      uuid,
  file_id      uuid not null,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  check ((slot = 'room') = (room_id is not null)),
  foreign key (property_id, room_id) references public.rooms(property_id, id) on delete cascade,
  foreign key (property_id, file_id) references public.secure_files(property_id, id) on delete cascade
);
create unique index if not exists one_property_image on public.property_images (property_id, slot, coalesce(room_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.property_images enable row level security;
alter table public.property_images force row level security;
drop policy if exists property_images_read on public.property_images;
create policy property_images_read on public.property_images for select to authenticated using (private.is_member(property_id));
revoke all on public.property_images from anon, authenticated;
grant select on public.property_images to authenticated;

-- Upload or replace one picture (settings permission: owner / admin)
create or replace function public.set_property_image(p_property uuid, p_slot text, p_room uuid, p_mime text, p_b64 text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare old record; fid uuid; iid uuid;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_slot not in ('logo','cover','room') then raise exception 'invalid picture' using errcode = 'P0001'; end if;
  if (p_slot = 'room') <> (p_room is not null) then raise exception 'invalid picture' using errcode = 'P0001'; end if;
  if p_room is not null and not exists (select 1 from public.rooms where id = p_room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if p_mime not in ('image/jpeg','image/png','image/webp') then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if nullif(p_b64, '') is null then raise exception 'please choose a picture' using errcode = 'P0001'; end if;
  fid := private.store_file(p_property, 'brand_image', p_mime, p_b64, null);
  select * into old from public.property_images
   where property_id = p_property and slot = p_slot and room_id is not distinct from p_room;
  if found then
    delete from public.property_images where id = old.id;
    delete from public.secure_files where id = old.file_id and kind = 'brand_image';
  end if;
  insert into public.property_images(property_id, slot, room_id, file_id) values (p_property, p_slot, p_room, fid)
  returning id into iid;
  perform private.audit(p_property, 'set_property_image', 'property_images', iid::text,
    case when old.id is not null then jsonb_build_object('file_id', old.file_id) end,
    jsonb_build_object('slot', p_slot, 'room_id', p_room, 'file_id', fid));
  return iid;
end $$;

-- Remove one picture (the file is deleted too)
create or replace function public.remove_property_image(p_property uuid, p_slot text, p_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare old record;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into old from public.property_images
   where property_id = p_property and slot = p_slot and room_id is not distinct from p_room;
  if not found then return; end if;
  delete from public.property_images where id = old.id;
  delete from public.secure_files where id = old.file_id and kind = 'brand_image';
  perform private.audit(p_property, 'remove_property_image', 'property_images', old.id::text,
    jsonb_build_object('slot', p_slot, 'room_id', p_room, 'file_id', old.file_id), null);
end $$;

-- Reading a file: building pictures for any staff member, not logged on every view; the rest as before
create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    when 'meter_photo' then private.is_member(f.property_id)
                    when 'brand_image' then private.is_member(f.property_id)
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  if f.kind <> 'brand_image' then
    perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  end if;
  return jsonb_build_object('mime', f.mime, 'kind', f.kind,
                            'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

drop trigger if exists audit_property_images on public.property_images;
create trigger audit_property_images after insert or update or delete on public.property_images
  for each row execute function private.audit_row();

revoke all on function public.set_property_image(uuid, text, uuid, text, text), public.remove_property_image(uuid, text, uuid),
  public.file_get(uuid) from public, anon;
grant execute on function public.set_property_image(uuid, text, uuid, text, text), public.remove_property_image(uuid, text, uuid),
  public.file_get(uuid) to authenticated;
commit;
select 'HostFlow property pictures upgrade OK' as result;

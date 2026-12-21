-- HostFlow โลโก้ภาษาไทย/อังกฤษ: อัปเกรดฐานข้อมูลที่ติดตั้งรูปและโลโก้แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0019* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261229000019_logo_languages.sql =====
-- =====================================================================
-- HostFlow · Logo per language
--   'logo'    = Thai logo (also used when there is no English logo)
--   'logo_en' = English logo (optional)
-- Logos may be wide (not square); the screen keeps their shape.
-- =====================================================================

alter table public.property_images drop constraint if exists property_images_slot_check;
alter table public.property_images add constraint property_images_slot_check check (slot in ('logo','logo_en','cover','room'));

create or replace function public.set_property_image(p_property uuid, p_slot text, p_room uuid, p_mime text, p_b64 text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare old record; fid uuid; iid uuid;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_slot not in ('logo','logo_en','cover','room') then raise exception 'invalid picture' using errcode = 'P0001'; end if;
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

revoke all on function public.set_property_image(uuid, text, uuid, text, text) from public, anon;
grant execute on function public.set_property_image(uuid, text, uuid, text, text) to authenticated;
commit;
select 'HostFlow logo languages upgrade OK' as result;

-- "ข้อมูลรอตรวจสอบ": things in the old files that do not agree, or that have no evidence yet.
-- The source values stay as they are. Marking an item checked only records the owner's note; it never changes data.
create table public.review_items (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  topic         text not null check (topic in ('amount','meter','contract','tenant','file','deposit','other')),
  room_code     text,
  period_month  date check (period_month is null or extract(day from period_month) = 1),
  title         text not null check (length(title) between 1 and 200),
  detail        text check (length(detail) <= 1000),
  source        text check (length(source) <= 300),       -- file / sheet name, never a path
  status        text not null default 'open' check (status in ('open','checked')),
  note          text check (length(note) <= 1000),
  checked_by    uuid,
  checked_at    timestamptz,
  created_at    timestamptz not null default now()
);
create unique index review_items_once on public.review_items (property_id, topic, coalesce(room_code, ''), coalesce(period_month, '1900-01-01'), title);
create index on public.review_items (property_id, status);

alter table public.review_items enable row level security;
alter table public.review_items force row level security;
create policy ri_read on public.review_items for select to authenticated using (private.is_owner(property_id));
revoke all on public.review_items from anon, authenticated;
grant select on public.review_items to authenticated;

create trigger audit_review_items after insert or update or delete on public.review_items
  for each row execute function private.audit_row();

-- Owner marks an item as checked (with a note), or opens it again. Data is not changed by this.
create or replace function public.review_item_set(p_item uuid, p_checked boolean, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  select * into r from public.review_items where id = p_item for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(r.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_checked and nullif(btrim(coalesce(p_note, '')), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.review_items
     set status = case when p_checked then 'checked' else 'open' end,
         note = case when p_checked then left(btrim(p_note), 1000) else r.note end,
         checked_by = case when p_checked then auth.uid() end,
         checked_at = case when p_checked then now() end
   where id = r.id;
end $$;
revoke all on function public.review_item_set(uuid, boolean, text) from public, anon;
grant execute on function public.review_item_set(uuid, boolean, text) to authenticated;

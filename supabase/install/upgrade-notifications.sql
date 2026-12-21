-- HostFlow ศูนย์การแจ้งเตือน: อัปเกรดฐานข้อมูลที่ติดตั้งโลโก้ไทย/อังกฤษแล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0020* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261230000020_notification_states.sql =====
-- =====================================================================
-- HostFlow · Notification centre: "read" and "done" kept apart
--   * alerts themselves are worked out from live data (TM.30, meters, bills, slips...);
--     this table only remembers what each person has read and what is done
--   * "read" is per person (my bell badge); "done" is shared by the property's staff
--   * no guest or tenant data is stored here, only an alert key such as 'meter:2026-12'
--   * rows older than 120 days are removed automatically (keep only what is needed)
-- =====================================================================

create table if not exists public.notification_states (
  property_id  uuid not null references public.properties(id) on delete cascade,
  user_id      uuid not null default auth.uid(),
  key          text not null check (key ~ '^[a-z0-9][a-z0-9:_-]{0,79}$'),
  read_at      timestamptz,
  done_at      timestamptz,
  updated_at   timestamptz not null default now(),
  primary key (property_id, user_id, key)
);
alter table public.notification_states enable row level security;
alter table public.notification_states force row level security;
drop policy if exists notification_states_read on public.notification_states;
-- staff of the property see the states so "done" is shared; nobody sees other properties
create policy notification_states_read on public.notification_states for select to authenticated
  using (private.is_member(property_id));
revoke all on public.notification_states from anon, authenticated;
grant select on public.notification_states to authenticated;

-- Mark one or more alerts read / unread or done / not done. A null flag leaves that part unchanged.
create or replace function public.set_notification_state(p_property uuid, p_keys text[], p_read boolean, p_done boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  if auth.uid() is null or not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_keys is null or cardinality(p_keys) = 0 or cardinality(p_keys) > 50 then raise exception 'invalid notification' using errcode = 'P0001'; end if;
  foreach k in array p_keys loop
    if k is null or k !~ '^[a-z0-9][a-z0-9:_-]{0,79}$' then raise exception 'invalid notification' using errcode = 'P0001'; end if;
    insert into public.notification_states(property_id, user_id, key, read_at, done_at)
    values (p_property, auth.uid(), k,
            case when p_read or p_done then now() end,
            case when p_done then now() end)
    on conflict (property_id, user_id, key) do update set
      read_at = case when p_read is null then public.notification_states.read_at
                     when p_read then coalesce(public.notification_states.read_at, now()) else null end,
      done_at = case when p_done is null then public.notification_states.done_at
                     when p_done then coalesce(public.notification_states.done_at, now()) else null end,
      updated_at = now();
    -- "not done" is shared: clear it for everyone in the property
    if p_done is false then
      update public.notification_states set done_at = null, updated_at = now()
       where property_id = p_property and key = k and done_at is not null;
    end if;
  end loop;
  -- marking done also counts as read for me
  if p_done then
    update public.notification_states set read_at = coalesce(read_at, now())
     where property_id = p_property and user_id = auth.uid() and key = any(p_keys);
  end if;
  delete from public.notification_states where property_id = p_property and updated_at < now() - interval '120 days';
end $$;
revoke all on function public.set_notification_state(uuid, text[], boolean, boolean) from public, anon;
grant execute on function public.set_notification_state(uuid, text[], boolean, boolean) to authenticated;
commit;
select 'HostFlow notifications upgrade OK' as result;

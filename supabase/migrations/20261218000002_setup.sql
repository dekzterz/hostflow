-- HostFlow · Phase 1B/1C · account bootstrap and Initial Setup Wizard support
-- No real data and no secrets in this file.

-- Every new login gets a profile row (language/theme preferences).
create or replace function private.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles(id, full_name) values (new.id, new.raw_user_meta_data ->> 'full_name')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- Wizard step 1: the signed-in user creates their property and becomes its Owner.
-- Real properties are always is_demo = false; demo data is only loaded by supabase/seed/demo.sql
-- into the Development project.
-- Phase 1 limit: one owned property per user (multi-property comes with SaaS, Phase 3).
create or replace function public.create_property(p_name text, p_province text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); org uuid; prop uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'property name is required' using errcode = '22023'; end if;
  if exists (select 1 from public.memberships where user_id = uid and role = 'owner') then
    raise exception 'this account already owns a property' using errcode = 'P0001';
  end if;
  insert into public.organizations(name) values (btrim(p_name)) returning id into org;
  insert into public.properties(organization_id, name, province, is_demo)
    values (org, btrim(p_name), nullif(btrim(p_province), ''), false) returning id into prop;
  insert into public.memberships(property_id, user_id, role) values (prop, uid, 'owner');
  perform private.audit(prop, 'create_property', 'properties', prop::text, null, null);
  return prop;
end $$;

-- Final wizard step: owner switches the property to "in use".
-- Requires at least one active room; opening stock may be counted later (the app reminds).
create or replace function public.complete_setup(p_property uuid, p_go_live date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where property_id = p_property and status = 'active') then
    raise exception 'add at least one room first' using errcode = 'P0001';
  end if;
  update public.properties
     set setup_completed_at = coalesce(setup_completed_at, now()),
         go_live_on = coalesce(p_go_live, (now() at time zone timezone)::date)
   where id = p_property;
  perform private.audit(p_property, 'complete_setup', 'properties', p_property::text, null, null);
end $$;

-- One call returns what the app shell needs for the signed-in user (no guest data).
create or replace function public.my_properties()
returns table (property_id uuid, name text, is_demo boolean, role public.member_role,
               permissions jsonb, setup_completed_at timestamptz, go_live_on date)
language sql stable security definer set search_path = '' as $$
  select p.id, p.name, p.is_demo, m.role, m.permissions, p.setup_completed_at, p.go_live_on
  from public.memberships m join public.properties p on p.id = m.property_id
  where m.user_id = auth.uid()
  order by p.created_at
$$;

revoke all on function public.create_property(text, text) from public, anon;
revoke all on function public.complete_setup(uuid, date) from public, anon;
revoke all on function public.my_properties() from public, anon;
grant execute on function public.create_property(text, text) to authenticated;
grant execute on function public.complete_setup(uuid, date) to authenticated;
grant execute on function public.my_properties() to authenticated;

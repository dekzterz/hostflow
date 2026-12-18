-- HostFlow · Phase 1C · team members (Owner grants Admin/Housekeeping access)
-- The person must already have an account (they sign up, or the Owner adds the user in
-- Supabase Dashboard -> Authentication when public sign-up is turned off in Production).

create or replace function public.list_members(p_property uuid)
returns table (user_id uuid, email text, role public.member_role, permissions jsonb, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.user_id, u.email::text, m.role, m.permissions, m.created_at
  from public.memberships m join auth.users u on u.id = m.user_id
  where m.property_id = p_property and private.is_owner(p_property)
  order by m.created_at
$$;

create or replace function private.clean_permissions(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, true), '{}'::jsonb)
  from jsonb_each(coalesce(p, '{}'::jsonb)) e(k, v)
  where k in ('bookings','guests','finance_view','finance_edit','inventory_edit','tm30','locker_pin','settings')
    and v = 'true'::jsonb
$$;

create or replace function public.add_member(p_property uuid, p_email text, p_role public.member_role, p_permissions jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role = 'owner' then raise exception 'only one owner per property in Phase 1' using errcode = 'P0001'; end if;
  select id into uid from auth.users where lower(email) = lower(btrim(p_email));
  if uid is null then raise exception 'no account with this email yet' using errcode = 'P0002'; end if;
  if exists (select 1 from public.memberships where property_id = p_property and user_id = uid) then
    raise exception 'already a member' using errcode = 'P0001';
  end if;
  insert into public.memberships(property_id, user_id, role, permissions)
  values (p_property, uid, p_role, case when p_role = 'admin' then private.clean_permissions(p_permissions) else '{}'::jsonb end);
  perform private.audit(p_property, 'add_member', 'memberships', uid::text, null,
                        jsonb_build_object('role', p_role, 'permissions', p_permissions));
  return uid;
end $$;

create or replace function public.update_member(p_property uuid, p_user uuid, p_role public.member_role, p_permissions jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_user = auth.uid() or p_role = 'owner' then raise exception 'cannot change the owner' using errcode = 'P0001'; end if;
  update public.memberships
     set role = p_role,
         permissions = case when p_role = 'admin' then private.clean_permissions(p_permissions) else '{}'::jsonb end
   where property_id = p_property and user_id = p_user and role <> 'owner';
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;
  perform private.audit(p_property, 'update_member', 'memberships', p_user::text, null,
                        jsonb_build_object('role', p_role, 'permissions', p_permissions));
end $$;

create or replace function public.remove_member(p_property uuid, p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'cannot remove the owner' using errcode = 'P0001'; end if;
  delete from public.memberships where property_id = p_property and user_id = p_user and role <> 'owner';
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;
  perform private.audit(p_property, 'remove_member', 'memberships', p_user::text, null, null);
end $$;

revoke all on function public.list_members(uuid) from public, anon;
revoke all on function public.add_member(uuid, text, public.member_role, jsonb) from public, anon;
revoke all on function public.update_member(uuid, uuid, public.member_role, jsonb) from public, anon;
revoke all on function public.remove_member(uuid, uuid) from public, anon;
grant execute on function public.list_members(uuid) to authenticated;
grant execute on function public.add_member(uuid, text, public.member_role, jsonb) to authenticated;
grant execute on function public.update_member(uuid, uuid, public.member_role, jsonb) to authenticated;
grant execute on function public.remove_member(uuid, uuid) to authenticated;

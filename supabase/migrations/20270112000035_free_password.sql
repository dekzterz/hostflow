-- =====================================================================
-- HostFlow · Free password choice (2026-12-22, asked by the owner)
--   * Any password the person likes: no minimum length or character rules.
--     It only must not be empty, and at most 72 bytes (bcrypt limit).
--   * change_my_password now works for every account (email or username),
--     and asks for the current password unless it is the first change after
--     a temporary password. Passwords are only ever stored as bcrypt hashes.
-- =====================================================================
create or replace function private.check_password(p text)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if p is null or length(p) < 1 or octet_length(p) > 72 then
    raise exception 'password must be 1 to 72 bytes' using errcode = 'P0001'; end if;
end $$;

drop function if exists public.change_my_password(text);

create or replace function public.change_my_password(p_password text, p_current text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); a record; is_login boolean; prop uuid; need_current boolean;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  perform private.check_password(p_password);
  select * into a from public.login_accounts where user_id = uid;
  is_login := found;
  if is_login and a.suspended_at is not null then raise exception 'forbidden' using errcode = '42501'; end if;
  need_current := not (is_login and a.must_change);
  if need_current and not exists (
       select 1 from auth.users u where u.id = uid and u.encrypted_password is not null
         and u.encrypted_password = extensions.crypt(coalesce(p_current, ''), u.encrypted_password)) then
    raise exception 'wrong current password' using errcode = '28P01'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = uid;
  if is_login then
    update public.login_accounts set must_change = false, updated_at = now() where user_id = uid;
    prop := a.property_id;
  else
    select m.property_id into prop from public.memberships m where m.user_id = uid order by m.created_at limit 1;
  end if;
  if prop is not null then perform private.audit(prop, 'change_password', 'auth.users', uid::text, null, null); end if;
end $$;

revoke all on function public.change_my_password(text, text) from public, anon;
grant execute on function public.change_my_password(text, text) to authenticated;

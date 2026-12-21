-- User management for a single property: the Owner makes a username + temporary password for each helper
-- (for example Mom), sets what they may see, can reset the password or suspend the login, and nobody else
-- can sign up on their own. Existing accounts, members and tenant accounts are not changed.

-- 1. Public sign-up switch (closed by default; the old "register and wait for approval" flow is kept for later)
alter table public.app_settings add column if not exists allow_public_signup boolean not null default false;

create or replace function public.signup_open()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select allow_public_signup or not single_property from public.app_settings where id), true)
$$;
revoke all on function public.signup_open() from public;
grant execute on function public.signup_open() to anon, authenticated;

-- Blocks sign-up in the database too (not only by hiding the button). Owner-made logins pass with a flag.
create or replace function private.guard_signup()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if current_setting('hostflow.owner_login', true) = 'on' or public.signup_open() then return new; end if;
  raise exception 'sign-up is closed' using errcode = '42501';
end $$;
drop trigger if exists hostflow_guard_signup on auth.users;
create trigger hostflow_guard_signup before insert on auth.users for each row execute function private.guard_signup();

-- 2. Logins made by the Owner
create table if not exists public.login_accounts (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  property_id  uuid not null references public.properties(id) on delete cascade,
  username     text not null check (username ~ '^[a-z0-9][a-z0-9._-]{2,29}$'),
  display_name text not null check (length(btrim(display_name)) between 1 and 60),
  must_change  boolean not null default true,
  suspended_at timestamptz,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists login_accounts_username on public.login_accounts (lower(username));
alter table public.login_accounts enable row level security;
alter table public.login_accounts force row level security;
drop policy if exists login_accounts_read on public.login_accounts;
create policy login_accounts_read on public.login_accounts for select to authenticated
  using (user_id = auth.uid() or private.is_owner(property_id));
revoke all on public.login_accounts from public, anon, authenticated;
grant select on public.login_accounts to authenticated;

create or replace function private.login_email(p_username text)
returns text language sql immutable set search_path = '' as $$
  select lower(btrim(p_username)) || '@login.hostflow.invalid'
$$;

create or replace function private.check_password(p text)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if p is null or length(p) < 10 or length(p) > 72 then
    raise exception 'password must be 10 to 72 characters' using errcode = 'P0001'; end if;
end $$;

-- 3. Owner: make a login. The password is never stored in clear or written to the audit log.
create or replace function public.team_create_login(p_property uuid, p_username text, p_display_name text, p_password text,
                                                    p_role public.member_role, p_permissions jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare u text := lower(btrim(coalesce(p_username, ''))); uid uuid := gen_random_uuid(); em text;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role not in ('admin', 'housekeeping') then raise exception 'only admin or housekeeping' using errcode = 'P0001'; end if;
  if u !~ '^[a-z0-9][a-z0-9._-]{2,29}$' then raise exception 'invalid username' using errcode = 'P0001'; end if;
  perform private.check_password(p_password);
  em := private.login_email(u);
  if exists (select 1 from public.login_accounts where lower(username) = u) or exists (select 1 from auth.users where lower(email) = em) then
    raise exception 'username taken' using errcode = '23505'; end if;
  perform set_config('hostflow.owner_login', 'on', true);
  insert into auth.users(instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                         raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                         confirmation_token, recovery_token, email_change_token_new, email_change,
                         email_change_token_current, phone_change, phone_change_token, reauthentication_token)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
          extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}'::jsonb,
          jsonb_build_object('username', u, 'display_name', btrim(p_display_name)), now(), now(),
          '', '', '', '', '', '', '', '');
  insert into auth.identities(id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text, jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true),
          'email', null, now(), now());
  perform set_config('hostflow.owner_login', 'off', true);
  insert into public.login_accounts(user_id, property_id, username, display_name, created_by)
  values (uid, p_property, u, btrim(p_display_name), auth.uid());
  insert into public.memberships(property_id, user_id, role, permissions)
  values (p_property, uid, p_role, case when p_role = 'admin' then private.clean_permissions(p_permissions) else '{}'::jsonb end);
  perform private.audit(p_property, 'create_login', 'login_accounts', uid::text, null,
                        jsonb_build_object('username', u, 'role', p_role, 'permissions', p_permissions));
  return uid;
end $$;

-- 4. Owner: new temporary password (the person must change it at the next sign-in)
create or replace function public.team_reset_login(p_property uuid, p_user uuid, p_password text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.login_accounts where user_id = p_user and property_id = p_property) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  perform private.check_password(p_password);
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = p_user;
  delete from auth.refresh_tokens where user_id::text = p_user::text;
  delete from auth.sessions where user_id = p_user;
  update public.login_accounts set must_change = true, updated_at = now() where user_id = p_user;
  perform private.audit(p_property, 'reset_login', 'login_accounts', p_user::text, null, null);
end $$;

-- 5. Owner: suspend or allow again (signs the person out everywhere when suspended)
create or replace function public.team_suspend_login(p_property uuid, p_user uuid, p_suspend boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.login_accounts where user_id = p_user and property_id = p_property) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  update auth.users set banned_until = case when p_suspend then '2999-12-31 00:00:00+00'::timestamptz else null end, updated_at = now() where id = p_user;
  if p_suspend then
    delete from auth.refresh_tokens where user_id::text = p_user::text;
    delete from auth.sessions where user_id = p_user;
  end if;
  update public.login_accounts set suspended_at = case when p_suspend then now() else null end, updated_at = now() where user_id = p_user;
  perform private.audit(p_property, case when p_suspend then 'suspend_login' else 'unsuspend_login' end, 'login_accounts', p_user::text, null, null);
end $$;

-- 6. The person: change their own password (required after a temporary one)
create or replace function public.change_my_password(p_password text)
returns void language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); a record;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  perform private.check_password(p_password);
  select * into a from public.login_accounts where user_id = uid;
  if not found then raise exception 'use the reset link for email accounts' using errcode = 'P0001'; end if;
  if a.suspended_at is not null then raise exception 'forbidden' using errcode = '42501'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now() where id = uid;
  update public.login_accounts set must_change = false, updated_at = now() where user_id = uid;
  perform private.audit(a.property_id, 'change_password', 'login_accounts', uid::text, null, null);
end $$;

revoke all on function public.team_create_login(uuid, text, text, text, public.member_role, jsonb) from public, anon;
revoke all on function public.team_reset_login(uuid, uuid, text) from public, anon;
revoke all on function public.team_suspend_login(uuid, uuid, boolean) from public, anon;
revoke all on function public.change_my_password(text) from public, anon;
grant execute on function public.team_create_login(uuid, text, text, text, public.member_role, jsonb) to authenticated;
grant execute on function public.team_reset_login(uuid, uuid, text) to authenticated;
grant execute on function public.team_suspend_login(uuid, uuid, boolean) to authenticated;
grant execute on function public.change_my_password(text) to authenticated;

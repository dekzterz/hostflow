-- HostFlow · Guest messages on the booking page, bicycles per room (2026-12-23, asked by the owner)
--
-- Airbnb stays the place where messages are really sent. HostFlow builds the text from the booking (no AI for the standard
-- messages), the owner copies it, and presses "sent" herself. Copying is never treated as sending.
--   * bicycles: which room they belong to (101 has 2, 103 has 2 — set by the owner in Settings), where they are parked,
--     how to use / return them, and a lock code stored encrypted (written and revealed through functions only, audited).
--   * guest_message_log: what was marked as sent for a booking (template, when, by whom). Never sent by the system.
--   * guest_thread: guest messages the owner pasted in and the replies she chose, kept with the booking so the next reply
--     has the context. The owner can delete any line. No passport or ID data is ever stored here.

alter table public.bicycles
  add column if not exists room_id     uuid,
  add column if not exists parking     text check (parking is null or length(parking) <= 300),
  add column if not exists how_to      text check (how_to is null or length(how_to) <= 1000),
  add column if not exists code_enc    bytea,
  add column if not exists code_set_at timestamptz;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'bicycles_room_fk') then
    alter table public.bicycles add constraint bicycles_room_fk foreign key (property_id, room_id) references public.rooms(property_id, id);
  end if;
end $$;
-- the encrypted code is never readable or writable by a plain query: only the columns below are, the code goes through functions
revoke select, insert, update on public.bicycles from authenticated, anon;
grant select (id, property_id, name, status, room_id, parking, how_to, code_set_at) on public.bicycles to authenticated;
grant insert (property_id, name, status, room_id, parking, how_to) on public.bicycles to authenticated;
grant update (name, status, room_id, parking, how_to) on public.bicycles to authenticated;

create or replace function public.set_bicycle_code(p_bike uuid, p_code text)
returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.bicycles where id = p_bike;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(b.property_id, 'locker_pin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(p_code, '') = '' then
    update public.bicycles set code_enc = null, code_set_at = null where id = b.id;
  else
    if p_code !~ '^[0-9]{3,8}$' then raise exception 'invalid code' using errcode = 'P0001'; end if;
    update public.bicycles set code_enc = private.enc(p_code), code_set_at = now() where id = b.id;
  end if;
  perform private.audit(b.property_id, 'set_pin', 'bicycles', b.id::text, null, null);
end $$;

create or replace function public.reveal_bicycle_code(p_bike uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.bicycles where id = p_bike;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(b.property_id, 'locker_pin') then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(b.property_id, 'reveal_pin', 'bicycles', b.id::text, null, null);
  return case when b.code_enc is null then null else private.dec(b.code_enc) end;
end $$;

create table if not exists public.guest_message_log (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  reservation_id uuid not null,
  template       text not null check (template ~ '^[a-z_]{2,40}$'),
  sent_at        timestamptz not null default now(),
  sent_by        uuid default auth.uid(),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade
);
create index if not exists guest_message_log_res on public.guest_message_log (reservation_id, sent_at);

create table if not exists public.guest_thread (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  reservation_id uuid not null,
  direction      text not null check (direction in ('guest','host')),
  body           text not null check (length(btrim(body)) between 1 and 4000),
  created_at     timestamptz not null default now(),
  created_by     uuid default auth.uid(),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade
);
create index if not exists guest_thread_res on public.guest_thread (reservation_id, created_at);

alter table public.guest_message_log enable row level security; alter table public.guest_message_log force row level security;
alter table public.guest_thread enable row level security; alter table public.guest_thread force row level security;
drop policy if exists gml_all on public.guest_message_log;
drop policy if exists gt_all on public.guest_thread;
create policy gml_all on public.guest_message_log for all to authenticated
  using (private.can(property_id, 'bookings')) with check (private.can(property_id, 'bookings'));
create policy gt_all on public.guest_thread for all to authenticated
  using (private.can(property_id, 'bookings')) with check (private.can(property_id, 'bookings'));
revoke all on public.guest_message_log, public.guest_thread from anon;
revoke update on public.guest_message_log, public.guest_thread from authenticated;
grant select, insert, delete on public.guest_message_log, public.guest_thread to authenticated;

revoke all on function public.set_bicycle_code(uuid, text) from public, anon;
revoke all on function public.reveal_bicycle_code(uuid) from public, anon;
grant execute on function public.set_bicycle_code(uuid, text) to authenticated;
grant execute on function public.reveal_bicycle_code(uuid) to authenticated;

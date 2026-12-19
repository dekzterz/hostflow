-- =====================================================================
-- HostFlow Phase 2 — PROPOSAL ONLY (ร่าง ยังไม่ติดตั้ง)
-- Monthly rentals + Smart Online Check-in + TM.30 tracking + Import
--
-- This file is NOT in supabase/migrations/, so `supabase db push` and the
-- install scripts never run it. It becomes a migration only after the owner
-- approves the PRD ("HostFlow v2" doc). It is checked to compile on top of
-- migrations 0001-0008 with scripts/test-proposal.sh (local PostgreSQL only).
--
-- Design rules kept from Phase 1:
--   * every table carries property_id; RLS on every table (SaaS-ready)
--   * money numeric(12,2); dates in Asia/Bangkok; append-only history
--   * passport / ID numbers encrypted with private.enc(); never in audit_logs
--   * one occupancy table makes daily bookings and monthly leases unable to overlap
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Room types and rental mode
-- ---------------------------------------------------------------------
create type public.rental_mode   as enum ('daily','monthly','flex','storage');
create type public.lease_status  as enum ('draft','active','notice','ended','cancelled');
create type public.invoice_status as enum ('draft','issued','partial','paid','void');
create type public.checkin_status as enum ('submitted','approved','rejected');
create type public.tm30_state    as enum ('not_required','waiting_data','ready','reported','corrected','cancelled');

create table public.room_types (
  id                   uuid primary key default gen_random_uuid(),
  property_id          uuid not null references public.properties(id) on delete cascade,
  name                 text not null,
  rental_mode          public.rental_mode not null,
  default_rent         numeric(12,2) check (default_rent is null or default_rent >= 0),
  default_deposit      numeric(12,2) check (default_deposit is null or default_deposit >= 0),
  welcome_set_enabled  boolean not null default false,   -- monthly types stay false: no Welcome Set
  unique (property_id, name),
  unique (property_id, id)
);

alter table public.rooms
  add column room_type_id uuid,
  add column rental_mode  public.rental_mode not null default 'daily',
  add column floor        int,
  add column monthly_rent numeric(12,2) check (monthly_rent is null or monthly_rent >= 0),
  add foreign key (property_id, room_type_id) references public.room_types(property_id, id);

-- Welcome Set only for room types that allow it (daily rooms keep working as before).
create or replace function private.welcome_set_applies(p_room uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(t.welcome_set_enabled, r.rental_mode in ('daily','flex'))
  from public.rooms r left join public.room_types t on t.id = r.room_type_id
  where r.id = p_room
$$;

-- ---------------------------------------------------------------------
-- 2. Leases (monthly contracts) and their occupants
-- ---------------------------------------------------------------------
create table public.leases (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  room_id          uuid not null,
  lease_no         text not null,
  status           public.lease_status not null default 'draft',
  start_date       date not null,
  end_date         date,                         -- null = month-to-month
  move_out_date    date,                         -- actual date once known
  monthly_rent     numeric(12,2) not null check (monthly_rent >= 0),
  deposit_amount   numeric(12,2) not null default 0 check (deposit_amount >= 0),
  advance_rent     numeric(12,2) not null default 0 check (advance_rent >= 0),
  due_day          int not null default 5 check (due_day between 1 and 28),
  water_mode       text not null default 'flat' check (water_mode in ('flat','metered')),
  water_flat       numeric(12,2),
  common_fee       numeric(12,2) not null default 0,
  terms            text,
  renewed_from     uuid,
  pdf_path         text,                         -- private Storage, prefixed by property_id
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, renewed_from) references public.leases(property_id, id),
  check (end_date is null or end_date > start_date),
  check (move_out_date is null or move_out_date >= start_date),
  check (pdf_path is null or pdf_path like property_id::text || '/%'),
  unique (property_id, lease_no),
  unique (property_id, id)
);

create table public.lease_occupants (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  lease_id     uuid not null,
  guest_id     uuid not null,                    -- tenants reuse the guests table (one person record)
  is_primary   boolean not null default false,
  moved_in_on  date,
  moved_out_on date,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  unique (lease_id, guest_id)
);
create unique index one_primary_tenant on public.lease_occupants (lease_id) where is_primary;

-- ---------------------------------------------------------------------
-- 3. One occupancy table: daily bookings and leases cannot overlap
-- ---------------------------------------------------------------------
create table public.room_occupancies (
  id                   uuid primary key default gen_random_uuid(),
  property_id          uuid not null,
  room_id              uuid not null,
  reservation_room_id  uuid unique,
  lease_id             uuid unique,
  period               daterange not null,
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, reservation_room_id) references public.reservation_rooms(property_id, id) on delete cascade,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  check (num_nonnulls(reservation_room_id, lease_id) = 1),
  constraint no_overlap_daily_monthly exclude using gist (room_id with =, period with &&)
);

create or replace function private.sync_occ_reservation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.room_occupancies where reservation_room_id = coalesce(new.id, old.id);
  if tg_op <> 'DELETE' and new.active then
    insert into public.room_occupancies(property_id, room_id, reservation_room_id, period)
    values (new.property_id, new.room_id, new.id, daterange(new.check_in_date, new.check_out_date, '[)'));
  end if;
  return coalesce(new, old);
end $$;
create trigger occ_reservation after insert or update or delete on public.reservation_rooms
  for each row execute function private.sync_occ_reservation();

create or replace function private.sync_occ_lease()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.room_occupancies where lease_id = coalesce(new.id, old.id);
  if tg_op <> 'DELETE' and new.status in ('active','notice') then
    insert into public.room_occupancies(property_id, room_id, lease_id, period)
    values (new.property_id, new.room_id, new.id,
            daterange(new.start_date, coalesce(new.move_out_date, new.end_date), '[)'));
  end if;
  return coalesce(new, old);
end $$;
create trigger occ_lease after insert or update or delete on public.leases
  for each row execute function private.sync_occ_lease();

-- ---------------------------------------------------------------------
-- 4. Meters and readings (append-only; corrections supersede)
-- ---------------------------------------------------------------------
create table public.meters (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  room_id      uuid not null,
  kind         text not null check (kind in ('electric','water')),
  serial_no    text,
  active       boolean not null default true,
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  unique (property_id, id)
);
create unique index one_active_meter on public.meters (room_id, kind) where active;

create table public.meter_readings (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null,
  meter_id       uuid not null,
  period_month   date not null check (extract(day from period_month) = 1),
  reading        numeric(12,2) not null check (reading >= 0),
  photo_path     text check (photo_path is null or photo_path like property_id::text || '/%'),
  supersedes_id  uuid,                           -- correction points at the reading it replaces
  reason         text,
  read_by        uuid default auth.uid(),
  read_at        timestamptz not null default now(),
  foreign key (property_id, meter_id) references public.meters(property_id, id),
  foreign key (property_id, supersedes_id) references public.meter_readings(property_id, id),
  check (supersedes_id is null or length(trim(coalesce(reason,''))) > 0),
  unique (property_id, id)
);
create unique index one_superseder on public.meter_readings (supersedes_id) where supersedes_id is not null;
create trigger meter_readings_append_only before update or delete on public.meter_readings
  for each row execute function private.block_change();

-- Current reading per meter+month = the one nobody supersedes.
create view public.meter_readings_current with (security_invoker = true) as
  select r.* from public.meter_readings r
  where not exists (select 1 from public.meter_readings s where s.supersedes_id = r.id);

create table public.utility_rates (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  kind          text not null check (kind in ('electric','water')),
  room_id       uuid,                            -- null = whole property
  lease_id      uuid,                            -- contract-specific rate wins
  unit_price    numeric(12,2) not null check (unit_price >= 0),
  minimum_charge numeric(12,2) not null default 0,
  effective_from date not null,
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, lease_id) references public.leases(property_id, id)
);

-- ---------------------------------------------------------------------
-- 5. Monthly billing, payments, deposits
-- ---------------------------------------------------------------------
create table public.billing_runs (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  period_month  date not null check (extract(day from period_month) = 1),
  status        text not null default 'draft' check (status in ('draft','issued')),
  issued_at     timestamptz,
  created_by    uuid default auth.uid(),
  unique (property_id, period_month),
  unique (property_id, id)
);

create table public.invoice_sequences (
  property_id uuid primary key references public.properties(id) on delete cascade,
  next_no     bigint not null default 1
);

create table public.invoices (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  billing_run_id  uuid,
  lease_id        uuid not null,
  invoice_no      text,                          -- given at issue time, never reused
  period_month    date not null,
  due_date        date not null,
  status          public.invoice_status not null default 'draft',
  total           numeric(12,2) not null default 0 check (total >= 0),
  paid            numeric(12,2) not null default 0 check (paid >= 0),
  issued_at       timestamptz,
  void_reason     text,
  pdf_path        text,
  foreign key (property_id, billing_run_id) references public.billing_runs(property_id, id),
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  check (paid <= total),
  check (status <> 'void' or length(trim(coalesce(void_reason,''))) > 0),
  unique (property_id, invoice_no),
  unique (lease_id, period_month),               -- one bill per lease per month (no double billing)
  unique (property_id, id)
);

create table public.invoice_lines (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  invoice_id    uuid not null,
  kind          text not null check (kind in ('rent','electric','water','common','late_fee','damage','other','discount')),
  description   text not null,
  quantity      numeric(12,2) not null default 1,
  unit_price    numeric(12,2) not null,
  amount        numeric(12,2) not null,
  meter_reading_id uuid,
  prorate_days  int,                             -- days charged when prorated
  prorate_base  int,                             -- days in that month
  foreign key (property_id, invoice_id) references public.invoices(property_id, id) on delete cascade,
  foreign key (property_id, meter_reading_id) references public.meter_readings(property_id, id),
  check (kind = 'discount' or amount >= 0)
);

-- Lines are frozen once the invoice is issued.
create or replace function private.freeze_invoice_lines()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.invoices i where i.id = coalesce(new.invoice_id, old.invoice_id) and i.status <> 'draft') then
    raise exception 'invoice already issued; void it and issue a new one' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end $$;
create trigger invoice_lines_frozen before insert or update or delete on public.invoice_lines
  for each row execute function private.freeze_invoice_lines();

-- A payment (existing table) can be split across several invoices: partial payments.
alter table public.payments add column lease_id uuid,
  add foreign key (property_id, lease_id) references public.leases(property_id, id);

create table public.payment_allocations (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  payment_id   uuid not null,
  invoice_id   uuid not null,
  amount       numeric(12,2) not null check (amount > 0),
  created_at   timestamptz not null default now(),
  foreign key (property_id, payment_id) references public.payments(property_id, id),
  foreign key (property_id, invoice_id) references public.invoices(property_id, id),
  unique (payment_id, invoice_id)
);

create or replace function private.apply_allocation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare inv public.invoices;
begin
  select * into inv from public.invoices where id = new.invoice_id for update;
  if inv.status in ('draft','void') then raise exception 'invoice not payable'; end if;
  if inv.paid + new.amount > inv.total then raise exception 'payment exceeds balance'; end if;
  if (select coalesce(sum(a.amount),0) + new.amount from public.payment_allocations a where a.payment_id = new.payment_id)
     > (select p.amount from public.payments p where p.id = new.payment_id) then
    raise exception 'allocations exceed payment amount';
  end if;
  update public.invoices set paid = paid + new.amount,
    status = case when paid + new.amount = total then 'paid'::public.invoice_status else 'partial' end
  where id = new.invoice_id;
  return new;
end $$;
create trigger allocation_applies before insert on public.payment_allocations
  for each row execute function private.apply_allocation();
create trigger allocations_append_only before update or delete on public.payment_allocations
  for each row execute function private.block_change();

-- Deposits are a liability, never rent income: their own ledger.
create table public.deposit_ledger (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  lease_id     uuid not null,
  entry        text not null check (entry in ('received','deduct','refund','forfeit')),
  amount       numeric(12,2) not null check (amount > 0),
  payment_id   uuid,
  note         text,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, payment_id) references public.payments(property_id, id)
);
create trigger deposit_ledger_append_only before update or delete on public.deposit_ledger
  for each row execute function private.block_change();

create or replace function private.check_deposit_balance()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select coalesce(sum(case when entry = 'received' then amount else -amount end), 0)
      from public.deposit_ledger where lease_id = new.lease_id) < 0 then
    raise exception 'deposit balance cannot go below zero';
  end if;
  return new;
end $$;
create trigger deposit_non_negative after insert on public.deposit_ledger
  for each row execute function private.check_deposit_balance();

-- ---------------------------------------------------------------------
-- 6. Move-out and maintenance
-- ---------------------------------------------------------------------
create table public.move_outs (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null,
  lease_id         uuid not null unique,
  notice_date      date,
  move_out_date    date not null,
  final_invoice_id uuid,
  inspection       jsonb not null default '[]'::jsonb,  -- [{item, ok, note, photo_path, charge}]
  deposit_refund   numeric(12,2),
  status           text not null default 'open' check (status in ('open','completed')),
  completed_at     timestamptz,
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, final_invoice_id) references public.invoices(property_id, id)
);

create table public.maintenance_tickets (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  room_id      uuid,
  title        text not null,
  detail       text,
  status       text not null default 'open' check (status in ('open','in_progress','done','cancelled')),
  cost         numeric(12,2) check (cost is null or cost >= 0),
  blocks_room  boolean not null default false,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  done_at      timestamptz,
  foreign key (property_id, room_id) references public.rooms(property_id, id)
);

-- ---------------------------------------------------------------------
-- 7. Smart Online Check-in links (guest has no account)
--    Only the SHA-256 of the token is stored. The raw token (32 random bytes,
--    base64url) is shown once to the owner to share via Airbnb/LINE/WhatsApp/Email.
-- ---------------------------------------------------------------------
create table public.checkin_links (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  reservation_id  uuid,
  lease_id        uuid,
  token_hash      bytea not null unique,
  expected_guests int not null default 1 check (expected_guests between 1 and 20),
  expires_at      timestamptz not null,
  revoked_at      timestamptz,
  max_submissions int not null default 3,
  submissions     int not null default 0,
  opened_at       timestamptz,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  check (num_nonnulls(reservation_id, lease_id) = 1),   -- always tied to exactly one stay
  check (expires_at <= created_at + interval '60 days'),
  unique (property_id, id)
);

create table public.checkin_submissions (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  link_id         uuid not null,
  status          public.checkin_status not null default 'submitted',
  arrival_date    date,
  arrival_time    time,
  house_rules_ok  boolean not null check (house_rules_ok),
  privacy_ok      boolean not null check (privacy_ok),
  lang            text not null default 'th' check (lang in ('th','en')),
  reviewed_by     uuid,
  reviewed_at     timestamptz,
  reject_reason   text,
  submitted_at    timestamptz not null default now(),
  foreign key (property_id, link_id) references public.checkin_links(property_id, id),
  unique (property_id, id)
);

create table public.checkin_submission_guests (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null,
  submission_id    uuid not null,
  is_primary       boolean not null default false,
  first_name       text not null,
  middle_name      text,
  last_name        text not null,
  nationality      char(3) not null,
  gender           text not null check (gender in ('M','F','X')),
  birth_date       date not null,
  phone            text,
  id_kind          text not null check (id_kind in ('thai_id','passport')),
  id_no_enc        bytea not null,               -- encrypted Thai ID or passport number
  id_last4         text not null,
  doc_path         text check (doc_path is null or doc_path like property_id::text || '/%'),
  guest_id         uuid,                         -- set when the owner approves (linked/created)
  foreign key (property_id, submission_id) references public.checkin_submissions(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id)
);

-- Guest-side RPCs (anon). They reveal only the property name, room code and dates of
-- the ONE stay the token belongs to. Wrong / expired / revoked tokens all look the same.
create or replace function public.checkin_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; v jsonb;
begin
  select * into l from public.checkin_links
  where token_hash = extensions.digest(p_token, 'sha256')
    and revoked_at is null and expires_at > now() and submissions < max_submissions;
  if not found then return jsonb_build_object('ok', false); end if;
  update public.checkin_links set opened_at = coalesce(opened_at, now()) where id = l.id;
  select jsonb_build_object('ok', true, 'property', p.name, 'expected_guests', l.expected_guests,
           'kind', case when l.lease_id is null then 'daily' else 'monthly' end)
    into v from public.properties p where p.id = l.property_id;
  return v;
end $$;

create or replace function public.checkin_submit(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; sid uuid; g jsonb; n int := 0;
begin
  select * into l from public.checkin_links
  where token_hash = extensions.digest(p_token, 'sha256')
    and revoked_at is null and expires_at > now() and submissions < max_submissions
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if jsonb_array_length(coalesce(p->'guests','[]')) not between 1 and 20 then
    raise exception 'guests required';
  end if;
  insert into public.checkin_submissions(property_id, link_id, arrival_date, arrival_time, house_rules_ok, privacy_ok, lang)
  values (l.property_id, l.id, (p->>'arrival_date')::date, (p->>'arrival_time')::time,
          coalesce((p->>'house_rules_ok')::boolean, false), coalesce((p->>'privacy_ok')::boolean, false),
          coalesce(p->>'lang','th'))
  returning id into sid;
  for g in select * from jsonb_array_elements(p->'guests') loop
    n := n + 1;
    insert into public.checkin_submission_guests(property_id, submission_id, is_primary, first_name, middle_name,
      last_name, nationality, gender, birth_date, phone, id_kind, id_no_enc, id_last4)
    values (l.property_id, sid, n = 1, g->>'first_name', nullif(g->>'middle_name',''), g->>'last_name',
      upper(g->>'nationality'), g->>'gender', (g->>'birth_date')::date, nullif(g->>'phone',''),
      case when upper(g->>'nationality') = 'THA' then 'thai_id' else 'passport' end,
      private.enc(g->>'id_no'), right(g->>'id_no', 4));
  end loop;
  update public.checkin_links set submissions = submissions + 1 where id = l.id;
  -- notify the owner and admins who hold the tm30 flag (no personal data in the payload)
  insert into public.notifications(property_id, user_id, type, payload)
  select l.property_id, m.user_id, 'checkin_submitted', jsonb_build_object('submission_id', sid, 'guests', n)
  from public.memberships m
  where m.property_id = l.property_id
    and (m.role = 'owner' or (m.role = 'admin' and coalesce((m.permissions->>'tm30')::boolean, false)));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.checkin_open(text), public.checkin_submit(text, jsonb) from public;
grant execute on function public.checkin_open(text), public.checkin_submit(text, jsonb) to anon, authenticated;

-- Raw rows: never readable by anon; ID number column never selectable.
revoke all on public.checkin_links, public.checkin_submissions, public.checkin_submission_guests from anon;
revoke select on public.checkin_submission_guests from authenticated;
grant select (id, property_id, submission_id, is_primary, first_name, middle_name, last_name, nationality,
  gender, birth_date, phone, id_kind, id_last4, doc_path, guest_id) on public.checkin_submission_guests to authenticated;

-- ---------------------------------------------------------------------
-- 8. TM.30: monthly stays too, actual arrival time, deadline, history
--    No API to Immigration exists; staff report on tm30.immigration.go.th
--    and record the official reference number + evidence here.
-- ---------------------------------------------------------------------
alter table public.tm30_reports
  alter column reservation_id drop not null,
  add column lease_id     uuid,
  add column arrived_at   timestamptz,           -- actual arrival (starts the 24h clock)
  add column deadline_at  timestamptz,           -- always arrived_at + 24h (set by trigger below)
  add column state        public.tm30_state not null default 'waiting_data',
  add column batch_id     uuid,
  add column corrects_id  uuid,                  -- re-report after a wrong check-out date
  add foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  add constraint tm30_one_stay check (num_nonnulls(reservation_id, lease_id) = 1);

create or replace function private.tm30_deadline()
returns trigger language plpgsql as $$
begin
  new.deadline_at := new.arrived_at + interval '24 hours';   -- Immigration Act s.38
  return new;
end $$;
create trigger tm30_deadline before insert or update of arrived_at on public.tm30_reports
  for each row execute function private.tm30_deadline();

create table public.tm30_batches (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  exported_at   timestamptz not null default now(),
  exported_by   uuid default auth.uid(),
  file_format   text not null check (file_format in ('official_xlsx','review_csv')),
  row_count     int not null,
  unique (property_id, id)
);

create or replace view public.tm30_due with (security_invoker = true) as
  select t.id, t.property_id, t.reservation_id, t.lease_id, t.guest_id, t.state, t.arrived_at, t.deadline_at,
         (t.deadline_at - now()) as time_left,
         (t.state not in ('reported','corrected','not_required','cancelled') and t.deadline_at < now()) as overdue
  from public.tm30_reports t;

-- ---------------------------------------------------------------------
-- 9. Import from the legacy system (CSV / Excel) with preview
-- ---------------------------------------------------------------------
create table public.import_jobs (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  source        text not null,                   -- e.g. 'legacy_rooms', 'legacy_tenants', 'legacy_bookings'
  file_name     text not null,
  status        text not null default 'preview' check (status in ('preview','committed','discarded')),
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  committed_at  timestamptz,
  unique (property_id, id)
);

create table public.import_rows (
  id            bigint generated always as identity primary key,
  property_id   uuid not null,
  job_id        uuid not null,
  row_no        int not null,
  raw           jsonb not null,
  action        text not null check (action in ('create','update','skip_duplicate','error')),
  match_key     text,                            -- e.g. room code, phone hash, booking code
  message       text,
  foreign key (property_id, job_id) references public.import_jobs(property_id, id) on delete cascade
);

-- ---------------------------------------------------------------------
-- 10. Row Level Security
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['room_types','leases','lease_occupants','room_occupancies','meters','meter_readings',
    'utility_rates','billing_runs','invoice_sequences','invoices','invoice_lines','payment_allocations','deposit_ledger',
    'move_outs','maintenance_tickets','checkin_links','checkin_submissions','checkin_submission_guests',
    'tm30_batches','import_jobs','import_rows']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- read for members, write by permission flag
create policy rt_read  on public.room_types for select to authenticated using (private.is_member(property_id));
create policy rt_write on public.room_types for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy occ_read on public.room_occupancies for select to authenticated using (private.is_member(property_id));
create policy mt_read  on public.maintenance_tickets for select to authenticated using (private.is_member(property_id));
create policy mt_write on public.maintenance_tickets for all to authenticated using (private.is_member(property_id)) with check (private.is_member(property_id));
create policy meters_read on public.meters for select to authenticated using (private.is_member(property_id));
create policy meters_write on public.meters for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
-- housekeeping may record meter readings (walks the building) but never sees money
create policy mr_read  on public.meter_readings for select to authenticated using (private.is_member(property_id));
create policy mr_add   on public.meter_readings for insert to authenticated with check (private.is_member(property_id));

-- tenants & leases: guests permission (personal data)
create policy lease_rw on public.leases for all to authenticated using (private.can(property_id,'guests')) with check (private.can(property_id,'guests'));
create policy lo_rw    on public.lease_occupants for all to authenticated using (private.can(property_id,'guests')) with check (private.can(property_id,'guests'));
create policy mo_rw    on public.move_outs for all to authenticated using (private.can(property_id,'guests')) with check (private.can(property_id,'guests'));

-- money
do $$
declare t text;
begin
  foreach t in array array['utility_rates','billing_runs','invoice_sequences','invoices','invoice_lines','payment_allocations','deposit_ledger']
  loop
    execute format('create policy %I on public.%I for select to authenticated using (private.can(property_id, ''finance_view''))', t || '_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (private.can(property_id, ''finance_edit''))', t || '_ins', t);
    execute format('create policy %I on public.%I for update to authenticated using (private.can(property_id, ''finance_edit'')) with check (private.can(property_id, ''finance_edit''))', t || '_upd', t);
  end loop;
end $$;

-- check-in + TM.30: tm30 permission
create policy cl_rw on public.checkin_links for all to authenticated using (private.can(property_id,'tm30')) with check (private.can(property_id,'tm30'));
create policy cs_rw on public.checkin_submissions for all to authenticated using (private.can(property_id,'tm30')) with check (private.can(property_id,'tm30'));
create policy csg_rw on public.checkin_submission_guests for all to authenticated using (private.can(property_id,'tm30')) with check (private.can(property_id,'tm30'));
create policy tb_rw on public.tm30_batches for all to authenticated using (private.can(property_id,'tm30')) with check (private.can(property_id,'tm30'));

-- import: owner only
create policy ij_rw on public.import_jobs for all to authenticated using (private.is_owner(property_id)) with check (private.is_owner(property_id));
create policy ir_rw on public.import_rows for all to authenticated using (private.is_owner(property_id)) with check (private.is_owner(property_id));

-- audit every change on the sensitive tables (ID numbers stripped by name below)
do $$
declare t text;
begin
  foreach t in array array['leases','lease_occupants','invoices','payment_allocations','deposit_ledger','move_outs',
    'checkin_links','checkin_submissions','tm30_batches','import_jobs']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit_row()', 'audit_' || t, t);
  end loop;
end $$;

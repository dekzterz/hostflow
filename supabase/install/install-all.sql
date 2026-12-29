-- HostFlow: ติดตั้งฐานข้อมูลทั้งหมดในครั้งเดียว (วางใน Supabase SQL Editor แล้วกด Run)
-- สร้างจากไฟล์ใน supabase/migrations ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

-- ===== 20261218000001_init.sql =====
-- =====================================================================
-- HostFlow · Phase 1 · initial schema
-- Multi-tenant (organization -> property) from day one.
-- Every business table carries property_id and is protected by RLS.
-- Money: numeric(12,2). Quantities: numeric(12,2). Never float.
-- Secrets (locker PINs, passport numbers) are encrypted with a key
-- that lives in Supabase Vault (secret name: hostflow_data_key).
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists btree_gist with schema extensions;

create schema if not exists private;   -- helper functions, not exposed by the API
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- ---------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------
create type public.member_role      as enum ('owner','admin','housekeeping');
create type public.room_status      as enum ('active','maintenance','inactive');
create type public.booking_channel  as enum ('airbnb','direct','other');
create type public.booking_status   as enum ('confirmed','checked_in','checked_out','cancelled','no_show');
create type public.rule_basis       as enum ('per_guest_per_night','per_guest_per_stay','per_room_per_stay');
create type public.movement_type    as enum ('opening','receive','consume','adjust','reverse');
create type public.payment_kind     as enum ('deposit','payment','refund','channel_payout');
create type public.payment_method   as enum ('transfer','promptpay','cash','airbnb','other');
create type public.txn_type         as enum ('income','expense');
create type public.task_type        as enum ('prepare','clean');
create type public.task_status      as enum ('open','done','cancelled');
create type public.sync_status      as enum ('never','ok','error');
create type public.count_status     as enum ('draft','confirmed');

-- ---------------------------------------------------------------------
-- Tenancy & users
-- ---------------------------------------------------------------------
create table public.organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_at  timestamptz not null default now()
);

create table public.properties (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations(id) on delete restrict,
  name                  text not null,
  province              text,
  timezone              text not null default 'Asia/Bangkok',
  currency              char(3) not null default 'THB',
  check_in_time         time not null default '14:00',
  check_out_time        time not null default '12:00',
  -- Demo data may only ever live in a property flagged is_demo = true.
  is_demo               boolean not null default false,
  setup_completed_at    timestamptz,           -- set by the Initial Setup Wizard
  go_live_on            date,                  -- first day of real operation
  -- receipt header (snapshotted into each receipt when issued)
  legal_name            text,
  address               text,
  phone                 text,
  tax_id                text,
  receipt_payee_name    text,
  receipt_prefix        text not null default 'RN',
  logo_path             text,                  -- Storage path, private bucket
  default_airbnb_fee_pct numeric(5,2) not null default 0 check (default_airbnb_fee_pct between 0 and 100),
  forecast_occupancy_pct numeric(5,2) not null default 60 check (forecast_occupancy_pct between 0 and 100),
  tm30_portal_url       text,                  -- official URL, confirmed by the owner
  created_at            timestamptz not null default now()
);

create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  full_name   text,
  locale      text not null default 'th' check (locale in ('th','en')),
  theme       text not null default 'auto' check (theme in ('auto','light','dark')),
  created_at  timestamptz not null default now()
);

-- Admin permissions are granted by the owner, one flag at a time.
create table public.memberships (
  property_id  uuid not null references public.properties(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  role         public.member_role not null,
  permissions  jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  primary key (property_id, user_id)
);
create index on public.memberships (user_id);

-- ---------------------------------------------------------------------
-- Permission helpers (security definer, used inside RLS policies)
-- ---------------------------------------------------------------------
create or replace function private.role_in(p_property uuid)
returns public.member_role language sql stable security definer set search_path = '' as $$
  select m.role from public.memberships m
  where m.property_id = p_property and m.user_id = auth.uid()
$$;

create or replace function private.is_member(p_property uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
                 where m.property_id = p_property and m.user_id = auth.uid())
$$;

-- Owner: everything. Admin: only flags the owner switched on. Housekeeping: never via this.
-- Flags: bookings, guests, finance_view, finance_edit, inventory_edit, tm30, locker_pin, settings
create or replace function private.can(p_property uuid, p_perm text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((
    select case m.role
             when 'owner' then true
             when 'admin' then coalesce((m.permissions ->> p_perm)::boolean, false)
             else false end
    from public.memberships m
    where m.property_id = p_property and m.user_id = auth.uid()), false)
$$;

create or replace function private.is_owner(p_property uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(private.role_in(p_property) = 'owner', false)
$$;

-- Encryption key from Supabase Vault. The key is created by the owner, never by code.
create or replace function private.data_key()
returns text language plpgsql stable security definer set search_path = '' as $$
declare k text;
begin
  select decrypted_secret into k from vault.decrypted_secrets where name = 'hostflow_data_key';
  if k is null then raise exception 'hostflow_data_key is missing in Vault'; end if;
  return k;
end $$;

create or replace function private.enc(p text)
returns bytea language sql stable security definer set search_path = '' as $$
  select case when p is null then null else extensions.pgp_sym_encrypt(p, private.data_key()) end
$$;

create or replace function private.dec(p bytea)
returns text language sql stable security definer set search_path = '' as $$
  select case when p is null then null else extensions.pgp_sym_decrypt(p, private.data_key()) end
$$;

-- ---------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------
create table public.audit_logs (
  id           bigint generated always as identity primary key,
  property_id  uuid references public.properties(id) on delete cascade,
  actor_id     uuid,
  action       text not null,
  entity       text not null,
  entity_id    text,
  before       jsonb,
  after        jsonb,
  created_at   timestamptz not null default now()
);
create index on public.audit_logs (property_id, created_at desc);

create or replace function private.audit(p_property uuid, p_action text, p_entity text, p_id text, p_before jsonb, p_after jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.audit_logs(property_id, actor_id, action, entity, entity_id, before, after)
  values (p_property, auth.uid(), p_action, p_entity, p_id, p_before, p_after)
$$;

-- Generic row trigger: logs insert/update/delete. Sensitive columns are stripped.
create or replace function private.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare b jsonb; a jsonb; pid uuid;
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'pin_enc' - 'passport_no_enc' end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'pin_enc' - 'passport_no_enc' end;
  pid := coalesce((a ->> 'property_id')::uuid, (b ->> 'property_id')::uuid);
  perform private.audit(pid, lower(tg_op), tg_table_name, coalesce(a ->> 'id', b ->> 'id'), b, a);
  return coalesce(new, old);
end $$;

create or replace function private.block_change()
returns trigger language plpgsql as $$
begin
  raise exception '% is append-only', tg_table_name using errcode = 'P0001';
end $$;

create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function private.block_change();

-- ---------------------------------------------------------------------
-- Rooms, lockers, bicycles
-- ---------------------------------------------------------------------
create table public.rooms (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  code         text not null,
  name         text,
  max_guests   int not null check (max_guests between 1 and 50),
  status       public.room_status not null default 'active',
  sort_order   int not null default 0,
  unique (property_id, code),
  unique (property_id, id)
);

create table public.ical_feeds (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null references public.properties(id) on delete cascade,
  room_id         uuid not null,
  source          public.booking_channel not null default 'airbnb',
  url_enc         bytea,                     -- the feed URL is private: encrypted
  last_synced_at  timestamptz,
  last_status     public.sync_status not null default 'never',
  last_error      text,
  last_event_count int,
  foreign key (property_id, room_id) references public.rooms(property_id, id) on delete cascade,
  unique (room_id, source)
);

create table public.lockers (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  code         text not null,
  unique (property_id, code),
  unique (property_id, id)
);

create table public.bicycles (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  name         text not null,
  status       text not null default 'available' check (status in ('available','repair','inactive')),
  unique (property_id, id)
);

-- ---------------------------------------------------------------------
-- Guests (PII). Passport data lives in guest_documents, encrypted.
-- ---------------------------------------------------------------------
create table public.guests (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  full_name        text not null,
  nationality      char(3),                 -- ISO 3166-1 alpha-3, e.g. THA, JPN. null = not yet known
  phone            text,
  email            text,
  notes            text,
  consent_at       timestamptz,
  purge_after      date,                    -- PDPA retention
  created_at       timestamptz not null default now(),
  unique (property_id, id)
);

create table public.guest_documents (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null,
  guest_id         uuid not null,
  doc_type         text not null default 'passport',
  passport_no_enc  bytea,
  passport_last4   text,
  issuing_country  char(3),
  visa_type        text,
  entry_date       date,
  point_of_entry   text,
  arrival_card_no  text,                    -- TDAC / TM.6
  stay_permitted_until date,
  updated_at       timestamptz not null default now(),
  foreign key (property_id, guest_id) references public.guests(property_id, id) on delete cascade,
  unique (guest_id, doc_type)
);

-- ---------------------------------------------------------------------
-- Reservations: one booking, many guests, (future) many rooms
-- ---------------------------------------------------------------------
create table public.reservations (
  id                    uuid primary key default gen_random_uuid(),
  property_id           uuid not null references public.properties(id) on delete cascade,
  channel               public.booking_channel not null,
  external_uid          text,                -- iCal UID / Airbnb confirmation code
  status                public.booking_status not null default 'confirmed',
  check_in_date         date not null,
  check_out_date        date not null,
  expected_arrival_time time,
  actual_check_in_at    timestamptz,
  actual_check_out_at   timestamptz,
  early_check_in_time   time,                -- null = no early check-in
  late_check_out_time   time,                -- null = no late check-out
  luggage_storage       boolean not null default false,
  bikes_requested       int not null default 0 check (bikes_requested between 0 and 10),
  adults                int not null default 1 check (adults >= 0),
  children              int not null default 0 check (children >= 0),
  -- money (THB, 2 decimals). gross = what the guest pays; fee = channel fee for THIS booking
  gross_amount          numeric(12,2) check (gross_amount >= 0),
  channel_fee           numeric(12,2) not null default 0 check (channel_fee >= 0),
  expected_net          numeric(12,2) generated always as (coalesce(gross_amount,0) - channel_fee) stored,
  notes                 text,
  cancelled_at          timestamptz,
  cancel_reason         text,
  created_by            uuid default auth.uid(),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (check_out_date > check_in_date),
  check (adults + children >= 1),
  unique (property_id, id),
  unique (property_id, channel, external_uid)
);
create index on public.reservations (property_id, check_in_date);

-- Room nights. Overlap prevention lives here (exclusion constraint),
-- so two active bookings can never hold the same room on the same night.
create table public.reservation_rooms (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  reservation_id  uuid not null,
  room_id         uuid not null,
  check_in_date   date not null,
  check_out_date  date not null,
  guests_count    int not null check (guests_count >= 1),
  active          boolean not null default true,
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  check (check_out_date > check_in_date),
  constraint no_double_booking exclude using gist (
    room_id with =, daterange(check_in_date, check_out_date, '[)') with &&
  ) where (active),
  unique (property_id, id)
);

create table public.reservation_guests (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  reservation_id  uuid not null,
  guest_id        uuid not null,
  is_primary      boolean not null default false,
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  unique (reservation_id, guest_id)
);
create unique index one_primary_guest on public.reservation_guests (reservation_id) where is_primary;

-- Cancelled / no-show bookings release their rooms; others hold them.
create or replace function private.sync_room_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.reservation_rooms
     set active = new.status not in ('cancelled','no_show'),
         check_in_date = case when old.check_in_date is distinct from new.check_in_date then new.check_in_date else check_in_date end,
         check_out_date = case when old.check_out_date is distinct from new.check_out_date then new.check_out_date else check_out_date end
   where reservation_id = new.id;
  new.updated_at := now();
  if new.status = 'cancelled' and new.cancelled_at is null then new.cancelled_at := now(); end if;
  return new;
end $$;
create trigger reservations_sync_rooms before update on public.reservations
  for each row execute function private.sync_room_activity();

create or replace function private.check_room_capacity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare cap int;
begin
  select max_guests into cap from public.rooms where id = new.room_id;
  if new.guests_count > cap then
    raise exception 'room capacity exceeded (% > %)', new.guests_count, cap using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger reservation_rooms_capacity before insert or update on public.reservation_rooms
  for each row execute function private.check_room_capacity();

-- ---------------------------------------------------------------------
-- Inventory & welcome set
-- ---------------------------------------------------------------------
create table public.inventory_items (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  name_th        text not null,
  name_en        text,
  unit_th        text not null,
  unit_en        text,
  reorder_point  numeric(12,2) not null default 0,
  avg_unit_cost  numeric(12,4),            -- null = unknown yet
  active         boolean not null default true,
  unique (property_id, id)
);

create table public.welcome_rules (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  item_id      uuid not null,
  qty          numeric(12,2) not null check (qty >= 0),
  basis        public.rule_basis not null,
  active       boolean not null default true,
  foreign key (property_id, item_id) references public.inventory_items(property_id, id)
);

create table public.reservation_extras (
  id                  uuid primary key default gen_random_uuid(),
  property_id         uuid not null,
  reservation_room_id uuid not null,
  item_id             uuid not null,
  qty                 numeric(12,2) not null check (qty > 0),
  reason              text,
  foreign key (property_id, reservation_room_id) references public.reservation_rooms(property_id, id) on delete cascade,
  foreign key (property_id, item_id) references public.inventory_items(property_id, id)
);

create table public.welcome_preparations (
  id                   uuid primary key default gen_random_uuid(),
  property_id          uuid not null,
  reservation_room_id  uuid not null,
  snapshot             jsonb not null,       -- [{item_id, qty}] as prepared
  prepared_by          uuid default auth.uid(),
  prepared_at          timestamptz not null default now(),
  reversed_by          uuid,
  reversed_at          timestamptz,
  foreign key (property_id, reservation_room_id) references public.reservation_rooms(property_id, id)
);
-- the single guarantee against double deduction: one live preparation per room-stay
create unique index one_live_preparation on public.welcome_preparations (reservation_room_id) where reversed_at is null;

create table public.purchases (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  vendor        text not null,                -- Makro, Shopee, ...
  purchased_on  date not null,
  receipt_no    text,
  total_amount  numeric(12,2) not null check (total_amount >= 0),
  note          text,
  idempotency_key uuid not null,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (property_id, idempotency_key),
  unique (property_id, id)
);

create table public.purchase_lines (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  purchase_id  uuid not null,
  item_id      uuid not null,
  qty          numeric(12,2) not null check (qty > 0),
  line_total   numeric(12,2) not null check (line_total >= 0),
  unit_cost    numeric(12,4) generated always as (round(line_total / qty, 4)) stored,
  foreign key (property_id, purchase_id) references public.purchases(property_id, id) on delete cascade,
  foreign key (property_id, item_id) references public.inventory_items(property_id, id)
);

create table public.stock_counts (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  is_opening    boolean not null default false,
  status        public.count_status not null default 'draft',
  counted_on    date not null,
  counted_by    uuid default auth.uid(),
  confirmed_at  timestamptz,
  note          text,
  unique (property_id, id)
);
create unique index one_opening_count on public.stock_counts (property_id) where is_opening and status = 'confirmed';

create table public.stock_count_lines (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  count_id      uuid not null,
  item_id       uuid not null,
  counted_qty   numeric(12,2) not null check (counted_qty >= 0),
  foreign key (property_id, count_id) references public.stock_counts(property_id, id) on delete cascade,
  foreign key (property_id, item_id) references public.inventory_items(property_id, id),
  unique (count_id, item_id)
);

-- The stock ledger. On-hand = sum(qty). Rows are never edited or deleted.
create table public.stock_movements (
  id             bigint generated always as identity primary key,
  property_id    uuid not null,
  item_id        uuid not null,
  type           public.movement_type not null,
  qty            numeric(12,2) not null check (qty <> 0),
  unit_cost      numeric(12,4),
  preparation_id uuid references public.welcome_preparations(id),
  purchase_line_id uuid references public.purchase_lines(id),
  count_id       uuid references public.stock_counts(id),
  note           text,
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  foreign key (property_id, item_id) references public.inventory_items(property_id, id)
);
create index on public.stock_movements (property_id, item_id);
create unique index one_consume_per_prep on public.stock_movements (preparation_id, item_id) where type = 'consume';
create unique index one_reverse_per_prep on public.stock_movements (preparation_id, item_id) where type = 'reverse';
create unique index one_receive_per_line on public.stock_movements (purchase_line_id) where type = 'receive';
create trigger stock_movements_append_only before update or delete on public.stock_movements
  for each row execute function private.block_change();

-- ---------------------------------------------------------------------
-- Lockers, bicycles in use
-- ---------------------------------------------------------------------
create table public.locker_assignments (
  id                   uuid primary key default gen_random_uuid(),
  property_id          uuid not null,
  locker_id            uuid not null,
  reservation_id       uuid not null,
  valid_from           date not null,
  valid_to             date not null,
  pin_enc              bytea,
  active               boolean not null default true,
  code_reset_confirmed_at timestamptz,       -- set after the guest leaves and the dial is changed
  foreign key (property_id, locker_id) references public.lockers(property_id, id),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  check (valid_to > valid_from),
  constraint one_booking_per_locker exclude using gist (
    locker_id with =, daterange(valid_from, valid_to, '[)') with &&
  ) where (active),
  unique (reservation_id)                    -- 1 booking = 1 locker (confirmed by the owner)
);

create table public.bicycle_loans (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  bicycle_id      uuid not null,
  reservation_id  uuid not null,
  out_at          timestamptz not null default now(),
  returned_at     timestamptz,
  foreign key (property_id, bicycle_id) references public.bicycles(property_id, id),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  check (returned_at is null or returned_at >= out_at)
);
create unique index one_open_loan_per_bike on public.bicycle_loans (bicycle_id) where returned_at is null;

-- ---------------------------------------------------------------------
-- Housekeeping
-- ---------------------------------------------------------------------
create table public.housekeeping_tasks (
  id                   uuid primary key default gen_random_uuid(),
  property_id          uuid not null,
  room_id              uuid not null,
  reservation_room_id  uuid,
  type                 public.task_type not null,
  due_at               timestamptz not null,
  status               public.task_status not null default 'open',
  checklist            jsonb not null default '[]'::jsonb,
  assignee_id          uuid,
  completed_by         uuid,
  completed_at         timestamptz,
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, reservation_room_id) references public.reservation_rooms(property_id, id) on delete cascade,
  unique (reservation_room_id, type)
);

-- ---------------------------------------------------------------------
-- Money
-- ---------------------------------------------------------------------
-- Money that actually moved, for a booking. Refunds are stored positive with kind = refund.
create table public.payments (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null,
  reservation_id   uuid,
  kind             public.payment_kind not null,
  method           public.payment_method not null,
  amount           numeric(12,2) not null check (amount > 0),
  received_on      date not null,
  reference        text,
  note             text,
  idempotency_key  uuid not null,
  voided_at        timestamptz,
  void_reason      text,
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id),
  unique (property_id, idempotency_key),
  unique (property_id, id)
);

-- Expenses and income not tied to a booking (or tied to a purchase).
create table public.transactions (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  type             public.txn_type not null,
  category         text not null,
  amount           numeric(12,2) not null check (amount > 0),
  occurred_on      date not null,
  note             text,
  purchase_id      uuid unique,               -- a purchase creates exactly one expense
  idempotency_key  uuid not null,
  voided_at        timestamptz,
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  foreign key (property_id, purchase_id) references public.purchases(property_id, id),
  unique (property_id, idempotency_key)
);

-- Receipts: number is unique per property, content frozen at issue time.
create table public.receipt_sequences (
  property_id  uuid not null references public.properties(id) on delete cascade,
  year         int not null,
  last_value   int not null default 0,
  primary key (property_id, year)
);

create table public.receipts (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  payment_id    uuid not null,
  number        text not null,
  language      text not null check (language in ('th','en')),
  issued_at     timestamptz not null default now(),
  issued_by     uuid default auth.uid(),
  snapshot      jsonb not null,              -- everything printed on the document
  pdf_path      text,
  voided_at     timestamptz,
  void_reason   text,
  foreign key (property_id, payment_id) references public.payments(property_id, id),
  unique (property_id, number)
);
create unique index one_live_receipt_per_payment on public.receipts (payment_id, language) where voided_at is null;
create or replace function private.freeze_receipt()
returns trigger language plpgsql as $$
begin
  if new.snapshot is distinct from old.snapshot or new.number is distinct from old.number
     or new.payment_id is distinct from old.payment_id or new.issued_at is distinct from old.issued_at then
    raise exception 'receipt content is frozen after issue' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger receipts_frozen before update on public.receipts
  for each row execute function private.freeze_receipt();
create trigger receipts_no_delete before delete on public.receipts
  for each row execute function private.block_change();

-- ---------------------------------------------------------------------
-- TM.30 — one record per foreign guest per booking
-- ---------------------------------------------------------------------
create table public.tm30_reports (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null,
  reservation_id   uuid not null,
  guest_id         uuid not null,
  reported_at      timestamptz,             -- date+time shown on the official confirmation
  reference_no     text,
  evidence_path    text,                    -- Storage path of screenshot / PDF
  confirmed_by     uuid,
  confirmed_at     timestamptz,
  note             text,
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  unique (reservation_id, guest_id),
  -- cannot be marked as reported without real evidence data
  check (confirmed_at is null or (reference_no is not null and length(trim(reference_no)) > 0 and reported_at is not null))
);

-- ---------------------------------------------------------------------
-- Messages, notifications
-- ---------------------------------------------------------------------
create table public.message_templates (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  key          text not null,
  locale       text not null check (locale in ('th','en')),
  body         text not null,
  unique (property_id, key, locale)
);

create table public.notifications (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  user_id      uuid not null,
  type         text not null,
  payload      jsonb not null default '{}'::jsonb,
  read_at      timestamptz,
  created_at   timestamptz not null default now()
);

-- =====================================================================
-- Views (security_invoker: the caller's RLS applies)
-- =====================================================================
create view public.reservation_balances with (security_invoker = true) as
select r.id as reservation_id, r.property_id, r.expected_net,
       coalesce(sum(case when p.kind = 'refund' then -p.amount else p.amount end)
                filter (where p.voided_at is null), 0)::numeric(12,2) as received,
       (r.expected_net - coalesce(sum(case when p.kind = 'refund' then -p.amount else p.amount end)
                filter (where p.voided_at is null), 0))::numeric(12,2) as outstanding
from public.reservations r
left join public.payments p on p.reservation_id = r.id
group by r.id;

-- Welcome-set need per room-stay, from current rules (+ extras); prepared stays use their snapshot.
create view public.welcome_needs with (security_invoker = true) as
with stays as (
  select rr.id as reservation_room_id, rr.property_id, rr.guests_count,
         (rr.check_out_date - rr.check_in_date) as nights, r.status
  from public.reservation_rooms rr join public.reservations r on r.id = rr.reservation_id
  where rr.active
), from_rules as (
  select s.reservation_room_id, s.property_id, w.item_id,
         sum(case w.basis when 'per_guest_per_night' then w.qty * s.guests_count * s.nights
                          when 'per_guest_per_stay'  then w.qty * s.guests_count
                          else w.qty end) as qty
  from stays s join public.welcome_rules w on w.property_id = s.property_id and w.active
  group by 1,2,3
), extras as (
  select e.reservation_room_id, e.property_id, e.item_id, sum(e.qty) qty
  from public.reservation_extras e group by 1,2,3
)
select reservation_room_id, property_id, item_id, sum(qty)::numeric(12,2) as qty
from (select * from from_rules union all select * from extras) x
group by 1,2,3;

-- runs as the view owner so every member (housekeeping too) sees correct reserved numbers;
-- the WHERE clause limits rows to the caller's own properties.
create view public.inventory_levels with (security_barrier = true) as
select i.id as item_id, i.property_id,
       coalesce((select sum(m.qty) from public.stock_movements m where m.item_id = i.id), 0)::numeric(12,2) as on_hand,
       coalesce((select sum(n.qty) from public.welcome_needs n
                 join public.reservation_rooms rr on rr.id = n.reservation_room_id
                 join public.reservations r on r.id = rr.reservation_id
                 where n.item_id = i.id and r.status in ('confirmed','checked_in')
                   and not exists (select 1 from public.welcome_preparations w
                                   where w.reservation_room_id = rr.id and w.reversed_at is null)), 0)::numeric(12,2) as reserved
from public.inventory_items i
where private.is_member(i.property_id);

-- TM.30 status per foreign guest: waiting_info / ready / reported / overdue / not_due
create view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or d.arrival_card_no is null or g.nationality is null then 'waiting_info'
         else 'ready'
       end as status
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA');

-- =====================================================================
-- RPC functions (business rules that must be atomic)
-- =====================================================================

-- Prepare welcome set: deducts stock exactly once per room-stay.
create or replace function public.prepare_welcome_set(p_reservation_room uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rr record; prep uuid; snap jsonb; short text;
begin
  select rr2.*, r.status into rr
  from public.reservation_rooms rr2 join public.reservations r on r.id = rr2.reservation_id
  where rr2.id = p_reservation_room for update of rr2;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.role_in(rr.property_id) in ('owner','admin','housekeeping')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if rr.status not in ('confirmed','checked_in') or not rr.active then
    raise exception 'booking is not active' using errcode = 'P0001'; end if;
  if exists (select 1 from public.welcome_preparations where reservation_room_id = rr.id and reversed_at is null) then
    raise exception 'already prepared' using errcode = 'P0001'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('item_id', n.item_id, 'qty', n.qty)), '[]'::jsonb)
    into snap from public.welcome_needs n where n.reservation_room_id = rr.id and n.qty > 0;

  -- lock the items and check on-hand
  perform 1 from public.inventory_items i where i.id in (select (e->>'item_id')::uuid from jsonb_array_elements(snap) e) for update;
  select string_agg(i.name_th, ', ') into short
  from jsonb_array_elements(snap) e join public.inventory_items i on i.id = (e->>'item_id')::uuid
  where (select coalesce(sum(m.qty),0) from public.stock_movements m where m.item_id = i.id) < (e->>'qty')::numeric;
  if short is not null then raise exception 'not enough stock on hand: %', short using errcode = 'P0001'; end if;

  insert into public.welcome_preparations(property_id, reservation_room_id, snapshot, prepared_by)
  values (rr.property_id, rr.id, snap, auth.uid()) returning id into prep;

  insert into public.stock_movements(property_id, item_id, type, qty, preparation_id, created_by)
  select rr.property_id, (e->>'item_id')::uuid, 'consume', -((e->>'qty')::numeric), prep, auth.uid()
  from jsonb_array_elements(snap) e;

  update public.housekeeping_tasks set status = 'done', completed_by = auth.uid(), completed_at = now()
   where reservation_room_id = rr.id and type = 'prepare' and status = 'open';
  perform private.audit(rr.property_id, 'prepare', 'welcome_preparations', prep::text, null, snap);
  return prep;
end $$;

-- Undo a preparation (owner only): returns stock as new 'reverse' rows; history stays.
create or replace function public.reverse_welcome_set(p_preparation uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare w record;
begin
  select * into w from public.welcome_preparations where id = p_preparation for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(w.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if w.reversed_at is not null then raise exception 'already reversed' using errcode = 'P0001'; end if;
  update public.welcome_preparations set reversed_at = now(), reversed_by = auth.uid() where id = w.id;
  insert into public.stock_movements(property_id, item_id, type, qty, preparation_id, created_by, note)
  select w.property_id, (e->>'item_id')::uuid, 'reverse', (e->>'qty')::numeric, w.id, auth.uid(), 'undo preparation'
  from jsonb_array_elements(w.snapshot) e;
  perform private.audit(w.property_id, 'reverse', 'welcome_preparations', w.id::text, w.snapshot, null);
end $$;

-- Confirm a stock count. The opening count can happen once; later counts post adjustments.
create or replace function public.confirm_stock_count(p_count uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  select * into c from public.stock_counts where id = p_count for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(c.property_id, 'inventory_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if c.status = 'confirmed' then raise exception 'already confirmed' using errcode = 'P0001'; end if;
  if c.is_opening and exists (select 1 from public.stock_movements m where m.property_id = c.property_id) then
    raise exception 'opening stock must be the first entry of the ledger' using errcode = 'P0001'; end if;

  insert into public.stock_movements(property_id, item_id, type, qty, count_id, created_by, note)
  select c.property_id, l.item_id,
         case when c.is_opening then 'opening'::public.movement_type else 'adjust'::public.movement_type end,
         l.counted_qty - coalesce((select sum(m.qty) from public.stock_movements m where m.item_id = l.item_id), 0),
         c.id, auth.uid(), case when c.is_opening then 'opening stock' else 'stock count' end
  from public.stock_count_lines l
  where l.count_id = c.id
    and l.counted_qty - coalesce((select sum(m.qty) from public.stock_movements m where m.item_id = l.item_id), 0) <> 0;

  update public.stock_counts set status = 'confirmed', confirmed_at = now() where id = c.id;
  perform private.audit(c.property_id, 'confirm', 'stock_counts', c.id::text, null, null);
end $$;

-- Record one purchase (one receipt, many lines): receives stock, updates average cost,
-- creates exactly one expense. Same idempotency key twice = returns the first purchase.
create or replace function public.record_purchase(
  p_property uuid, p_idem uuid, p_vendor text, p_date date, p_receipt_no text, p_total numeric, p_note text, p_lines jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare pid uuid; l jsonb; line_id uuid; oh numeric; cur numeric; lines_sum numeric;
begin
  if not private.can(p_property, 'inventory_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  select id into pid from public.purchases where property_id = p_property and idempotency_key = p_idem;
  if found then return pid; end if;
  select coalesce(sum((x->>'line_total')::numeric),0) into lines_sum from jsonb_array_elements(p_lines) x;
  if round(lines_sum, 2) <> round(p_total, 2) then
    raise exception 'lines (%) do not add up to receipt total (%)', lines_sum, p_total using errcode = 'P0001'; end if;

  insert into public.purchases(property_id, vendor, purchased_on, receipt_no, total_amount, note, idempotency_key)
  values (p_property, p_vendor, p_date, p_receipt_no, round(p_total,2), p_note, p_idem) returning id into pid;

  for l in select * from jsonb_array_elements(p_lines) loop
    insert into public.purchase_lines(property_id, purchase_id, item_id, qty, line_total)
    values (p_property, pid, (l->>'item_id')::uuid, (l->>'qty')::numeric, round((l->>'line_total')::numeric, 2))
    returning id into line_id;
    select coalesce(sum(qty),0) into oh from public.stock_movements where item_id = (l->>'item_id')::uuid;
    select avg_unit_cost into cur from public.inventory_items where id = (l->>'item_id')::uuid for update;
    update public.inventory_items
       set avg_unit_cost = round(case when cur is null or oh <= 0 then (l->>'line_total')::numeric / (l->>'qty')::numeric
                                      else (cur * oh + (l->>'line_total')::numeric) / (oh + (l->>'qty')::numeric) end, 4)
     where id = (l->>'item_id')::uuid;
    insert into public.stock_movements(property_id, item_id, type, qty, unit_cost, purchase_line_id, created_by)
    values (p_property, (l->>'item_id')::uuid, 'receive', (l->>'qty')::numeric,
            round((l->>'line_total')::numeric / (l->>'qty')::numeric, 4), line_id, auth.uid());
  end loop;

  if p_total > 0 then
    insert into public.transactions(property_id, type, category, amount, occurred_on, note, purchase_id, idempotency_key)
    values (p_property, 'expense', 'supplies', round(p_total,2), p_date, p_vendor || coalesce(' #' || p_receipt_no, ''), pid, p_idem);
  end if;
  return pid;
end $$;

-- Issue a receipt for a payment. Number: <prefix><year>-<0001>, gap-free per property per year.
create or replace function public.issue_receipt(p_payment uuid, p_lang text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare p record; prop record; r record; g text; yr int; seq int; rid uuid; num text;
begin
  select * into p from public.payments where id = p_payment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p.voided_at is not null or p.kind not in ('deposit','payment') then
    raise exception 'receipts are issued for deposits and payments only' using errcode = 'P0001'; end if;
  select id into rid from public.receipts where payment_id = p.id and language = p_lang and voided_at is null;
  if found then return rid; end if;

  select * into prop from public.properties where id = p.property_id;
  select * into r from public.reservations where id = p.reservation_id;
  select gu.full_name into g from public.reservation_guests rg join public.guests gu on gu.id = rg.guest_id
   where rg.reservation_id = p.reservation_id and rg.is_primary;

  yr := extract(year from (now() at time zone prop.timezone))::int;
  insert into public.receipt_sequences(property_id, year, last_value) values (p.property_id, yr, 1)
  on conflict (property_id, year) do update set last_value = public.receipt_sequences.last_value + 1
  returning last_value into seq;
  num := prop.receipt_prefix || yr || '-' || lpad(seq::text, 4, '0');

  insert into public.receipts(property_id, payment_id, number, language, snapshot)
  values (p.property_id, p.id, num, p_lang, jsonb_build_object(
    'number', num, 'language', p_lang,
    'issued_on', (now() at time zone prop.timezone)::date,
    'property', jsonb_build_object('name', prop.name, 'legal_name', prop.legal_name, 'address', prop.address,
                                   'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name,
                                   'logo_path', prop.logo_path),
    'guest_name', g,
    'stay', case when r.id is null then null else jsonb_build_object('check_in', r.check_in_date, 'check_out', r.check_out_date) end,
    'kind', p.kind, 'method', p.method, 'amount', p.amount, 'currency', prop.currency,
    'received_on', p.received_on, 'reference', p.reference))
  returning id into rid;
  return rid;
end $$;

-- Locker PIN: write and reveal through functions only; every reveal is audited.
create or replace function public.set_locker_pin(p_assignment uuid, p_pin text)
returns void language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  select * into a from public.locker_assignments where id = p_assignment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(a.property_id, 'locker_pin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_pin !~ '^[0-9]{3,8}$' then raise exception 'invalid code' using errcode = 'P0001'; end if;
  update public.locker_assignments set pin_enc = private.enc(p_pin) where id = a.id;
  perform private.audit(a.property_id, 'set_pin', 'locker_assignments', a.id::text, null, null);
end $$;

create or replace function public.reveal_locker_pin(p_assignment uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  select * into a from public.locker_assignments where id = p_assignment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(a.property_id, 'locker_pin') then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(a.property_id, 'reveal_pin', 'locker_assignments', a.id::text, null, null);
  return private.dec(a.pin_enc);
end $$;

create or replace function public.set_passport(p_guest uuid, p_passport text, p_country char(3), p_visa text,
  p_entry date, p_point text, p_card text, p_until date)
returns void language plpgsql security definer set search_path = '' as $$
declare g record;
begin
  select * into g from public.guests where id = p_guest;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(g.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.guest_documents(property_id, guest_id, passport_no_enc, passport_last4, issuing_country,
                                     visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
  values (g.property_id, g.id, private.enc(p_passport), right(p_passport, 4), p_country, p_visa, p_entry, p_point, p_card, p_until, now())
  on conflict (guest_id, doc_type) do update set
    passport_no_enc = excluded.passport_no_enc, passport_last4 = excluded.passport_last4,
    issuing_country = excluded.issuing_country, visa_type = excluded.visa_type, entry_date = excluded.entry_date,
    point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
    stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  perform private.audit(g.property_id, 'set_passport', 'guest_documents', g.id::text, null, null);
end $$;

create or replace function public.reveal_passport(p_guest uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare d record;
begin
  select * into d from public.guest_documents where guest_id = p_guest and doc_type = 'passport';
  if not found then return null; end if;
  if not private.can(d.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(d.property_id, 'reveal_passport', 'guest_documents', d.guest_id::text, null, null);
  return private.dec(d.passport_no_enc);
end $$;

-- Owner confirms a TM.30 report from the official confirmation (never automatic).
create or replace function public.confirm_tm30(p_reservation uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; tid uuid;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into public.tm30_reports(property_id, reservation_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (r.property_id, r.id, p_guest, p_reported_at, nullif(trim(p_reference), ''), p_evidence, auth.uid(), now())
  on conflict (reservation_id, guest_id) do update set reported_at = excluded.reported_at,
    reference_no = excluded.reference_no, evidence_path = excluded.evidence_path,
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(r.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null, null);
  return tid;
end $$;

-- Housekeeping sees rooms and dates, never names, phones or money.
create or replace function public.housekeeping_board(p_property uuid, p_from date, p_to date)
returns table (reservation_room_id uuid, room_code text, check_in_date date, check_out_date date,
               guests_count int, early_check_in_time time, late_check_out_time time, prepared boolean, status public.booking_status)
language sql stable security definer set search_path = '' as $$
  select rr.id, rm.code, rr.check_in_date, rr.check_out_date, rr.guests_count,
         r.early_check_in_time, r.late_check_out_time,
         exists (select 1 from public.welcome_preparations w where w.reservation_room_id = rr.id and w.reversed_at is null),
         r.status
  from public.reservation_rooms rr
  join public.reservations r on r.id = rr.reservation_id
  join public.rooms rm on rm.id = rr.room_id
  where rr.property_id = p_property and rr.active
    and private.is_member(p_property)
    and rr.check_out_date >= p_from and rr.check_in_date <= p_to
  order by rr.check_in_date
$$;

-- =====================================================================
-- Audit triggers on important tables
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array['properties','memberships','rooms','reservations','reservation_rooms','reservation_guests',
                           'guests','welcome_rules','reservation_extras','inventory_items','purchases','stock_counts',
                           'locker_assignments','bicycle_loans','payments','transactions','receipts','tm30_reports','message_templates']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit_row()',
                   t || '_audit', t);
  end loop;
end $$;

-- =====================================================================
-- Row Level Security
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array['organizations','properties','profiles','memberships','audit_logs','rooms','ical_feeds','lockers',
    'bicycles','guests','guest_documents','reservations','reservation_rooms','reservation_guests','inventory_items',
    'welcome_rules','reservation_extras','welcome_preparations','purchases','purchase_lines','stock_counts','stock_count_lines',
    'stock_movements','locker_assignments','bicycle_loans','housekeeping_tasks','payments','transactions','receipt_sequences',
    'receipts','tm30_reports','message_templates','notifications']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

-- organizations / properties / memberships / profiles
create policy org_read on public.organizations for select to authenticated
  using (exists (select 1 from public.properties p where p.organization_id = organizations.id and private.is_member(p.id)));
create policy prop_read on public.properties for select to authenticated using (private.is_member(id));
create policy prop_update on public.properties for update to authenticated using (private.can(id, 'settings')) with check (private.can(id, 'settings'));
create policy mem_read on public.memberships for select to authenticated using (user_id = auth.uid() or private.is_owner(property_id));
create policy mem_write on public.memberships for all to authenticated using (private.is_owner(property_id)) with check (private.is_owner(property_id));
create policy prof_self on public.profiles for all to authenticated using (id = auth.uid()) with check (id = auth.uid());
create policy audit_read on public.audit_logs for select to authenticated using (private.is_owner(property_id));

-- reference data every member may read; settings permission to change
create policy rooms_read on public.rooms for select to authenticated using (private.is_member(property_id));
create policy rooms_write on public.rooms for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy lockers_read on public.lockers for select to authenticated using (private.is_member(property_id));
create policy lockers_write on public.lockers for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy bikes_read on public.bicycles for select to authenticated using (private.is_member(property_id));
create policy bikes_write on public.bicycles for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy ical_all on public.ical_feeds for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy items_read on public.inventory_items for select to authenticated using (private.is_member(property_id));
create policy items_write on public.inventory_items for all to authenticated using (private.can(property_id,'inventory_edit')) with check (private.can(property_id,'inventory_edit'));
create policy rules_read on public.welcome_rules for select to authenticated using (private.is_member(property_id));
create policy rules_write on public.welcome_rules for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy tpl_read on public.message_templates for select to authenticated using (private.can(property_id,'bookings'));
create policy tpl_write on public.message_templates for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));

-- bookings & guests: 'bookings' / 'guests' permission (housekeeping uses housekeeping_board instead)
create policy res_all on public.reservations for all to authenticated using (private.can(property_id,'bookings')) with check (private.can(property_id,'bookings'));
create policy rr_all on public.reservation_rooms for all to authenticated using (private.can(property_id,'bookings')) with check (private.can(property_id,'bookings'));
create policy rg_all on public.reservation_guests for all to authenticated using (private.can(property_id,'guests')) with check (private.can(property_id,'guests'));
create policy guests_all on public.guests for all to authenticated using (private.can(property_id,'guests')) with check (private.can(property_id,'guests'));
-- passport rows: readable (masked columns only) with tm30 permission; written only through set_passport()
create policy gdoc_read on public.guest_documents for select to authenticated using (private.can(property_id,'tm30'));
create policy extras_all on public.reservation_extras for all to authenticated using (private.can(property_id,'bookings')) with check (private.can(property_id,'bookings'));
create policy lock_read on public.locker_assignments for select to authenticated using (private.can(property_id,'bookings'));
create policy lock_write on public.locker_assignments for all to authenticated using (private.can(property_id,'locker_pin')) with check (private.can(property_id,'locker_pin'));
create policy loans_all on public.bicycle_loans for all to authenticated using (private.can(property_id,'bookings')) with check (private.can(property_id,'bookings'));
create policy tm30_read on public.tm30_reports for select to authenticated using (private.can(property_id,'tm30'));

-- inventory: everyone reads the ledger; changes only through functions
create policy prep_read on public.welcome_preparations for select to authenticated using (private.is_member(property_id));
create policy moves_read on public.stock_movements for select to authenticated using (private.is_member(property_id));
create policy counts_all on public.stock_counts for all to authenticated using (private.can(property_id,'inventory_edit')) with check (private.can(property_id,'inventory_edit') and status = 'draft');
create policy count_lines_all on public.stock_count_lines for all to authenticated using (private.can(property_id,'inventory_edit')) with check (private.can(property_id,'inventory_edit'));
create policy purch_read on public.purchases for select to authenticated using (private.can(property_id,'inventory_edit') or private.can(property_id,'finance_view'));
create policy purch_lines_read on public.purchase_lines for select to authenticated using (private.can(property_id,'inventory_edit') or private.can(property_id,'finance_view'));

-- housekeeping tasks: every member reads and completes
create policy hk_read on public.housekeeping_tasks for select to authenticated using (private.is_member(property_id));
create policy hk_update on public.housekeeping_tasks for update to authenticated using (private.is_member(property_id)) with check (private.is_member(property_id));
create policy hk_insert on public.housekeeping_tasks for insert to authenticated with check (private.can(property_id,'bookings'));

-- money
create policy pay_read on public.payments for select to authenticated using (private.can(property_id,'finance_view'));
create policy pay_insert on public.payments for insert to authenticated with check (private.can(property_id,'finance_edit'));
create policy pay_void on public.payments for update to authenticated using (private.can(property_id,'finance_edit')) with check (private.can(property_id,'finance_edit'));
create policy txn_read on public.transactions for select to authenticated using (private.can(property_id,'finance_view'));
create policy txn_insert on public.transactions for insert to authenticated with check (private.can(property_id,'finance_edit'));
create policy txn_void on public.transactions for update to authenticated using (private.can(property_id,'finance_edit')) with check (private.can(property_id,'finance_edit'));
create policy rcpt_read on public.receipts for select to authenticated using (private.can(property_id,'finance_view'));
create policy rcpt_void on public.receipts for update to authenticated using (private.can(property_id,'finance_edit')) with check (private.can(property_id,'finance_edit'));
create policy notif_own on public.notifications for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Encrypted columns are never selectable or writable by API roles.
revoke select, insert, update on public.locker_assignments from authenticated, anon;
grant select (id, property_id, locker_id, reservation_id, valid_from, valid_to, active, code_reset_confirmed_at)
  on public.locker_assignments to authenticated;
grant insert (property_id, locker_id, reservation_id, valid_from, valid_to, active)
  on public.locker_assignments to authenticated;
grant update (locker_id, valid_from, valid_to, active, code_reset_confirmed_at)
  on public.locker_assignments to authenticated;
revoke select, insert, update on public.guest_documents from authenticated, anon;
grant select (id, property_id, guest_id, doc_type, passport_last4, issuing_country, visa_type, entry_date,
              point_of_entry, arrival_card_no, stay_permitted_until, updated_at) on public.guest_documents to authenticated;
revoke select, insert, update on public.ical_feeds from authenticated, anon;
grant select (id, property_id, room_id, source, last_synced_at, last_status, last_error, last_event_count)
  on public.ical_feeds to authenticated;
revoke insert, update, delete on public.stock_movements, public.welcome_preparations,
  public.purchases, public.purchase_lines, public.receipt_sequences, public.tm30_reports, public.audit_logs
  from authenticated, anon;
revoke insert, delete on public.receipts from authenticated, anon;
revoke all on all tables in schema public from anon;
revoke execute on all functions in schema private from public, anon;
grant execute on function private.role_in(uuid), private.is_member(uuid), private.can(uuid, text), private.is_owner(uuid)
  to authenticated;
revoke execute on all functions in schema public from anon;

-- iCal feed URL is set through a function (stored encrypted)
create or replace function public.set_ical_url(p_room uuid, p_url text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rm record; fid uuid;
begin
  select * into rm from public.rooms where id = p_room;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(rm.property_id, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_url !~ '^https://' then raise exception 'iCal URL must start with https://' using errcode = 'P0001'; end if;
  insert into public.ical_feeds(property_id, room_id, source, url_enc) values (rm.property_id, rm.id, 'airbnb', private.enc(p_url))
  on conflict (room_id, source) do update set url_enc = excluded.url_enc, last_status = 'never', last_error = null
  returning id into fid;
  perform private.audit(rm.property_id, 'set_ical_url', 'ical_feeds', fid::text, null, null);
  return fid;
end $$;
revoke execute on function public.set_ical_url(uuid, text) from anon;

-- ===== 20261218000002_setup.sql =====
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

-- ===== 20261218000003_members.sql =====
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

-- ===== 20261219000004_explicit_grants.sql =====
-- HostFlow · explicit API privileges
-- Newer Supabase projects no longer grant table access to the `authenticated` role by default,
-- so every privilege the app needs is granted here explicitly. Row Level Security still decides
-- WHICH rows each person can see or change; these grants only open the door for signed-in users.
-- Safe to run more than once.

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on all functions in schema public to authenticated;

-- Re-apply the restrictions (the broad grant above would otherwise re-open them).
revoke select, insert, update on public.locker_assignments from authenticated, anon;
grant select (id, property_id, locker_id, reservation_id, valid_from, valid_to, active, code_reset_confirmed_at)
  on public.locker_assignments to authenticated;
grant insert (property_id, locker_id, reservation_id, valid_from, valid_to, active)
  on public.locker_assignments to authenticated;
grant update (locker_id, valid_from, valid_to, active, code_reset_confirmed_at)
  on public.locker_assignments to authenticated;
revoke select, insert, update on public.guest_documents from authenticated, anon;
grant select (id, property_id, guest_id, doc_type, passport_last4, issuing_country, visa_type, entry_date,
              point_of_entry, arrival_card_no, stay_permitted_until, updated_at) on public.guest_documents to authenticated;
revoke select, insert, update on public.ical_feeds from authenticated, anon;
grant select (id, property_id, room_id, source, last_synced_at, last_status, last_error, last_event_count)
  on public.ical_feeds to authenticated;
revoke insert, update, delete on public.stock_movements, public.welcome_preparations,
  public.purchases, public.purchase_lines, public.receipt_sequences, public.tm30_reports, public.audit_logs
  from authenticated, anon;
revoke insert, delete on public.receipts from authenticated, anon;
revoke update, delete on public.audit_logs from authenticated;

-- Signed-out visitors get nothing.
revoke all on all tables in schema public from anon;
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

-- Future tables/functions created by migrations follow the same rule.
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant execute on functions to authenticated;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke execute on functions from anon, public;

-- ===== 20261219000005_reservations.sql =====
-- HostFlow · Phase 1D · bookings, guests, status changes and Airbnb iCal import
-- All multi-step changes run inside one function so they either fully succeed or change nothing.

alter table public.reservations
  add column if not exists guest_count_confirmed boolean not null default true;  -- false = imported from iCal, count unknown

-- ---------------------------------------------------------------------
-- Create or update a booking (one room per booking in Phase 1; the tables already allow several).
-- p: {id?, channel, room_id, check_in_date, check_out_date, adults, children, expected_arrival_time,
--     early_check_in_time, late_check_out_time, luggage_storage, bikes_requested, gross_amount,
--     channel_fee, notes, external_uid, primary_guest: {full_name, nationality, phone}}
-- ---------------------------------------------------------------------
create or replace function public.save_reservation(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  rid uuid := nullif(p ->> 'id', '')::uuid;
  room uuid := nullif(p ->> 'room_id', '')::uuid;
  ci date := (p ->> 'check_in_date')::date;
  co date := (p ->> 'check_out_date')::date;
  ad int := coalesce((p ->> 'adults')::int, 1);
  ch int := coalesce((p ->> 'children')::int, 0);
  chan public.booking_channel := coalesce(nullif(p ->> 'channel', ''), 'direct')::public.booking_channel;
  gross numeric(12,2) := round(nullif(p ->> 'gross_amount', '')::numeric, 2);
  fee numeric(12,2) := round(nullif(p ->> 'channel_fee', '')::numeric, 2);
  pct numeric(5,2);
  g jsonb := p -> 'primary_guest';
  gid uuid;
  cur record;
begin
  if not private.can(p_property, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if ci is null or co is null or co <= ci then raise exception 'check-out must be after check-in' using errcode = '22023'; end if;
  if room is null or not exists (select 1 from public.rooms where id = room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if ad + ch < 1 then raise exception 'at least one guest' using errcode = '22023'; end if;
  if ad + ch > (select max_guests from public.rooms where id = room) then
    raise exception 'too many guests for this room' using errcode = '22023'; end if;
  if fee is null then
    select default_airbnb_fee_pct into pct from public.properties where id = p_property;
    fee := case when chan = 'airbnb' and gross is not null then round(gross * pct / 100, 2) else 0 end;
  end if;

  if rid is null then
    insert into public.reservations(property_id, channel, external_uid, check_in_date, check_out_date,
        expected_arrival_time, early_check_in_time, late_check_out_time, luggage_storage, bikes_requested,
        adults, children, gross_amount, channel_fee, notes)
    values (p_property, chan, nullif(p ->> 'external_uid', ''), ci, co,
        nullif(p ->> 'expected_arrival_time', '')::time, nullif(p ->> 'early_check_in_time', '')::time,
        nullif(p ->> 'late_check_out_time', '')::time, coalesce((p ->> 'luggage_storage')::boolean, false),
        coalesce((p ->> 'bikes_requested')::int, 0), ad, ch, gross, fee, nullif(p ->> 'notes', ''))
    returning id into rid;
    insert into public.reservation_rooms(property_id, reservation_id, room_id, check_in_date, check_out_date, guests_count)
    values (p_property, rid, room, ci, co, ad + ch);
  else
    select * into cur from public.reservations where id = rid and property_id = p_property for update;
    if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
    if cur.status in ('cancelled', 'no_show', 'checked_out') then
      raise exception 'this booking is closed and cannot be edited' using errcode = 'P0001'; end if;
    update public.reservations set
        channel = chan, check_in_date = ci, check_out_date = co,
        expected_arrival_time = nullif(p ->> 'expected_arrival_time', '')::time,
        early_check_in_time = nullif(p ->> 'early_check_in_time', '')::time,
        late_check_out_time = nullif(p ->> 'late_check_out_time', '')::time,
        luggage_storage = coalesce((p ->> 'luggage_storage')::boolean, false),
        bikes_requested = coalesce((p ->> 'bikes_requested')::int, 0),
        adults = ad, children = ch, guest_count_confirmed = true,
        gross_amount = gross, channel_fee = fee, notes = nullif(p ->> 'notes', '')
     where id = rid;
    update public.reservation_rooms set room_id = room, check_in_date = ci, check_out_date = co, guests_count = ad + ch
     where reservation_id = rid;
  end if;

  if g is not null and coalesce(btrim(g ->> 'full_name'), '') <> '' then
    if not private.can(p_property, 'guests') then raise exception 'forbidden: guest details' using errcode = '42501'; end if;
    select rg.guest_id into gid from public.reservation_guests rg where rg.reservation_id = rid and rg.is_primary;
    if gid is null then
      insert into public.guests(property_id, full_name, nationality, phone)
      values (p_property, btrim(g ->> 'full_name'), nullif(upper(btrim(g ->> 'nationality')), ''), nullif(btrim(g ->> 'phone'), ''))
      returning id into gid;
      insert into public.reservation_guests(property_id, reservation_id, guest_id, is_primary) values (p_property, rid, gid, true);
    else
      update public.guests set full_name = btrim(g ->> 'full_name'),
             nationality = nullif(upper(btrim(g ->> 'nationality')), ''), phone = nullif(btrim(g ->> 'phone'), '')
       where id = gid;
    end if;
  end if;
  return rid;
end $$;

-- Extra guests in the same booking (co-guests). Each foreign guest gets their own TM.30 line.
create or replace function public.add_co_guest(p_reservation uuid, p_full_name text, p_nationality text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; gid uuid;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  if coalesce(btrim(p_full_name), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  insert into public.guests(property_id, full_name, nationality)
  values (r.property_id, btrim(p_full_name), nullif(upper(btrim(p_nationality)), '')) returning id into gid;
  insert into public.reservation_guests(property_id, reservation_id, guest_id, is_primary)
  values (r.property_id, p_reservation, gid, not exists (select 1 from public.reservation_guests where reservation_id = p_reservation and is_primary));
  return gid;
end $$;

create or replace function public.remove_co_guest(p_reservation uuid, p_guest uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.tm30_reports where reservation_id = p_reservation and guest_id = p_guest) then
    raise exception 'this guest already has a TM.30 record' using errcode = 'P0001'; end if;
  delete from public.reservation_guests where reservation_id = p_reservation and guest_id = p_guest and not is_primary;
  if not found then raise exception 'cannot remove the primary guest' using errcode = 'P0001'; end if;
end $$;

-- Status changes: check_in, check_out, no_show, cancel, undo_check_in
create or replace function public.set_reservation_status(p_reservation uuid, p_action text, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  select * into r from public.reservations where id = p_reservation for update;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  case p_action
    when 'check_in' then
      if r.status <> 'confirmed' then raise exception 'only a confirmed booking can be checked in' using errcode = 'P0001'; end if;
      if r.check_in_date > today then raise exception 'check-in date has not arrived yet' using errcode = 'P0001'; end if;
      update public.reservations set status = 'checked_in', actual_check_in_at = now() where id = p_reservation;
    when 'undo_check_in' then
      if r.status <> 'checked_in' then raise exception 'not checked in' using errcode = 'P0001'; end if;
      if exists (select 1 from public.tm30_reports where reservation_id = p_reservation and confirmed_at is not null) then
        raise exception 'TM.30 already confirmed for this stay' using errcode = 'P0001'; end if;
      update public.reservations set status = 'confirmed', actual_check_in_at = null where id = p_reservation;
    when 'check_out' then
      if r.status <> 'checked_in' then raise exception 'only a checked-in booking can be checked out' using errcode = 'P0001'; end if;
      update public.reservations set status = 'checked_out', actual_check_out_at = now() where id = p_reservation;
    when 'no_show' then
      if r.status <> 'confirmed' then raise exception 'only a confirmed booking can be a no-show' using errcode = 'P0001'; end if;
      if r.check_in_date > today then raise exception 'check-in date has not arrived yet' using errcode = 'P0001'; end if;
      update public.reservations set status = 'no_show' where id = p_reservation;
    when 'cancel' then
      if r.status not in ('confirmed') then raise exception 'only a confirmed booking can be cancelled' using errcode = 'P0001'; end if;
      if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = '22023'; end if;
      update public.reservations set status = 'cancelled', cancelled_at = now(), cancel_reason = btrim(p_reason) where id = p_reservation;
    else raise exception 'unknown action' using errcode = '22023';
  end case;
  perform private.audit(r.property_id, 'booking_' || p_action, 'reservations', p_reservation::text, null,
                        jsonb_build_object('reason', p_reason));
end $$;

-- ---------------------------------------------------------------------
-- Airbnb iCal. The feed URL is a private link: only people with the settings permission
-- can read it, and only to run a sync; each read is written to the audit log.
-- ---------------------------------------------------------------------
create or replace function public.ical_feeds_for_sync(p_property uuid)
returns table (feed_id uuid, room_id uuid, url text)
language plpgsql security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(p_property, 'ical_sync_read_urls', 'ical_feeds', null, null, null);
  return query select f.id, f.room_id, private.dec(f.url_enc)
    from public.ical_feeds f where f.property_id = p_property and f.url_enc is not null;
end $$;

-- p_events: [{uid, start (date), end (date), blocked (bool)}]. Blocked = owner's "not available" days.
create or replace function public.apply_ical_events(p_feed uuid, p_events jsonb, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  f record; e jsonb; r record; rid uuid;
  n_new int := 0; n_upd int := 0; n_gone int := 0; conflicts jsonb := '[]'::jsonb;
  today date := (now() at time zone 'Asia/Bangkok')::date;
  uids text[] := '{}';
begin
  select * into f from public.ical_feeds where id = p_feed;
  if not found then raise exception 'feed not found' using errcode = 'P0002'; end if;
  if not private.can(f.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;

  if p_error is not null then
    update public.ical_feeds set last_synced_at = now(), last_status = 'error', last_error = left(p_error, 300) where id = p_feed;
    return jsonb_build_object('error', p_error);
  end if;

  for e in select * from jsonb_array_elements(coalesce(p_events, '[]'::jsonb)) loop
    continue when coalesce((e ->> 'blocked')::boolean, false);
    continue when (e ->> 'end')::date < today;           -- past stays are not imported
    uids := uids || (e ->> 'uid');
    select * into r from public.reservations
     where property_id = f.property_id and channel = 'airbnb' and external_uid = e ->> 'uid';
    begin
      if not found then
        insert into public.reservations(property_id, channel, external_uid, check_in_date, check_out_date, adults, guest_count_confirmed, notes)
        values (f.property_id, 'airbnb', e ->> 'uid', (e ->> 'start')::date, (e ->> 'end')::date, 1, false, 'Imported from Airbnb iCal')
        returning id into rid;
        insert into public.reservation_rooms(property_id, reservation_id, room_id, check_in_date, check_out_date, guests_count)
        values (f.property_id, rid, f.room_id, (e ->> 'start')::date, (e ->> 'end')::date, 1);
        n_new := n_new + 1;
      elsif r.status = 'confirmed' and (r.check_in_date <> (e ->> 'start')::date or r.check_out_date <> (e ->> 'end')::date) then
        update public.reservations set check_in_date = (e ->> 'start')::date, check_out_date = (e ->> 'end')::date where id = r.id;
        n_upd := n_upd + 1;
      end if;
    exception when exclusion_violation then
      conflicts := conflicts || jsonb_build_object('uid', e ->> 'uid', 'start', e ->> 'start', 'end', e ->> 'end');
    end;
  end loop;

  -- A future Airbnb booking that disappeared from the feed was cancelled on Airbnb.
  -- Only when the feed returned at least one stay, so an empty/broken feed never cancels anything.
  if array_length(uids, 1) is not null then
    for r in select res.* from public.reservations res
              join public.reservation_rooms rr on rr.reservation_id = res.id
             where res.property_id = f.property_id and res.channel = 'airbnb' and res.status = 'confirmed'
               and rr.room_id = f.room_id and res.external_uid is not null and res.check_in_date >= today
               and not (res.external_uid = any (uids)) loop
      update public.reservations set status = 'cancelled', cancelled_at = now(),
             cancel_reason = 'No longer in the Airbnb calendar (iCal)' where id = r.id;
      n_gone := n_gone + 1;
    end loop;
  end if;

  update public.ical_feeds set last_synced_at = now(), last_status = 'ok', last_error = null,
         last_event_count = jsonb_array_length(coalesce(p_events, '[]'::jsonb)) where id = p_feed;
  perform private.audit(f.property_id, 'ical_sync', 'ical_feeds', p_feed::text, null,
          jsonb_build_object('new', n_new, 'updated', n_upd, 'cancelled', n_gone, 'conflicts', conflicts));
  return jsonb_build_object('new', n_new, 'updated', n_upd, 'cancelled', n_gone, 'conflicts', conflicts);
end $$;

revoke all on function public.save_reservation(uuid, jsonb) from public, anon;
revoke all on function public.add_co_guest(uuid, text, text) from public, anon;
revoke all on function public.remove_co_guest(uuid, uuid) from public, anon;
revoke all on function public.set_reservation_status(uuid, text, text) from public, anon;
revoke all on function public.ical_feeds_for_sync(uuid) from public, anon;
revoke all on function public.apply_ical_events(uuid, jsonb, text) from public, anon;
grant execute on function public.save_reservation(uuid, jsonb) to authenticated;
grant execute on function public.add_co_guest(uuid, text, text) to authenticated;
grant execute on function public.remove_co_guest(uuid, uuid) to authenticated;
grant execute on function public.set_reservation_status(uuid, text, text) to authenticated;
grant execute on function public.ical_feeds_for_sync(uuid) to authenticated;
grant execute on function public.apply_ical_events(uuid, jsonb, text) to authenticated;

-- ===== 20261219000006_operations.sql =====
-- HostFlow · Phase 1E · day-to-day work: stock counts, purchases with receipt photos,
-- Welcome Set preparation, housekeeping, lockers and bicycles.

alter table public.purchases add column if not exists photo_path text;   -- private Storage path, never public

-- ---------------------------------------------------------------------
-- Stock count in one step (create + confirm). Opening count only once, and only as the first ledger entry.
-- p_lines: [{item_id, qty}]
-- ---------------------------------------------------------------------
create or replace function public.submit_stock_count(p_property uuid, p_opening boolean, p_lines jsonb, p_note text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare cid uuid; l jsonb;
begin
  if not private.can(p_property, 'inventory_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_array_length(coalesce(p_lines, '[]')) = 0 then raise exception 'nothing counted' using errcode = '22023'; end if;
  if not p_opening and not exists (select 1 from public.stock_counts where property_id = p_property and is_opening and status = 'confirmed') then
    raise exception 'confirm the opening stock first' using errcode = 'P0001'; end if;
  insert into public.stock_counts(property_id, is_opening, counted_on, note)
  values (p_property, p_opening, (now() at time zone 'Asia/Bangkok')::date, nullif(btrim(p_note), '')) returning id into cid;
  for l in select * from jsonb_array_elements(p_lines) loop
    if not exists (select 1 from public.inventory_items where id = (l->>'item_id')::uuid and property_id = p_property) then
      raise exception 'item not found' using errcode = 'P0002'; end if;
    if (l->>'qty')::numeric < 0 then raise exception 'counted quantity cannot be negative' using errcode = '22023'; end if;
    insert into public.stock_count_lines(property_id, count_id, item_id, counted_qty)
    values (p_property, cid, (l->>'item_id')::uuid, round((l->>'qty')::numeric, 2));
  end loop;
  perform public.confirm_stock_count(cid);
  return cid;
end $$;

-- Attach the receipt photo path after upload (path must sit in this property's folder).
create or replace function public.set_purchase_photo(p_purchase uuid, p_path text)
returns void language plpgsql security definer set search_path = '' as $$
declare p record;
begin
  select * into p from public.purchases where id = p_purchase;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'inventory_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_path is null or split_part(p_path, '/', 1) <> p.property_id::text then raise exception 'invalid path' using errcode = '22023'; end if;
  update public.purchases set photo_path = p_path where id = p.id;
end $$;

-- ---------------------------------------------------------------------
-- Daily work board for every member (housekeeping included). No guest names, no prices.
-- ---------------------------------------------------------------------
create or replace function public.work_board(p_property uuid, p_from date, p_to date)
returns table (reservation_room_id uuid, reservation_id uuid, room_code text, check_in_date date, check_out_date date,
               guests_count int, status public.booking_status, early_check_in_time time, late_check_out_time time,
               expected_arrival_time time, luggage_storage boolean, bikes_requested int,
               preparation_id uuid, prepared_at timestamptz, cleaned_at timestamptz, locker_code text, needs jsonb)
language sql stable security definer set search_path = '' as $$
  select rr.id, r.id, rm.code, rr.check_in_date, rr.check_out_date, rr.guests_count, r.status,
         r.early_check_in_time, r.late_check_out_time, r.expected_arrival_time, r.luggage_storage, r.bikes_requested,
         w.id, w.prepared_at,
         (select t.completed_at from public.housekeeping_tasks t where t.reservation_room_id = rr.id and t.type = 'clean' and t.status = 'done'),
         (select l.code from public.locker_assignments la join public.lockers l on l.id = la.locker_id where la.reservation_id = r.id and la.active),
         coalesce(case when w.id is not null then
                    (select jsonb_agg(jsonb_build_object('item_id', e->>'item_id', 'qty', (e->>'qty')::numeric,
                             'name_th', i.name_th, 'name_en', i.name_en, 'unit_th', i.unit_th, 'unit_en', i.unit_en) order by i.name_th)
                       from jsonb_array_elements(w.snapshot) e join public.inventory_items i on i.id = (e->>'item_id')::uuid)
                  else
                    (select jsonb_agg(jsonb_build_object('item_id', n.item_id, 'qty', n.qty,
                             'name_th', i.name_th, 'name_en', i.name_en, 'unit_th', i.unit_th, 'unit_en', i.unit_en) order by i.name_th)
                       from public.welcome_needs n join public.inventory_items i on i.id = n.item_id
                      where n.reservation_room_id = rr.id and n.qty > 0) end, '[]'::jsonb)
  from public.reservation_rooms rr
  join public.reservations r on r.id = rr.reservation_id
  join public.rooms rm on rm.id = rr.room_id
  left join public.welcome_preparations w on w.reservation_room_id = rr.id and w.reversed_at is null
  where rr.property_id = p_property and private.is_member(p_property)
    and r.status in ('confirmed', 'checked_in', 'checked_out')
    and rr.check_out_date >= p_from and rr.check_in_date <= p_to
  order by rr.check_in_date, rm.code
$$;


-- Room cleaned after the guest left (any member). One clean task per room-stay.
create or replace function public.mark_room_cleaned(p_reservation_room uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare rr record;
begin
  select rr2.*, r.status into rr from public.reservation_rooms rr2 join public.reservations r on r.id = rr2.reservation_id
   where rr2.id = p_reservation_room;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(rr.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if rr.check_out_date > (now() at time zone 'Asia/Bangkok')::date and rr.status <> 'checked_out' then
    raise exception 'guest has not checked out yet' using errcode = 'P0001'; end if;
  insert into public.housekeeping_tasks(property_id, room_id, reservation_room_id, type, due_at, status, completed_by, completed_at)
  values (rr.property_id, rr.room_id, rr.id, 'clean', (rr.check_out_date + time '12:00') at time zone 'Asia/Bangkok', 'done', auth.uid(), now())
  on conflict (reservation_room_id, type) do update set status = 'done', completed_by = auth.uid(), completed_at = now();
  perform private.audit(rr.property_id, 'room_cleaned', 'reservation_rooms', rr.id::text, null, null);
end $$;

-- One-off extra items for one stay, without touching the standard rules. Only before preparation.
create or replace function public.add_welcome_extra(p_reservation_room uuid, p_item uuid, p_qty numeric, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rr record; eid uuid;
begin
  select * into rr from public.reservation_rooms where id = p_reservation_room;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(rr.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.welcome_preparations where reservation_room_id = rr.id and reversed_at is null) then
    raise exception 'already prepared' using errcode = 'P0001'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'quantity must be more than 0' using errcode = '22023'; end if;
  if not exists (select 1 from public.inventory_items where id = p_item and property_id = rr.property_id) then
    raise exception 'item not found' using errcode = 'P0002'; end if;
  insert into public.reservation_extras(property_id, reservation_room_id, item_id, qty, reason)
  values (rr.property_id, rr.id, p_item, round(p_qty, 2), nullif(btrim(p_reason), '')) returning id into eid;
  return eid;
end $$;

create or replace function public.remove_welcome_extra(p_extra uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare e record;
begin
  select * into e from public.reservation_extras where id = p_extra;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(e.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.welcome_preparations where reservation_room_id = e.reservation_room_id and reversed_at is null) then
    raise exception 'already prepared' using errcode = 'P0001'; end if;
  delete from public.reservation_extras where id = e.id;
end $$;

-- ---------------------------------------------------------------------
-- Lockers: 1 booking = 1 locker, code changed per booking, stored encrypted.
-- ---------------------------------------------------------------------
create or replace function public.assign_locker(p_reservation uuid, p_locker uuid, p_pin text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; aid uuid;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'locker_pin') then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status not in ('confirmed', 'checked_in') then raise exception 'booking is not active' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.lockers where id = p_locker and property_id = r.property_id) then
    raise exception 'locker not found' using errcode = 'P0002'; end if;
  if coalesce(p_pin, '') !~ '^[0-9]{3,8}$' then raise exception 'invalid code' using errcode = '22023'; end if;
  delete from public.locker_assignments where reservation_id = r.id;      -- re-assign = replace (1 booking = 1 locker)
  insert into public.locker_assignments(property_id, locker_id, reservation_id, valid_from, valid_to, pin_enc)
  values (r.property_id, p_locker, r.id, r.check_in_date, r.check_out_date, private.enc(p_pin)) returning id into aid;
  perform private.audit(r.property_id, 'assign_locker', 'locker_assignments', aid::text, null, jsonb_build_object('locker', p_locker));
  return aid;
end $$;

-- After the guest leaves, the dial is turned to a new code: record that it was done.
create or replace function public.confirm_locker_reset(p_assignment uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  select * into a from public.locker_assignments where id = p_assignment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(a.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.locker_assignments set code_reset_confirmed_at = now(), active = false, pin_enc = null where id = a.id;
  perform private.audit(a.property_id, 'locker_reset', 'locker_assignments', a.id::text, null, null);
end $$;

-- Cancelled / no-show bookings release their locker.
create or replace function private.release_locker()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status in ('cancelled', 'no_show') and old.status is distinct from new.status then
    update public.locker_assignments set active = false where reservation_id = new.id;
    update public.bicycle_loans set returned_at = now() where reservation_id = new.id and returned_at is null;
  end if;
  return new;
end $$;
drop trigger if exists reservations_release_locker on public.reservations;
create trigger reservations_release_locker after update of status on public.reservations
  for each row execute function private.release_locker();

-- ---------------------------------------------------------------------
-- Bicycles (free for guests): lend and return.
-- ---------------------------------------------------------------------
create or replace function public.lend_bicycle(p_reservation uuid, p_bicycle uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; lid uuid;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'bookings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'checked_in' then raise exception 'lend bicycles to checked-in guests only' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.bicycles where id = p_bicycle and property_id = r.property_id) then
    raise exception 'bicycle not found' using errcode = 'P0002'; end if;
  insert into public.bicycle_loans(property_id, bicycle_id, reservation_id) values (r.property_id, p_bicycle, r.id) returning id into lid;
  return lid;
exception when unique_violation then
  raise exception 'this bicycle is already out' using errcode = 'P0001';
end $$;

create or replace function public.return_bicycle(p_loan uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.bicycle_loans where id = p_loan;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(l.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.bicycle_loans set returned_at = now() where id = l.id and returned_at is null;
end $$;

-- Bicycles and lockers overview for every member (no codes, no names).
create or replace function public.equipment_status(p_property uuid)
returns table (kind text, id uuid, label text, in_use boolean, room_code text, loan_id uuid, assignment_id uuid, reset_pending boolean)
language sql stable security definer set search_path = '' as $$
  select 'bicycle', b.id, b.name, l.id is not null,
         (select rm.code from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = l.reservation_id limit 1),
         l.id, null::uuid, false
    from public.bicycles b left join public.bicycle_loans l on l.bicycle_id = b.id and l.returned_at is null
   where b.property_id = p_property and private.is_member(p_property)
  union all
  select 'locker', k.id, k.code, a.id is not null,
         (select rm.code from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = a.reservation_id limit 1),
         null, a.id,
         a.id is not null and exists (select 1 from public.reservations r where r.id = a.reservation_id and r.status = 'checked_out')
    from public.lockers k
    left join lateral (select * from public.locker_assignments a2
                        where a2.locker_id = k.id and a2.active and a2.valid_from <= (now() at time zone 'Asia/Bangkok')::date
                        order by a2.valid_from desc limit 1) a on true
   where k.property_id = p_property and private.is_member(p_property)
  order by 1, 3
$$;

-- ---------------------------------------------------------------------
-- Private Storage bucket for purchase receipt photos: <property_id>/<file>
-- ---------------------------------------------------------------------
create or replace function private.try_uuid(p text) returns uuid language plpgsql immutable as $$
begin return p::uuid; exception when others then return null; end $$;
revoke all on function private.try_uuid(text) from public, anon;
grant execute on function private.try_uuid(text) to authenticated;

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
    values ('receipts', 'receipts', false, 8388608, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
    on conflict (id) do nothing;
    execute 'drop policy if exists hf_receipts_read on storage.objects';
    execute 'drop policy if exists hf_receipts_write on storage.objects';
    execute $p$create policy hf_receipts_read on storage.objects for select to authenticated using (
      bucket_id = 'receipts' and (private.can(private.try_uuid(split_part(name, '/', 1)), 'inventory_edit')
                                  or private.can(private.try_uuid(split_part(name, '/', 1)), 'finance_view')))$p$;
    execute $p$create policy hf_receipts_write on storage.objects for insert to authenticated with check (
      bucket_id = 'receipts' and private.can(private.try_uuid(split_part(name, '/', 1)), 'inventory_edit'))$p$;
  end if;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.submit_stock_count(uuid, boolean, jsonb, text)', 'public.set_purchase_photo(uuid, text)',
    'public.work_board(uuid, date, date)', 'public.mark_room_cleaned(uuid)', 'public.add_welcome_extra(uuid, uuid, numeric, text)',
    'public.remove_welcome_extra(uuid)', 'public.assign_locker(uuid, uuid, text)', 'public.confirm_locker_reset(uuid)',
    'public.lend_bicycle(uuid, uuid)', 'public.return_bicycle(uuid)', 'public.equipment_status(uuid)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ===== 20261220000007_money.sql =====
-- =====================================================================
-- HostFlow · Phase 1F · money: payments, receipts, expenses, monthly report
-- Every money write goes through a function that checks permission,
-- validates the amount (2 decimals), blocks duplicates and writes the audit log.
-- =====================================================================

alter table public.transactions add column if not exists void_reason text;

-- One receipt number per payment. Thai and English are two printings of the same receipt.
drop index if exists public.one_live_receipt_per_payment;
create unique index one_live_receipt_per_payment on public.receipts (payment_id) where voided_at is null;

-- Expense categories (kept fixed so monthly reports group cleanly).
create or replace function private.expense_categories()
returns text[] language sql immutable as $$
  select array['supplies','utilities','internet','cleaning','laundry','repair','platform_fee','tax','other']
$$;

create or replace function private.today_at(p_property uuid)
returns date language sql stable security definer set search_path = '' as $$
  select (now() at time zone coalesce((select timezone from public.properties where id = p_property), 'Asia/Bangkok'))::date
$$;

create or replace function private.check_money(p numeric)
returns numeric language plpgsql immutable as $$
begin
  if p is null or p <= 0 or p <> round(p, 2) or p >= 10000000000 then
    raise exception 'invalid amount' using errcode = 'P0001'; end if;
  return p;
end $$;

-- ---------------------------------------------------------------------
-- Payments for a booking
-- p: {kind, method, amount, received_on, reference, note, idempotency_key, allow_duplicate}
-- ---------------------------------------------------------------------
create or replace function public.record_payment(p_reservation uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; pid uuid; amt numeric; k public.payment_kind; m public.payment_method; d date; idem uuid; got numeric;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;

  idem := private.try_uuid(p->>'idempotency_key');
  if idem is null then raise exception 'missing idempotency key' using errcode = 'P0001'; end if;
  select id into pid from public.payments where property_id = r.property_id and idempotency_key = idem;
  if found then return pid; end if;

  begin
    k := (p->>'kind')::public.payment_kind;
    m := (p->>'method')::public.payment_method;
    d := (p->>'received_on')::date;
    amt := (p->>'amount')::numeric;
  exception when others then raise exception 'invalid payment' using errcode = 'P0001'; end;
  if k is null or m is null or d is null then raise exception 'invalid payment' using errcode = 'P0001'; end if;
  perform private.check_money(amt);
  if d > private.today_at(r.property_id) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  if k = 'channel_payout' and r.channel <> 'airbnb' then
    raise exception 'payouts are for Airbnb bookings only' using errcode = 'P0001'; end if;

  select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) into got
    from public.payments where reservation_id = r.id and voided_at is null;
  if k = 'refund' and amt > got then
    raise exception 'refund is more than the money received' using errcode = 'P0001'; end if;

  if not coalesce((p->>'allow_duplicate')::boolean, false) and exists (
    select 1 from public.payments x where x.reservation_id = r.id and x.voided_at is null
       and x.kind = k and x.amount = amt and x.received_on = d) then
    raise exception 'possible duplicate payment' using errcode = 'P0001'; end if;

  insert into public.payments(property_id, reservation_id, kind, method, amount, received_on, reference, note, idempotency_key)
  values (r.property_id, r.id, k, m, amt, d, nullif(trim(p->>'reference'), ''), nullif(trim(p->>'note'), ''), idem)
  returning id into pid;
  perform private.audit(r.property_id, 'record', 'payments', pid::text, null,
    jsonb_build_object('reservation_id', r.id, 'kind', k, 'method', m, 'amount', amt, 'received_on', d));
  return pid;
end $$;

-- A mistaken payment is voided (kept in history), never deleted. Its receipt is voided with it.
create or replace function public.void_payment(p_payment uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare p record; left_after numeric;
begin
  select * into p from public.payments where id = p_payment for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  if p.kind <> 'refund' then
    select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) - p.amount into left_after
      from public.payments where reservation_id = p.reservation_id and voided_at is null;
    if left_after < 0 then raise exception 'void the refund first' using errcode = 'P0001'; end if;
  end if;
  update public.payments set voided_at = now(), void_reason = trim(p_reason) where id = p.id;
  update public.receipts set voided_at = now(), void_reason = 'payment voided: ' || trim(p_reason)
   where payment_id = p.id and voided_at is null;
  perform private.audit(p.property_id, 'void', 'payments', p.id::text, to_jsonb(p), jsonb_build_object('reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------
-- Receipts: one number per payment, gap-free per property per year,
-- content frozen at issue (snapshot). TH/EN only changes the printed labels.
-- ---------------------------------------------------------------------
create or replace function public.issue_receipt(p_payment uuid, p_lang text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare p record; prop record; r record; g text; rooms text; yr int; seq int; rid uuid; num text;
begin
  select * into p from public.payments where id = p_payment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p.voided_at is not null or p.kind not in ('deposit','payment') then
    raise exception 'receipts are issued for deposits and payments only' using errcode = 'P0001'; end if;
  if p_lang not in ('th','en') then raise exception 'invalid language' using errcode = 'P0001'; end if;
  perform 1 from public.payments where id = p.id for update;   -- one issuer at a time per payment
  select id into rid from public.receipts where payment_id = p.id and voided_at is null;
  if found then return rid; end if;

  select * into prop from public.properties where id = p.property_id;
  select * into r from public.reservations where id = p.reservation_id;
  select gu.full_name into g from public.reservation_guests rg join public.guests gu on gu.id = rg.guest_id
   where rg.reservation_id = p.reservation_id and rg.is_primary;
  select string_agg(rm.code, ', ' order by rm.code) into rooms
    from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = p.reservation_id;

  yr := extract(year from (now() at time zone prop.timezone))::int;
  insert into public.receipt_sequences(property_id, year, last_value) values (p.property_id, yr, 1)
  on conflict (property_id, year) do update set last_value = public.receipt_sequences.last_value + 1
  returning last_value into seq;
  num := prop.receipt_prefix || yr || '-' || lpad(seq::text, 4, '0');

  insert into public.receipts(property_id, payment_id, number, language, snapshot)
  values (p.property_id, p.id, num, p_lang, jsonb_build_object(
    'number', num,
    'issued_on', (now() at time zone prop.timezone)::date,
    'property', jsonb_build_object('name', prop.name, 'legal_name', coalesce(prop.legal_name, prop.name), 'address', prop.address,
                                   'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name),
    'guest_name', g,
    'stay', case when r.id is null then null else jsonb_build_object(
              'rooms', rooms, 'check_in', r.check_in_date, 'check_out', r.check_out_date,
              'nights', r.check_out_date - r.check_in_date) end,
    'kind', p.kind, 'method', p.method, 'amount', p.amount, 'currency', prop.currency,
    'received_on', p.received_on, 'reference', p.reference))
  returning id into rid;
  perform private.audit(p.property_id, 'issue', 'receipts', rid::text, null, jsonb_build_object('number', num, 'payment_id', p.id));
  return rid;
end $$;

create or replace function public.void_receipt(p_receipt uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare rc record;
begin
  select * into rc from public.receipts where id = p_receipt for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(rc.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if rc.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.receipts set voided_at = now(), void_reason = trim(p_reason) where id = rc.id;
  perform private.audit(rc.property_id, 'void', 'receipts', rc.id::text, jsonb_build_object('number', rc.number),
    jsonb_build_object('reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------
-- Expenses not tied to a booking. p: {category, amount, occurred_on, note, idempotency_key}
-- ---------------------------------------------------------------------
create or replace function public.record_expense(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare tid uuid; idem uuid; amt numeric; d date; cat text := p->>'category'; note text := nullif(trim(p->>'note'), '');
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  idem := private.try_uuid(p->>'idempotency_key');
  if idem is null then raise exception 'missing idempotency key' using errcode = 'P0001'; end if;
  select id into tid from public.transactions where property_id = p_property and idempotency_key = idem;
  if found then return tid; end if;
  if cat is null or not (cat = any(private.expense_categories())) then raise exception 'invalid category' using errcode = 'P0001'; end if;
  if cat = 'other' and note is null then raise exception 'please describe the expense' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'occurred_on')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null then raise exception 'date_required' using errcode = 'P0001'; end if;
  if d > private.today_at(p_property) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;

  insert into public.transactions(property_id, type, category, amount, occurred_on, note, idempotency_key)
  values (p_property, 'expense', cat, amt, d, note, idem) returning id into tid;
  perform private.audit(p_property, 'record', 'transactions', tid::text, null,
    jsonb_build_object('category', cat, 'amount', amt, 'occurred_on', d));
  return tid;
end $$;

create or replace function public.void_expense(p_txn uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare t record;
begin
  select * into t from public.transactions where id = p_txn for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(t.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if t.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if t.purchase_id is not null then raise exception 'this expense comes from a stock purchase' using errcode = 'P0001'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.transactions set voided_at = now(), void_reason = trim(p_reason) where id = t.id;
  perform private.audit(t.property_id, 'void', 'transactions', t.id::text, to_jsonb(t), jsonb_build_object('reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------
-- Monthly report (one call, numbers only — no guest names).
-- cash: money that moved in the month (by date received / spent)
-- stays: bookings by nights that fall in the month (a stay over month end is split by night)
-- ---------------------------------------------------------------------
create or replace function public.finance_month(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; days int; rooms int; res jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  select count(*) into rooms from public.rooms where property_id = p_property and status = 'active';

  with pay as (
    select kind, amount from public.payments
     where property_id = p_property and voided_at is null and received_on >= m0 and received_on < m1
  ), exp as (
    select category, amount from public.transactions
     where property_id = p_property and voided_at is null and type = 'expense' and occurred_on >= m0 and occurred_on < m1
  ), stay as (
    select r.id, r.channel, r.status, r.check_in_date, r.check_out_date, coalesce(r.gross_amount, 0) gross, r.gross_amount is null as no_price,
           r.channel_fee fee, (r.check_out_date - r.check_in_date) as nights_total,
           (least(r.check_out_date, m1) - greatest(r.check_in_date, m0)) as nights_in
      from public.reservations r
     where r.property_id = p_property and r.status not in ('cancelled')
       and r.check_in_date < m1 and r.check_out_date > m0
  ), room_nights as (
    select coalesce(sum(least(rr.check_out_date, m1) - greatest(rr.check_in_date, m0)), 0) n
      from public.reservation_rooms rr join public.reservations r on r.id = rr.reservation_id
     where rr.property_id = p_property and rr.active and r.status in ('confirmed','checked_in','checked_out')
       and rr.check_in_date < m1 and rr.check_out_date > m0
  )
  select jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'cash', jsonb_build_object(
      'received', (select coalesce(sum(amount), 0) from pay where kind <> 'refund'),
      'refunded', (select coalesce(sum(amount), 0) from pay where kind = 'refund'),
      'expenses', (select coalesce(sum(amount), 0) from exp),
      'net', (select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) from pay)
             - (select coalesce(sum(amount), 0) from exp)),
    'expenses_by_category', coalesce((select jsonb_object_agg(category, total) from
             (select category, sum(amount) total from exp group by category) x), '{}'::jsonb),
    'stays', jsonb_build_object(
      'bookings', (select count(*) from stay where status <> 'no_show'),
      'no_show', (select count(*) from stay where status = 'no_show'),
      'missing_price', (select count(*) from stay where no_price and status <> 'no_show'),
      'room_nights', (select n from room_nights),
      'available_room_nights', rooms * days,
      'occupancy_pct', case when rooms * days = 0 then 0 else round((select n from room_nights) * 100.0 / (rooms * days), 1) end,
      -- money of each stay is split by the share of its nights in this month
      'gross', (select coalesce(round(sum(gross * nights_in / nights_total), 2), 0) from stay),
      'channel_fee', (select coalesce(round(sum(fee * nights_in / nights_total), 2), 0) from stay),
      'expected_net', (select coalesce(round(sum((gross - fee) * nights_in / nights_total), 2), 0) from stay),
      'by_channel', coalesce((select jsonb_object_agg(channel, n) from
             (select channel, count(*) n from stay where status <> 'no_show' group by channel) x), '{}'::jsonb))
  ) into res;
  return res;
end $$;

-- ---------------------------------------------------------------------
-- Privileges: money tables are written only through the functions above.
-- ---------------------------------------------------------------------
revoke insert, update, delete on public.payments, public.transactions from authenticated, anon;
revoke update on public.receipts from authenticated, anon;

revoke all on function private.expense_categories(), private.today_at(uuid), private.check_money(numeric) from public, anon;
revoke all on function public.record_payment(uuid, jsonb), public.void_payment(uuid, text), public.issue_receipt(uuid, text),
  public.void_receipt(uuid, text), public.record_expense(uuid, jsonb), public.void_expense(uuid, text),
  public.finance_month(uuid, date) from public, anon;
grant execute on function public.record_payment(uuid, jsonb), public.void_payment(uuid, text), public.issue_receipt(uuid, text),
  public.void_receipt(uuid, text), public.record_expense(uuid, jsonb), public.void_expense(uuid, text),
  public.finance_month(uuid, date) to authenticated;

-- ===== 20261220000008_tm30.sql =====
-- =====================================================================
-- HostFlow · Phase 1G · TM.30 (notification of a foreigner's residence)
-- HostFlow never submits anything to Immigration. It keeps the data the owner
-- needs, shows the 24-hour deadline per person, and records the official
-- reference number + evidence after the owner has reported on the official site.
-- =====================================================================

-- One list for the TM.30 screen. Needs the 'tm30' permission. Passport shows last 4 digits only.
create or replace function public.tm30_list(p_property uuid, p_from date)
returns table (reservation_id uuid, guest_id uuid, full_name text, nationality char(3), is_primary boolean,
               rooms text, check_in_date date, check_out_date date, booking_status public.booking_status,
               actual_check_in_at timestamptz, due_at timestamptz, status text,
               passport_last4 text, issuing_country char(3), visa_type text, entry_date date, point_of_entry text,
               arrival_card_no text, stay_permitted_until date,
               reference_no text, reported_at timestamptz, evidence_path text, confirmed_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
  select s.reservation_id, s.guest_id, g.full_name, g.nationality, rg.is_primary,
         (select string_agg(rm.code, ', ' order by rm.code) from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id
           where rr.reservation_id = s.reservation_id),
         r.check_in_date, r.check_out_date, r.status, s.actual_check_in_at, s.due_at, s.status,
         d.passport_last4, d.issuing_country, d.visa_type, d.entry_date, d.point_of_entry, d.arrival_card_no, d.stay_permitted_until,
         t.reference_no, t.reported_at, t.evidence_path, t.confirmed_at
  from public.tm30_status s
  join public.guests g on g.id = s.guest_id
  join public.reservations r on r.id = s.reservation_id
  join public.reservation_guests rg on rg.reservation_id = s.reservation_id and rg.guest_id = s.guest_id
  left join public.guest_documents d on d.guest_id = s.guest_id and d.doc_type = 'passport'
  left join public.tm30_reports t on t.reservation_id = s.reservation_id and t.guest_id = s.guest_id
  where s.property_id = p_property
    and (r.check_out_date >= p_from or (t.confirmed_at is null and r.status = 'checked_in'))
  order by (s.status = 'reported'), s.due_at nulls last, r.check_in_date, g.full_name;
end $$;

-- Save the guest's nationality and passport details in one step.
-- Blank passport number = keep the one already stored.
create or replace function public.save_tm30_info(p_reservation uuid, p_guest uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; g record; d record; nat text; pass text; country text; entry date; until date;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select gu.* into g from public.guests gu join public.reservation_guests rg on rg.guest_id = gu.id
   where rg.reservation_id = r.id and gu.id = p_guest;
  if not found then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;

  nat := upper(nullif(trim(p->>'nationality'), ''));
  country := upper(nullif(trim(p->>'issuing_country'), ''));
  pass := upper(regexp_replace(coalesce(p->>'passport_no', ''), '\s', '', 'g'));
  if nat is not null and nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if country is not null and country !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if pass <> '' and pass !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
  begin
    entry := nullif(p->>'entry_date', '')::date;
    until := nullif(p->>'stay_permitted_until', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if entry is not null and entry > private.today_at(r.property_id) then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
  if entry is not null and until is not null and until < entry then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;

  if nat is distinct from g.nationality and nat is not null then
    update public.guests set nationality = nat where id = g.id;
  end if;

  select * into d from public.guest_documents where guest_id = g.id and doc_type = 'passport';
  if pass = '' and d.passport_no_enc is null then
    -- no passport yet: store the other details, passport can follow later
    insert into public.guest_documents(property_id, guest_id, issuing_country, visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set issuing_country = excluded.issuing_country, visa_type = excluded.visa_type,
      entry_date = excluded.entry_date, point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  else
    insert into public.guest_documents(property_id, guest_id, passport_no_enc, passport_last4, issuing_country, visa_type,
                                       entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, case when pass <> '' then private.enc(pass) end, case when pass <> '' then right(pass, 4) end,
            country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set
      passport_no_enc = coalesce(excluded.passport_no_enc, public.guest_documents.passport_no_enc),
      passport_last4 = coalesce(excluded.passport_last4, public.guest_documents.passport_last4),
      issuing_country = excluded.issuing_country, visa_type = excluded.visa_type, entry_date = excluded.entry_date,
      point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  end if;
  perform private.audit(g.property_id, 'save_tm30_info', 'guest_documents', g.id::text, null,
    jsonb_build_object('passport_changed', pass <> '', 'nationality', nat));
end $$;

-- Record that the owner HAS reported on the official system (never automatic).
create or replace function public.confirm_tm30(p_reservation uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; tid uuid; ref text := nullif(trim(p_reference), '');
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.reservation_guests where reservation_id = r.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  if p_evidence is not null and split_part(p_evidence, '/', 1) <> r.property_id::text then
    raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  insert into public.tm30_reports(property_id, reservation_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (r.property_id, r.id, p_guest, p_reported_at, ref, p_evidence, auth.uid(), now())
  on conflict (reservation_id, guest_id) do update set reported_at = excluded.reported_at,
    reference_no = excluded.reference_no, evidence_path = coalesce(excluded.evidence_path, public.tm30_reports.evidence_path),
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(r.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest));
  return tid;
end $$;

-- Owner's link to the official reporting website (HostFlow does not guess it).
create or replace function public.set_tm30_portal(p_property uuid, p_url text)
returns void language plpgsql security definer set search_path = '' as $$
declare u text := nullif(trim(p_url), '');
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if u is not null and (u !~ '^https://[^\s/]+\.[^\s]+$' or length(u) > 300) then
    raise exception 'link must start with https://' using errcode = 'P0001'; end if;
  update public.properties set tm30_portal_url = u where id = p_property;
  perform private.audit(p_property, 'set_tm30_portal', 'properties', p_property::text, null, jsonb_build_object('url', u));
end $$;

-- Private storage for TM.30 evidence (screenshot / PDF of the official confirmation).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('tm30', 'tm30', false, 8388608, array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
    on conflict (id) do nothing;
    execute 'drop policy if exists hf_tm30_read on storage.objects';
    execute 'drop policy if exists hf_tm30_write on storage.objects';
    execute $p$create policy hf_tm30_read on storage.objects for select to authenticated using (
      bucket_id = 'tm30' and private.can(private.try_uuid(split_part(name, '/', 1)), 'tm30'))$p$;
    execute $p$create policy hf_tm30_write on storage.objects for insert to authenticated with check (
      bucket_id = 'tm30' and private.can(private.try_uuid(split_part(name, '/', 1)), 'tm30'))$p$;
  end if;
end $$;

revoke all on function public.tm30_list(uuid, date), public.save_tm30_info(uuid, uuid, jsonb),
  public.confirm_tm30(uuid, uuid, text, timestamptz, text), public.set_tm30_portal(uuid, text) from public, anon;
grant execute on function public.tm30_list(uuid, date), public.save_tm30_info(uuid, uuid, jsonb),
  public.confirm_tm30(uuid, uuid, text, timestamptz, text), public.set_tm30_portal(uuid, text) to authenticated;
-- passport details are written only through save_tm30_info / set_passport
revoke execute on function public.set_passport(uuid, text, char, text, date, text, text, date) from anon, public;

-- ===== 20261221000009_monthly.sql =====
-- =====================================================================
-- HostFlow · Phase 2A · part 1: monthly rentals
-- room types, leases (tenants), one occupancy table (daily + monthly never overlap),
-- water/electric meters, bills (monthly + daily), partial payments, deposits held
-- separately from income, invoice numbering with backdating and void history.
--
-- Rules kept from Phase 1: property_id on every table, RLS forced, money numeric(12,2),
-- history is append-only, every money change goes through a function that checks
-- permission and writes the audit log.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Room types, rental mode, building-wide monthly settings
-- ---------------------------------------------------------------------
create type public.rental_mode    as enum ('daily','monthly','flex','storage');
create type public.lease_status   as enum ('draft','active','notice','ended','cancelled');
create type public.invoice_status as enum ('draft','issued','partial','paid','void');

create table public.room_types (
  id                   uuid primary key default gen_random_uuid(),
  property_id          uuid not null references public.properties(id) on delete cascade,
  name                 text not null,
  rental_mode          public.rental_mode not null,
  default_rent         numeric(12,2) check (default_rent is null or default_rent >= 0),
  default_deposit      numeric(12,2) check (default_deposit is null or default_deposit >= 0),
  unique (property_id, name),
  unique (property_id, id)
);

alter table public.rooms
  add column room_type_id uuid,
  add column rental_mode  public.rental_mode not null default 'daily',
  add column floor        int,
  add column monthly_rent numeric(12,2) check (monthly_rent is null or monthly_rent >= 0),
  add foreign key (property_id, room_type_id) references public.room_types(property_id, id);

-- Monthly billing defaults (each lease can override). NULL = not set yet: bills show a warning.
alter table public.properties
  add column electric_unit_price numeric(12,2) check (electric_unit_price is null or electric_unit_price >= 0),
  add column water_unit_price    numeric(12,2) check (water_unit_price is null or water_unit_price >= 0),
  add column water_flat_fee      numeric(12,2) check (water_flat_fee is null or water_flat_fee >= 0),
  add column common_fee          numeric(12,2) check (common_fee is null or common_fee >= 0),
  add column bill_due_day        int not null default 5 check (bill_due_day between 1 and 28),
  add column bill_note           text,
  add column invoice_prefix      text not null default 'INV',
  -- shown to the tenant on the bill link: [{bank, account_name, account_no}]
  add column pay_to              jsonb not null default '[]'::jsonb;

-- ---------------------------------------------------------------------
-- 2. Leases and occupants (tenants reuse the guests table: one person record)
-- ---------------------------------------------------------------------
create table public.leases (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  room_id          uuid not null,
  lease_no         text not null,
  status           public.lease_status not null default 'active',
  start_date       date not null,
  end_date         date,                         -- null = month-to-month
  move_out_date    date,                         -- planned (notice) or actual (ended)
  monthly_rent     numeric(12,2) not null check (monthly_rent >= 0),
  deposit_amount   numeric(12,2) not null default 0 check (deposit_amount >= 0),   -- agreed amount
  due_day          int not null default 5 check (due_day between 1 and 28),
  water_mode       text not null default 'flat' check (water_mode in ('flat','metered','none')),
  water_flat       numeric(12,2) check (water_flat is null or water_flat >= 0),     -- null = property default
  water_unit_price numeric(12,2) check (water_unit_price is null or water_unit_price >= 0),
  electric_unit_price numeric(12,2) check (electric_unit_price is null or electric_unit_price >= 0),
  common_fee       numeric(12,2) check (common_fee is null or common_fee >= 0),
  prorate          boolean not null default true,  -- first/last month charged by days
  note             text,
  moved_in_at      timestamptz,                    -- actual key hand-over (TM.30 clock for foreigners)
  ended_at         timestamptz,
  end_reason       text,
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  check (end_date is null or end_date > start_date),
  check (move_out_date is null or move_out_date > start_date),
  check (status <> 'ended' or move_out_date is not null),
  unique (property_id, lease_no),
  unique (property_id, id)
);
create index on public.leases (property_id, status);

create table public.lease_occupants (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  lease_id     uuid not null,
  guest_id     uuid not null,
  is_primary   boolean not null default false,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  unique (lease_id, guest_id)
);
create unique index one_primary_tenant on public.lease_occupants (lease_id) where is_primary;

create table public.lease_sequences (
  property_id uuid not null references public.properties(id) on delete cascade,
  year        int not null,
  last_value  int not null default 0,
  primary key (property_id, year)
);

-- ---------------------------------------------------------------------
-- 3. One occupancy table: a daily booking and a lease can never hold the same room on the same night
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
  if tg_op <> 'DELETE' and new.status in ('active','notice','ended') then
    insert into public.room_occupancies(property_id, room_id, lease_id, period)
    values (new.property_id, new.room_id, new.id,
            daterange(new.start_date, coalesce(new.move_out_date, new.end_date), '[)'));
  end if;
  return coalesce(new, old);
end $$;
create trigger occ_lease after insert or update or delete on public.leases
  for each row execute function private.sync_occ_lease();

-- existing bookings join the occupancy table
insert into public.room_occupancies(property_id, room_id, reservation_room_id, period)
select property_id, room_id, id, daterange(check_in_date, check_out_date, '[)') from public.reservation_rooms where active;

-- ---------------------------------------------------------------------
-- 4. Meters and readings (append-only; a correction supersedes the old reading and needs a reason)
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
  read_type      text not null default 'regular' check (read_type in ('move_in','regular','move_out')),
  reading        numeric(12,2) not null check (reading >= 0),
  supersedes_id  uuid,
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

create view public.meter_readings_current with (security_invoker = true) as
  select r.* from public.meter_readings r
  where not exists (select 1 from public.meter_readings s where s.supersedes_id = r.id);

-- order of readings on one meter: month, then move_in < regular < move_out
create or replace function private.read_order(p_month date, p_type text)
returns int language sql immutable as $$
  select (extract(year from p_month)::int * 12 + extract(month from p_month)::int) * 10
         + case p_type when 'move_in' then 0 when 'regular' then 1 else 2 end
$$;

-- previous current reading of the same meter (null if none)
create or replace function private.prev_reading(p_meter uuid, p_month date, p_type text)
returns numeric language sql stable security definer set search_path = '' as $$
  select r.reading from public.meter_readings_current r
  where r.meter_id = p_meter and private.read_order(r.period_month, r.read_type) < private.read_order(p_month, p_type)
  order by private.read_order(r.period_month, r.read_type) desc limit 1
$$;

-- ---------------------------------------------------------------------
-- 5. Bills (one table for monthly and daily). Number given at issue, never reused.
--    A bill is changed only while draft. After issue: void (with reason, kept) and issue a new one.
-- ---------------------------------------------------------------------
create table public.doc_sequences (
  property_id uuid not null references public.properties(id) on delete cascade,
  doc_type    text not null,
  year        int not null,
  last_value  int not null default 0,
  primary key (property_id, doc_type, year)
);

create table public.invoices (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null references public.properties(id) on delete cascade,
  lease_id        uuid,
  reservation_id  uuid,
  kind            text not null check (kind in ('monthly','daily','move_out','other')),
  invoice_no      text,
  period_month    date check (period_month is null or extract(day from period_month) = 1),
  issue_date      date,
  due_date        date,
  status          public.invoice_status not null default 'draft',
  total           numeric(12,2) not null default 0 check (total >= 0),
  paid            numeric(12,2) not null default 0 check (paid >= 0),
  needs_review    text,                            -- e.g. missing meter reading; shown in red
  backdate_reason text,
  snapshot        jsonb,                           -- what was printed, frozen at issue
  issued_at       timestamptz,
  issued_by       uuid,
  void_reason     text,
  voided_at       timestamptz,
  voided_by       uuid,
  replaces_id     uuid,                            -- new bill issued after voiding this one
  source          text not null default 'hostflow' check (source in ('hostflow','import')),
  legacy_ref      text,                            -- e.g. old system status, for reconciliation only
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id),
  foreign key (property_id, replaces_id) references public.invoices(property_id, id),
  check (num_nonnulls(lease_id, reservation_id) <= 1),
  check (kind <> 'monthly' or (lease_id is not null and period_month is not null)),
  check (kind <> 'daily' or reservation_id is not null),
  check (paid <= total),
  check (status = 'draft' or status = 'void' or (invoice_no is not null and issue_date is not null and due_date is not null)),
  check (status <> 'void' or length(trim(coalesce(void_reason,''))) > 0),
  unique (property_id, invoice_no),
  unique (property_id, id)
);
-- one live bill per lease per month, one live bill per booking (no double billing)
create unique index one_live_bill_per_lease_month on public.invoices (lease_id, period_month)
  where status <> 'void' and kind = 'monthly';
create unique index one_live_bill_per_booking on public.invoices (reservation_id)
  where status <> 'void' and kind = 'daily';
create index on public.invoices (property_id, status, due_date);

create table public.invoice_lines (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  invoice_id    uuid not null,
  sort          int not null default 0,
  kind          text not null check (kind in ('rent','electric','water','common','room','late_fee','damage','other','discount')),
  description   text not null,
  quantity      numeric(12,2) not null default 1,
  unit_price    numeric(12,2) not null,
  amount        numeric(12,2) not null,
  meter_reading_id uuid,
  prev_reading  numeric(12,2),
  curr_reading  numeric(12,2),
  foreign key (property_id, invoice_id) references public.invoices(property_id, id) on delete cascade,
  foreign key (property_id, meter_reading_id) references public.meter_readings(property_id, id),
  check (kind = 'discount' or amount >= 0),
  check (kind <> 'discount' or amount <= 0)
);

create or replace function private.invoice_lines_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare inv uuid := coalesce(new.invoice_id, old.invoice_id); st public.invoice_status;
begin
  select status into st from public.invoices where id = inv;
  if st is not null and st <> 'draft' then
    raise exception 'invoice already issued; void it and issue a new one' using errcode = 'P0001';
  end if;
  return coalesce(new, old);
end $$;
create trigger invoice_lines_frozen before insert or update or delete on public.invoice_lines
  for each row execute function private.invoice_lines_guard();

create or replace function private.invoice_total()
returns trigger language plpgsql security definer set search_path = '' as $$
declare inv uuid := coalesce(new.invoice_id, old.invoice_id);
begin
  update public.invoices set total = greatest(0, coalesce((select sum(amount) from public.invoice_lines where invoice_id = inv), 0))
   where id = inv and status = 'draft';
  return null;
end $$;
create trigger invoice_lines_total after insert or update or delete on public.invoice_lines
  for each row execute function private.invoice_total();

-- After issue, only payment status / void columns may change.
create or replace function private.freeze_invoice()
returns trigger language plpgsql as $$
begin
  if old.status <> 'draft' and (new.total is distinct from old.total or new.invoice_no is distinct from old.invoice_no
     or new.issue_date is distinct from old.issue_date or new.due_date is distinct from old.due_date
     or new.snapshot is distinct from old.snapshot or new.lease_id is distinct from old.lease_id
     or new.reservation_id is distinct from old.reservation_id or new.period_month is distinct from old.period_month) then
    raise exception 'invoice already issued; void it and issue a new one' using errcode = 'P0001';
  end if;
  if old.status = 'void' and new.status <> 'void' then
    raise exception 'a voided invoice cannot be brought back' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger invoices_frozen before update on public.invoices
  for each row execute function private.freeze_invoice();
create trigger invoices_no_delete before delete on public.invoices
  for each row execute function private.block_change();

-- ---------------------------------------------------------------------
-- 6. Payments for monthly bills: one payment may cover several bills (partial payments)
-- ---------------------------------------------------------------------
alter table public.payments
  add column lease_id uuid,
  add column deposit_offset boolean not null default false,   -- paid from the tenant's deposit: no cash moved
  add column slip_id uuid,
  add foreign key (property_id, lease_id) references public.leases(property_id, id),
  add constraint payment_one_stay check (num_nonnulls(reservation_id, lease_id) <= 1);

create table public.payment_allocations (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  payment_id   uuid not null,
  invoice_id   uuid not null,
  amount       numeric(12,2) not null check (amount <> 0),   -- negative = reversal when a payment is voided
  reverses_id  uuid,
  created_at   timestamptz not null default now(),
  foreign key (property_id, payment_id) references public.payments(property_id, id),
  foreign key (property_id, invoice_id) references public.invoices(property_id, id),
  check ((amount > 0) = (reverses_id is null))
);
create unique index one_alloc_reversal on public.payment_allocations (reverses_id) where reverses_id is not null;

create or replace function private.apply_allocation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare inv public.invoices; np numeric;
begin
  select * into inv from public.invoices where id = new.invoice_id for update;
  if new.amount > 0 and inv.status not in ('issued','partial') then raise exception 'invoice not payable' using errcode = 'P0001'; end if;
  np := inv.paid + new.amount;
  if np > inv.total then raise exception 'payment exceeds balance' using errcode = 'P0001'; end if;
  if np < 0 then raise exception 'invalid reversal' using errcode = 'P0001'; end if;
  if new.amount > 0 and (select coalesce(sum(a.amount),0) + new.amount from public.payment_allocations a where a.payment_id = new.payment_id)
     > (select p.amount from public.payments p where p.id = new.payment_id) then
    raise exception 'allocations exceed payment amount' using errcode = 'P0001';
  end if;
  update public.invoices set paid = np,
    status = case when inv.status = 'void' then 'void'::public.invoice_status
                  when np = total then 'paid'::public.invoice_status
                  when np > 0 then 'partial'::public.invoice_status
                  else 'issued'::public.invoice_status end
  where id = new.invoice_id;
  return new;
end $$;
create trigger allocation_applies before insert on public.payment_allocations
  for each row execute function private.apply_allocation();
create trigger allocations_append_only before update or delete on public.payment_allocations
  for each row execute function private.block_change();

-- ---------------------------------------------------------------------
-- 7. Deposits: money held for the tenant (a liability), never rent income.
--    delta > 0 received, delta < 0 deducted / refunded / forfeited. Balance can never go below zero.
-- ---------------------------------------------------------------------
create table public.deposit_ledger (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  lease_id     uuid not null,
  kind         text not null default 'security' check (kind in ('security','advance','key','other')),
  entry        text not null check (entry in ('received','deduct','refund','forfeit','reversal')),
  delta        numeric(12,2) not null check (delta <> 0),
  entry_date   date not null,
  payment_id   uuid,                               -- cash in/out, or the deposit_offset payment for a deduction
  invoice_id   uuid,                               -- bill paid by a deduction
  reverses_id  uuid,
  note         text,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, payment_id) references public.payments(property_id, id),
  foreign key (property_id, invoice_id) references public.invoices(property_id, id),
  check ((entry = 'received') = (delta > 0) or entry = 'reversal'),
  check ((entry = 'reversal') = (reverses_id is not null)),
  unique (property_id, id)
);
create unique index one_deposit_reversal on public.deposit_ledger (reverses_id) where reverses_id is not null;
create trigger deposit_ledger_append_only before update or delete on public.deposit_ledger
  for each row execute function private.block_change();

create or replace function private.check_deposit_balance()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select coalesce(sum(delta), 0) from public.deposit_ledger where lease_id = new.lease_id and kind = new.kind) < 0 then
    raise exception 'deposit balance cannot go below zero' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger deposit_non_negative after insert on public.deposit_ledger
  for each row execute function private.check_deposit_balance();

create view public.deposit_balances with (security_invoker = true) as
  select l.property_id, l.id as lease_id, d.kind, sum(d.delta)::numeric(12,2) as balance,
         sum(d.delta) filter (where d.entry = 'received')::numeric(12,2) as received,
         (-coalesce(sum(d.delta) filter (where d.entry = 'deduct'), 0))::numeric(12,2) as deducted,
         (-coalesce(sum(d.delta) filter (where d.entry = 'refund'), 0))::numeric(12,2) as refunded
  from public.leases l join public.deposit_ledger d on d.lease_id = l.id
  group by l.property_id, l.id, d.kind;

-- Balance per bill. Daily bills take what the booking has received (payments stay on the booking).
create view public.invoice_balances with (security_invoker = true) as
  select i.id as invoice_id, i.property_id, i.kind, i.lease_id, i.reservation_id, i.invoice_no, i.period_month,
         i.issue_date, i.due_date, i.status, i.total, i.source,
         (case when i.kind = 'daily' then least(i.total, greatest(0, coalesce(b.received, 0) + coalesce(r.channel_fee, 0)))
               else i.paid end)::numeric(12,2) as paid,
         (i.total - case when i.kind = 'daily' then least(i.total, greatest(0, coalesce(b.received, 0) + coalesce(r.channel_fee, 0)))
                         else i.paid end)::numeric(12,2) as balance,
         (i.status in ('issued','partial') and i.due_date < private.today_at(i.property_id)) as overdue
  from public.invoices i
  left join public.reservation_balances b on b.reservation_id = i.reservation_id
  left join public.reservations r on r.id = i.reservation_id;

-- ---------------------------------------------------------------------
-- 8. Move-out record (inspection notes, deposit decision)
-- ---------------------------------------------------------------------
create table public.move_outs (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null,
  lease_id         uuid not null unique,
  move_out_date    date not null,
  inspection_note  text,
  final_invoice_id uuid,
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, final_invoice_id) references public.invoices(property_id, id)
);

-- =====================================================================
-- Functions
-- =====================================================================

create or replace function private.next_doc_no(p_property uuid, p_type text, p_year int)
returns int language plpgsql security definer set search_path = '' as $$
declare v int;
begin
  insert into public.doc_sequences(property_id, doc_type, year, last_value) values (p_property, p_type, p_year, 1)
  on conflict (property_id, doc_type, year) do update set last_value = public.doc_sequences.last_value + 1
  returning last_value into v;
  return v;
end $$;

create or replace function private.lease_tenant_name(p_lease uuid)
returns text language sql stable security definer set search_path = '' as $$
  select g.full_name from public.lease_occupants o join public.guests g on g.id = o.guest_id
  where o.lease_id = p_lease and o.is_primary
$$;

create or replace function private.money_or_null(p text)
returns numeric language plpgsql immutable as $$
declare v numeric;
begin
  if p is null or btrim(p) = '' then return null; end if;
  v := p::numeric;
  if v < 0 or v <> round(v, 2) or v >= 10000000000 then raise exception 'invalid amount' using errcode = 'P0001'; end if;
  return v;
exception when invalid_text_representation then raise exception 'invalid amount' using errcode = 'P0001';
end $$;

-- ---------------------------------------------------------------------
-- Create a lease = move a tenant in.
-- p: {room_id, start_date, end_date?, monthly_rent, deposit_amount, due_day?, water_mode?, water_flat?,
--     common_fee?, electric_unit_price?, water_unit_price?, prorate?, note?,
--     tenant: {full_name, phone?, nationality?}, co_tenants?: [{full_name, nationality?}],
--     move_in_readings?: {electric?, water?},
--     deposit_received?: {amount, method, received_on, kind?}}
-- ---------------------------------------------------------------------
create or replace function public.create_lease(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  room uuid := private.try_uuid(p->>'room_id');
  rm record; lid uuid; gid uuid; yr int; seq int; t jsonb := p->'tenant'; c jsonb; m0 date; mid uuid; v numeric; k text;
  sd date; ed date; rent numeric; dep numeric;
begin
  if not (private.can(p_property, 'guests') and private.can(p_property, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  select * into rm from public.rooms where id = room and property_id = p_property;
  if not found then raise exception 'room not found' using errcode = 'P0002'; end if;
  if rm.rental_mode = 'storage' then raise exception 'this room is not rentable' using errcode = 'P0001'; end if;
  if coalesce(btrim(t->>'full_name'), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  begin sd := (p->>'start_date')::date; ed := nullif(p->>'end_date','')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if sd is null then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if ed is not null and ed <= sd then raise exception 'end date must be after start date' using errcode = 'P0001'; end if;
  rent := private.money_or_null(p->>'monthly_rent');
  if rent is null then raise exception 'rent is required' using errcode = 'P0001'; end if;
  dep := coalesce(private.money_or_null(p->>'deposit_amount'), 0);

  yr := extract(year from sd)::int;
  insert into public.lease_sequences(property_id, year, last_value) values (p_property, yr, 1)
  on conflict (property_id, year) do update set last_value = public.lease_sequences.last_value + 1 returning last_value into seq;

  insert into public.leases(property_id, room_id, lease_no, status, start_date, end_date, monthly_rent, deposit_amount,
      due_day, water_mode, water_flat, water_unit_price, electric_unit_price, common_fee, prorate, note, moved_in_at)
  values (p_property, room, 'L' || yr || '-' || lpad(seq::text, 3, '0'), 'active', sd, ed, rent, dep,
      coalesce(nullif(p->>'due_day','')::int, (select bill_due_day from public.properties where id = p_property)),
      coalesce(nullif(p->>'water_mode',''), 'flat'),
      private.money_or_null(p->>'water_flat'), private.money_or_null(p->>'water_unit_price'),
      private.money_or_null(p->>'electric_unit_price'), private.money_or_null(p->>'common_fee'),
      coalesce((p->>'prorate')::boolean, true), nullif(btrim(p->>'note'), ''),
      case when sd <= private.today_at(p_property) then now() end)
  returning id into lid;

  insert into public.guests(property_id, full_name, nationality, phone)
  values (p_property, btrim(t->>'full_name'), nullif(upper(btrim(t->>'nationality')), ''), nullif(btrim(t->>'phone'), ''))
  returning id into gid;
  insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary) values (p_property, lid, gid, true);
  for c in select * from jsonb_array_elements(coalesce(p->'co_tenants', '[]'::jsonb)) loop
    if coalesce(btrim(c->>'full_name'), '') <> '' then
      insert into public.guests(property_id, full_name, nationality)
      values (p_property, btrim(c->>'full_name'), nullif(upper(btrim(c->>'nationality')), '')) returning id into gid;
      insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary) values (p_property, lid, gid, false);
    end if;
  end loop;

  -- move-in meter readings
  m0 := date_trunc('month', sd)::date;
  foreach k in array array['electric','water'] loop
    v := private.money_or_null(p->'move_in_readings'->>k);
    if v is not null then
      select id into mid from public.meters where room_id = room and kind = k and active;
      if mid is null then
        insert into public.meters(property_id, room_id, kind) values (p_property, room, k) returning id into mid;
      end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading)
      values (p_property, mid, m0, 'move_in', v);
    end if;
  end loop;

  if p ? 'deposit_received' and private.money_or_null(p->'deposit_received'->>'amount') is not null then
    perform public.deposit_receive(lid, p->'deposit_received');
  end if;
  update public.rooms set rental_mode = 'monthly' where id = room and rental_mode = 'daily'
    and not exists (select 1 from public.reservation_rooms rr where rr.room_id = room and rr.active and rr.check_out_date > sd);
  perform private.audit(p_property, 'create_lease', 'leases', lid::text, null,
    jsonb_build_object('room', rm.code, 'start_date', sd, 'end_date', ed, 'monthly_rent', rent, 'deposit_amount', dep));
  return lid;
end $$;

-- Renew: new end date and/or new rent (old values stay in the audit log).
create or replace function public.renew_lease(p_lease uuid, p_end date, p_rent numeric, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(l.property_id, 'guests') and private.can(l.property_id, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if l.status not in ('active','notice') then raise exception 'only an active lease can be renewed' using errcode = 'P0001'; end if;
  if p_end is not null and p_end <= greatest(l.start_date, coalesce(l.end_date, l.start_date)) then
    raise exception 'new end date must be after the current one' using errcode = 'P0001'; end if;
  if p_rent is not null then perform private.check_money(p_rent); end if;
  update public.leases set end_date = p_end, monthly_rent = coalesce(p_rent, monthly_rent), status = 'active', move_out_date = null,
         note = coalesce(nullif(btrim(p_note), ''), note)
   where id = l.id;
  perform private.audit(l.property_id, 'renew_lease', 'leases', l.id::text,
    jsonb_build_object('end_date', l.end_date, 'monthly_rent', l.monthly_rent),
    jsonb_build_object('end_date', p_end, 'monthly_rent', coalesce(p_rent, l.monthly_rent), 'note', p_note));
end $$;

-- Notice of moving out (planned date). Status becomes 'notice'.
create or replace function public.give_notice(p_lease uuid, p_move_out date)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  if l.status not in ('active','notice') then raise exception 'only an active lease can be given notice' using errcode = 'P0001'; end if;
  if p_move_out is null or p_move_out <= l.start_date then raise exception 'invalid date' using errcode = 'P0001'; end if;
  update public.leases set status = 'notice', move_out_date = p_move_out where id = l.id;
  perform private.audit(l.property_id, 'give_notice', 'leases', l.id::text, null, jsonb_build_object('move_out_date', p_move_out));
end $$;

-- Move out: actual date, final meter readings, inspection note. Lease becomes 'ended'.
-- Deposit deductions / refund are separate steps (deposit_deduct / deposit_refund) so each has its own record.
create or replace function public.move_out(p_lease uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; d date; k text; v numeric; mid uuid; moid uuid;
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(l.property_id, 'guests') and private.can(l.property_id, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if l.status not in ('active','notice') then raise exception 'this lease is not active' using errcode = 'P0001'; end if;
  begin d := (p->>'move_out_date')::date; exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if d is null or d <= l.start_date then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if d > private.today_at(l.property_id) + 1 then raise exception 'move-out date cannot be in the future' using errcode = 'P0001'; end if;
  foreach k in array array['electric','water'] loop
    v := private.money_or_null(p->'readings'->>k);
    if v is not null then
      select id into mid from public.meters where room_id = l.room_id and kind = k and active;
      if mid is null then insert into public.meters(property_id, room_id, kind) values (l.property_id, l.room_id, k) returning id into mid; end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading)
      values (l.property_id, mid, date_trunc('month', d)::date, 'move_out', v);
    end if;
  end loop;
  update public.leases set status = 'ended', move_out_date = d, ended_at = now(), end_reason = nullif(btrim(p->>'reason'), '')
   where id = l.id;
  insert into public.move_outs(property_id, lease_id, move_out_date, inspection_note)
  values (l.property_id, l.id, d, nullif(btrim(p->>'inspection_note'), '')) returning id into moid;
  perform private.audit(l.property_id, 'move_out', 'leases', l.id::text, null, jsonb_build_object('move_out_date', d));
  return moid;
end $$;

-- ---------------------------------------------------------------------
-- Meter readings for a month. p: [{room_id, kind, reading, reason?}]
-- Same reading again = nothing happens. Different value = correction (reason required).
-- A reading lower than the previous one is refused unless a reason is given (meter replaced).
-- ---------------------------------------------------------------------
create or replace function public.record_meter_readings(p_property uuid, p_month date, p jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare e jsonb; m0 date := date_trunc('month', p_month)::date; mid uuid; v numeric; cur record; prev numeric; why text; n int := 0; k text;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  for e in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    k := e->>'kind';
    if k not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
    v := private.money_or_null(e->>'reading');
    if v is null then continue; end if;
    why := nullif(btrim(e->>'reason'), '');
    if not exists (select 1 from public.rooms where id = private.try_uuid(e->>'room_id') and property_id = p_property) then
      raise exception 'room not found' using errcode = 'P0002'; end if;
    select id into mid from public.meters where room_id = (e->>'room_id')::uuid and kind = k and active;
    if mid is null then
      insert into public.meters(property_id, room_id, kind) values (p_property, (e->>'room_id')::uuid, k) returning id into mid;
    end if;
    select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
    if found and cur.reading = v then continue; end if;
    prev := private.prev_reading(mid, m0, 'regular');
    if prev is not null and v < prev and why is null then
      raise exception 'reading is lower than last month' using errcode = 'P0001'; end if;
    if found then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason)
      values (p_property, mid, m0, 'regular', v, cur.id, why);
    else
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, reason)
      values (p_property, mid, m0, 'regular', v, why);
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- Draft bills for one month for every lease that overlaps it. Never creates a second bill.
-- Rent is prorated by days for move-in / move-out months (if the lease says so).
-- Bills with a missing reading or a missing rate are marked needs_review.
-- ---------------------------------------------------------------------
create or replace function private.bill_lines_for(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  i record; l record; pr record; m0 date; m1 date; days int; from_d date; to_d date; used int; rent numeric;
  k text; mid uuid; c_id uuid; c_val numeric; c_type text; prev numeric; price numeric; flat numeric; fee numeric; warn text[] := '{}';
begin
  select * into i from public.invoices where id = p_invoice;
  select * into l from public.leases where id = i.lease_id;
  select * into pr from public.properties where id = i.property_id;
  delete from public.invoice_lines where invoice_id = i.id;
  m0 := i.period_month; m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  from_d := greatest(m0, l.start_date);
  to_d := least(m1, coalesce(l.move_out_date, l.end_date, m1));
  used := greatest(0, to_d - from_d);
  if l.prorate and used < days then
    rent := round(l.monthly_rent * used / days, 2);
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
    values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || '/' || days || ' วัน · Rent', 1, rent, rent);
  else
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
    values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า · Rent', 1, l.monthly_rent, l.monthly_rent);
  end if;

  foreach k in array array['electric','water'] loop
    if k = 'water' and l.water_mode <> 'metered' then continue; end if;
    price := case k when 'electric' then coalesce(l.electric_unit_price, pr.electric_unit_price)
                    else coalesce(l.water_unit_price, pr.water_unit_price) end;
    select id into mid from public.meters where room_id = l.room_id and kind = k and active;
    c_id := null; c_val := null;
    c_type := case when l.move_out_date is not null and l.move_out_date < m1 then 'move_out' else 'regular' end;
    if mid is not null then
      select r.id, r.reading into c_id, c_val from public.meter_readings_current r
       where r.meter_id = mid and r.period_month = m0 and r.read_type = c_type;
    end if;
    if c_id is null then
      warn := warn || (case k when 'electric' then 'ไม่มีเลขมิเตอร์ไฟ' else 'ไม่มีเลขมิเตอร์น้ำ' end);
      continue;
    end if;
    prev := private.prev_reading(mid, m0, c_type);
    if prev is null then warn := warn || ('ไม่มีเลขมิเตอร์ก่อนหน้า (' || k || ')'); continue; end if;
    if price is null then warn := warn || ('ยังไม่ได้ตั้งราคาต่อหน่วย (' || k || ')'); continue; end if;
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount,
                                     meter_reading_id, prev_reading, curr_reading)
    values (i.property_id, i.id, case k when 'electric' then 2 else 3 end, k,
            case k when 'electric' then 'ค่าไฟฟ้า · Electricity' else 'ค่าน้ำ · Water' end,
            c_val - prev, price, round((c_val - prev) * price, 2), c_id, prev, c_val);
  end loop;

  if l.water_mode = 'flat' then
    flat := coalesce(l.water_flat, pr.water_flat_fee);
    if flat is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำเหมาจ่าย'::text;
    elsif flat > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water', 'ค่าน้ำ (เหมาจ่าย) · Water (flat)', 1, flat, flat);
    end if;
  end if;
  fee := coalesce(l.common_fee, pr.common_fee);
  if fee is not null and fee > 0 then
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
    values (i.property_id, i.id, 4, 'common', 'ค่าส่วนกลาง · Common fee', 1, fee, fee);
  end if;
  update public.invoices set needs_review = nullif(array_to_string(warn, ', '), '') where id = i.id;
end $$;

create or replace function public.generate_bills(p_property uuid, p_month date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; l record; iid uuid; made int := 0; skipped int := 0; review int := 0;
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date;
  for l in select * from public.leases
           where property_id = p_property and status in ('active','notice','ended')
             and start_date < m1 and coalesce(move_out_date, end_date, m1) > m0
           order by lease_no
  loop
    if exists (select 1 from public.invoices where lease_id = l.id and period_month = m0 and kind = 'monthly' and status <> 'void') then
      skipped := skipped + 1; continue;
    end if;
    insert into public.invoices(property_id, lease_id, kind, period_month)
    values (p_property, l.id, 'monthly', m0) returning id into iid;
    perform private.bill_lines_for(iid);
    made := made + 1;
    if (select needs_review from public.invoices where id = iid) is not null then review := review + 1; end if;
  end loop;
  perform private.audit(p_property, 'generate_bills', 'invoices', to_char(m0, 'YYYY-MM'), null,
    jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review));
  return jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review);
end $$;

-- Rebuild a draft bill's lines (after fixing a meter reading or a rate).
create or replace function public.refresh_bill(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare i record;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.status <> 'draft' or i.kind <> 'monthly' then raise exception 'only a draft monthly bill can be refreshed' using errcode = 'P0001'; end if;
  perform private.bill_lines_for(i.id);
end $$;

-- Extra line on a draft (late fee, damage, discount...).
create or replace function public.add_bill_line(p_invoice uuid, p_kind text, p_description text, p_amount numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare i record;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('late_fee','damage','other','discount','room') then raise exception 'invalid line' using errcode = 'P0001'; end if;
  if coalesce(btrim(p_description), '') = '' then raise exception 'please describe the line' using errcode = 'P0001'; end if;
  perform private.check_money(abs(p_amount));
  insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
  values (i.property_id, i.id, 9, p_kind, btrim(p_description), 1,
          case when p_kind = 'discount' then -abs(p_amount) else abs(p_amount) end,
          case when p_kind = 'discount' then -abs(p_amount) else abs(p_amount) end);
end $$;

create or replace function public.remove_bill_line(p_line uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare ln record;
begin
  select * into ln from public.invoice_lines where id = p_line;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(ln.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  delete from public.invoice_lines where id = p_line;
end $$;

-- Bill for a daily booking (Airbnb / direct): one line for the stay.
create or replace function public.create_booking_invoice(p_reservation uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; iid uuid; rooms text;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status in ('cancelled','no_show') then raise exception 'booking is cancelled' using errcode = 'P0001'; end if;
  select id into iid from public.invoices where reservation_id = r.id and kind = 'daily' and status <> 'void';
  if found then return iid; end if;
  if r.gross_amount is null then raise exception 'booking has no price yet' using errcode = 'P0001'; end if;
  select string_agg(rm.code, ', ' order by rm.code) into rooms from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id
   where rr.reservation_id = r.id;
  insert into public.invoices(property_id, reservation_id, kind) values (r.property_id, r.id, 'daily') returning id into iid;
  insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
  values (r.property_id, iid, 1, 'room',
          'ห้อง ' || rooms || ' · ' || to_char(r.check_in_date, 'DD/MM/YYYY') || ' – ' || to_char(r.check_out_date, 'DD/MM/YYYY'),
          r.check_out_date - r.check_in_date, round(r.gross_amount / (r.check_out_date - r.check_in_date), 2), r.gross_amount);
  return iid;
end $$;

-- Issue = give the number, freeze the content. p_issue_date earlier than today needs a reason (backdated, logged).
create or replace function public.issue_invoice(p_invoice uuid, p_issue_date date default null, p_reason text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare i record; prop record; today date; d date; due date; num text; who text; room text; l record; r record; stay jsonb;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.status <> 'draft' then raise exception 'invoice already issued' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = i.id) or i.total <= 0 then
    raise exception 'bill has no amount' using errcode = 'P0001'; end if;
  select * into prop from public.properties where id = i.property_id;
  today := private.today_at(i.property_id);
  d := coalesce(p_issue_date, today);
  if d > today then raise exception 'issue date cannot be in the future' using errcode = 'P0001'; end if;
  if d < today and coalesce(btrim(p_reason), '') = '' then raise exception 'backdated document needs a reason' using errcode = 'P0001'; end if;
  if d < today - 400 then raise exception 'issue date is too far back' using errcode = 'P0001'; end if;

  if i.kind = 'monthly' then
    select * into l from public.leases where id = i.lease_id;
    due := (i.period_month + interval '1 month')::date + (l.due_day - 1);
    who := private.lease_tenant_name(l.id);
    select code into room from public.rooms where id = l.room_id;
  elsif i.reservation_id is not null then
    select * into r from public.reservations where id = i.reservation_id;
    stay := jsonb_build_object('check_in', r.check_in_date, 'check_out', r.check_out_date);
    due := greatest(d, r.check_in_date);
    select g.full_name into who from public.reservation_guests rg join public.guests g on g.id = rg.guest_id
     where rg.reservation_id = r.id and rg.is_primary;
    select string_agg(rm.code, ', ' order by rm.code) into room from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id
     where rr.reservation_id = r.id;
  else
    due := d;
  end if;
  if i.lease_id is not null and i.kind <> 'monthly' then
    who := private.lease_tenant_name(i.lease_id);
    select rm.code into room from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = i.lease_id;
  end if;
  num := prop.invoice_prefix || extract(year from d)::int || '-' || lpad(private.next_doc_no(i.property_id, 'invoice', extract(year from d)::int)::text, 4, '0');

  update public.invoices set status = 'issued', invoice_no = num, issue_date = d, due_date = due,
         backdate_reason = case when d < today then btrim(p_reason) end, issued_at = now(), issued_by = auth.uid(),
         snapshot = jsonb_build_object(
           'number', num, 'issue_date', d, 'due_date', due, 'kind', i.kind, 'period_month', i.period_month,
           'property', jsonb_build_object('name', prop.name, 'legal_name', coalesce(prop.legal_name, prop.name), 'address', prop.address,
                                          'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name),
           'customer', who, 'room', room, 'pay_to', prop.pay_to, 'note', prop.bill_note,
           'stay', stay,
           'lines', (select jsonb_agg(jsonb_build_object('kind', kind, 'description', description, 'quantity', quantity,
                       'unit_price', unit_price, 'amount', amount, 'prev', prev_reading, 'curr', curr_reading) order by sort, description)
                     from public.invoice_lines where invoice_id = i.id),
           'total', i.total, 'currency', prop.currency, 'backdated', d < today)
   where id = i.id;
  perform private.audit(i.property_id, 'issue', 'invoices', i.id::text, null,
    jsonb_build_object('number', num, 'issue_date', d, 'total', i.total, 'backdate_reason', case when d < today then p_reason end));
  return num;
end $$;

-- Void an issued (or draft) bill. Kept for history; a bill with money on it must have its payments voided first.
create or replace function public.void_invoice(p_invoice uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare i record;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.status = 'void' then raise exception 'already voided' using errcode = 'P0001'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  if i.paid > 0 then raise exception 'void the payments on this bill first' using errcode = 'P0001'; end if;
  update public.invoices set status = 'void', void_reason = btrim(p_reason), voided_at = now(), voided_by = auth.uid() where id = i.id;
  update public.bill_links set revoked_at = now() where invoice_id = i.id and revoked_at is null;
  perform private.audit(i.property_id, 'void', 'invoices', i.id::text, jsonb_build_object('number', i.invoice_no, 'total', i.total),
    jsonb_build_object('reason', btrim(p_reason)));
end $$;

-- Copy a voided bill into a new draft (to correct and re-issue).
create or replace function public.reissue_invoice(p_invoice uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare i record; nid uuid;
begin
  select * into i from public.invoices where id = p_invoice;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.status <> 'void' then raise exception 'only a voided bill can be re-issued' using errcode = 'P0001'; end if;
  insert into public.invoices(property_id, lease_id, reservation_id, kind, period_month, source)
  values (i.property_id, i.lease_id, i.reservation_id, i.kind, i.period_month, 'hostflow') returning id into nid;
  insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount, meter_reading_id, prev_reading, curr_reading)
  select property_id, nid, sort, kind, description, quantity, unit_price, amount, meter_reading_id, prev_reading, curr_reading
    from public.invoice_lines where invoice_id = i.id;
  update public.invoices set replaces_id = nid where id = i.id;
  return nid;
end $$;

-- ---------------------------------------------------------------------
-- Payments on monthly bills.
-- p: {amount, method, received_on, reference?, note?, idempotency_key, invoice_ids?: [..]}
-- Money goes to the listed bills (or the oldest unpaid bills) in order. More than owed = refused.
-- ---------------------------------------------------------------------
create or replace function private.lease_payment(p_lease uuid, p jsonb, p_offset boolean, p_slip uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; pid uuid; amt numeric; m public.payment_method; d date; idem uuid; left_amt numeric; inv record; take numeric;
        ids uuid[];
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  idem := private.try_uuid(p->>'idempotency_key');
  if idem is null then raise exception 'missing idempotency key' using errcode = 'P0001'; end if;
  select id into pid from public.payments where property_id = l.property_id and idempotency_key = idem;
  if found then return pid; end if;
  begin
    amt := (p->>'amount')::numeric; d := (p->>'received_on')::date;
    m := coalesce(nullif(p->>'method',''), 'transfer')::public.payment_method;
  exception when others then raise exception 'invalid payment' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null then raise exception 'date_required' using errcode = 'P0001'; end if;
  if d > private.today_at(l.property_id) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  select array_agg(x::uuid) into ids from jsonb_array_elements_text(coalesce(p->'invoice_ids', '[]'::jsonb)) x;

  if amt > (select coalesce(sum(total - paid), 0) from public.invoices
            where lease_id = l.id and status in ('issued','partial') and (ids is null or id = any(ids))) then
    raise exception 'payment exceeds balance' using errcode = 'P0001'; end if;

  insert into public.payments(property_id, lease_id, kind, method, amount, received_on, reference, note, idempotency_key, deposit_offset, slip_id)
  values (l.property_id, l.id, 'payment', m, amt, d, nullif(btrim(p->>'reference'), ''), nullif(btrim(p->>'note'), ''), idem, p_offset, p_slip)
  returning id into pid;
  left_amt := amt;
  for inv in select * from public.invoices where lease_id = l.id and status in ('issued','partial') and (ids is null or id = any(ids))
             order by coalesce(array_position(ids, id), 0), due_date, issue_date, invoice_no loop
    exit when left_amt <= 0;
    take := least(left_amt, inv.total - inv.paid);
    if take > 0 then
      insert into public.payment_allocations(property_id, payment_id, invoice_id, amount) values (l.property_id, pid, inv.id, take);
      left_amt := left_amt - take;
    end if;
  end loop;
  perform private.audit(l.property_id, 'record', 'payments', pid::text, null,
    jsonb_build_object('lease_id', l.id, 'amount', amt, 'method', m, 'received_on', d, 'deposit_offset', p_offset));
  return pid;
end $$;

create or replace function public.record_lease_payment(p_lease uuid, p jsonb)
returns uuid language sql security definer set search_path = '' as $$
  select private.lease_payment(p_lease, p, false, null)
$$;

-- Void any payment (daily or monthly). Monthly: bills get their balance back. Kept in history.
create or replace function public.void_payment(p_payment uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare p record; left_after numeric; a record;
begin
  select * into p from public.payments where id = p_payment for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  if exists (select 1 from public.deposit_ledger where payment_id = p.id) then
    raise exception 'this payment belongs to a deposit entry; reverse the deposit entry instead' using errcode = 'P0001'; end if;
  if p.reservation_id is not null and p.kind <> 'refund' then
    select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) - p.amount into left_after
      from public.payments where reservation_id = p.reservation_id and voided_at is null;
    if left_after < 0 then raise exception 'void the refund first' using errcode = 'P0001'; end if;
  end if;
  for a in select * from public.payment_allocations x where x.payment_id = p.id and x.amount > 0
           and not exists (select 1 from public.payment_allocations y where y.reverses_id = x.id) loop
    insert into public.payment_allocations(property_id, payment_id, invoice_id, amount, reverses_id)
    values (a.property_id, a.payment_id, a.invoice_id, -a.amount, a.id);
  end loop;
  update public.payments set voided_at = now(), void_reason = trim(p_reason) where id = p.id;
  update public.receipts set voided_at = now(), void_reason = 'payment voided: ' || trim(p_reason)
   where payment_id = p.id and voided_at is null;
  perform private.audit(p.property_id, 'void', 'payments', p.id::text, to_jsonb(p), jsonb_build_object('reason', trim(p_reason)));
end $$;

-- ---------------------------------------------------------------------
-- Deposits. p: {amount, kind?, method?, received_on / entry_date, note?, invoice_id?}
-- ---------------------------------------------------------------------
create or replace function public.deposit_receive(p_lease uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; amt numeric; d date; pid uuid; did uuid; k text := coalesce(nullif(p->>'kind',''), 'security');
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin amt := (p->>'amount')::numeric; d := coalesce(nullif(p->>'received_on',''), p->>'entry_date')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null or d > private.today_at(l.property_id) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  insert into public.payments(property_id, lease_id, kind, method, amount, received_on, note, idempotency_key)
  values (l.property_id, l.id, 'deposit', coalesce(nullif(p->>'method',''), 'transfer')::public.payment_method, amt, d,
          nullif(btrim(p->>'note'), ''), coalesce(private.try_uuid(p->>'idempotency_key'), gen_random_uuid()))
  returning id into pid;
  insert into public.deposit_ledger(property_id, lease_id, kind, entry, delta, entry_date, payment_id, note)
  values (l.property_id, l.id, k, 'received', amt, d, pid, nullif(btrim(p->>'note'), '')) returning id into did;
  perform private.audit(l.property_id, 'deposit_receive', 'deposit_ledger', did::text, null, jsonb_build_object('amount', amt, 'kind', k));
  return did;
end $$;

-- Take money from the deposit to pay a bill (unpaid rent, damage...). No cash moves.
create or replace function public.deposit_deduct(p_lease uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; amt numeric; d date; inv uuid := private.try_uuid(p->>'invoice_id'); pid uuid; did uuid; k text := coalesce(nullif(p->>'kind',''), 'security');
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin amt := (p->>'amount')::numeric; d := coalesce(nullif(p->>'entry_date',''), private.today_at(l.property_id)::text)::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if inv is null then raise exception 'choose the bill to pay' using errcode = 'P0001'; end if;
  if (select coalesce(sum(delta), 0) from public.deposit_ledger where lease_id = l.id and kind = k) < amt then
    raise exception 'deposit balance cannot go below zero' using errcode = 'P0001'; end if;
  pid := private.lease_payment(l.id, jsonb_build_object('amount', amt, 'method', 'other', 'received_on', d,
           'note', coalesce(nullif(btrim(p->>'note'), ''), 'หักจากเงินประกัน'), 'idempotency_key', gen_random_uuid(),
           'invoice_ids', jsonb_build_array(inv)), true, null);
  insert into public.deposit_ledger(property_id, lease_id, kind, entry, delta, entry_date, payment_id, invoice_id, note)
  values (l.property_id, l.id, k, 'deduct', -amt, d, pid, inv, nullif(btrim(p->>'note'), '')) returning id into did;
  perform private.audit(l.property_id, 'deposit_deduct', 'deposit_ledger', did::text, null, jsonb_build_object('amount', amt, 'invoice_id', inv));
  return did;
end $$;

-- Give money back to the tenant.
create or replace function public.deposit_refund(p_lease uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; amt numeric; d date; pid uuid; did uuid; k text := coalesce(nullif(p->>'kind',''), 'security');
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'entry_date')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null or d > private.today_at(l.property_id) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  if (select coalesce(sum(delta), 0) from public.deposit_ledger where lease_id = l.id and kind = k) < amt then
    raise exception 'deposit balance cannot go below zero' using errcode = 'P0001'; end if;
  insert into public.payments(property_id, lease_id, kind, method, amount, received_on, note, idempotency_key)
  values (l.property_id, l.id, 'refund', coalesce(nullif(p->>'method',''), 'transfer')::public.payment_method, amt, d,
          coalesce(nullif(btrim(p->>'note'), ''), 'คืนเงินประกัน'), gen_random_uuid())
  returning id into pid;
  insert into public.deposit_ledger(property_id, lease_id, kind, entry, delta, entry_date, payment_id, note)
  values (l.property_id, l.id, k, 'refund', -amt, d, pid, nullif(btrim(p->>'note'), '')) returning id into did;
  perform private.audit(l.property_id, 'deposit_refund', 'deposit_ledger', did::text, null, jsonb_build_object('amount', amt));
  return did;
end $$;

-- Keep the deposit as income (e.g. tenant left before the contract end). Becomes 'other income'.
create or replace function public.deposit_forfeit(p_lease uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; amt numeric; d date; did uuid; k text := coalesce(nullif(p->>'kind',''), 'security'); why text := nullif(btrim(p->>'note'), '');
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := coalesce(nullif(p->>'entry_date',''), private.today_at(l.property_id)::text)::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if (select coalesce(sum(delta), 0) from public.deposit_ledger where lease_id = l.id and kind = k) < amt then
    raise exception 'deposit balance cannot go below zero' using errcode = 'P0001'; end if;
  insert into public.deposit_ledger(property_id, lease_id, kind, entry, delta, entry_date, note)
  values (l.property_id, l.id, k, 'forfeit', -amt, d, why) returning id into did;
  insert into public.transactions(property_id, type, category, amount, occurred_on, note, idempotency_key)
  values (l.property_id, 'income', 'deposit_forfeit', amt, d, why, gen_random_uuid());
  perform private.audit(l.property_id, 'deposit_forfeit', 'deposit_ledger', did::text, null, jsonb_build_object('amount', amt, 'reason', why));
  return did;
end $$;

-- Undo a deposit entry made by mistake: a reversing entry is added (nothing is deleted).
create or replace function public.deposit_reverse(p_entry uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare e record; did uuid;
begin
  select * into e from public.deposit_ledger where id = p_entry for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(e.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if e.entry = 'reversal' or exists (select 1 from public.deposit_ledger where reverses_id = e.id) then
    raise exception 'already reversed' using errcode = 'P0001'; end if;
  if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  if e.entry = 'forfeit' then raise exception 'a forfeited deposit cannot be reversed here' using errcode = 'P0001'; end if;
  insert into public.deposit_ledger(property_id, lease_id, kind, entry, delta, entry_date, reverses_id, note)
  values (e.property_id, e.lease_id, e.kind, 'reversal', -e.delta, private.today_at(e.property_id), e.id, btrim(p_reason))
  returning id into did;
  if e.payment_id is not null then
    -- the linked payment is voided through the normal path (deduction: the bill gets its balance back)
    update public.payments set voided_at = now(), void_reason = 'deposit entry reversed: ' || btrim(p_reason) where id = e.payment_id and voided_at is null;
    insert into public.payment_allocations(property_id, payment_id, invoice_id, amount, reverses_id)
    select a.property_id, a.payment_id, a.invoice_id, -a.amount, a.id from public.payment_allocations a
     where a.payment_id = e.payment_id and a.amount > 0 and not exists (select 1 from public.payment_allocations y where y.reverses_id = a.id);
    update public.receipts set voided_at = now(), void_reason = 'deposit entry reversed' where payment_id = e.payment_id and voided_at is null;
  end if;
  perform private.audit(e.property_id, 'deposit_reverse', 'deposit_ledger', did::text, null, jsonb_build_object('reverses', e.id, 'reason', p_reason));
  return did;
end $$;

-- ---------------------------------------------------------------------
-- Receipts: lease payments too, and a chosen (backdated) date with a reason.
-- ---------------------------------------------------------------------
alter table public.receipts add column if not exists backdate_reason text;

create or replace function public.issue_receipt_on(p_payment uuid, p_lang text, p_issued_on date, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare p record; prop record; r record; g text; rooms text; yr int; seq int; rid uuid; num text; today date; d date; bills jsonb; stay jsonb;
begin
  select * into p from public.payments where id = p_payment;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(p.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p.voided_at is not null or p.kind not in ('deposit','payment') or p.deposit_offset then
    raise exception 'receipts are issued for deposits and payments only' using errcode = 'P0001'; end if;
  if p_lang not in ('th','en') then raise exception 'invalid language' using errcode = 'P0001'; end if;
  perform 1 from public.payments where id = p.id for update;
  select id into rid from public.receipts where payment_id = p.id and voided_at is null;
  if found then return rid; end if;

  select * into prop from public.properties where id = p.property_id;
  today := private.today_at(p.property_id);
  d := coalesce(p_issued_on, today);
  if d > today then raise exception 'issue date cannot be in the future' using errcode = 'P0001'; end if;
  if d < p.received_on then raise exception 'receipt date cannot be before the money was received' using errcode = 'P0001'; end if;
  if d < today and coalesce(btrim(p_reason), '') = '' then raise exception 'backdated document needs a reason' using errcode = 'P0001'; end if;

  if p.reservation_id is not null then
    select * into r from public.reservations where id = p.reservation_id;
    stay := jsonb_build_object('rooms', null, 'check_in', r.check_in_date, 'check_out', r.check_out_date, 'nights', r.check_out_date - r.check_in_date);
    select gu.full_name into g from public.reservation_guests rg join public.guests gu on gu.id = rg.guest_id
     where rg.reservation_id = p.reservation_id and rg.is_primary;
    select string_agg(rm.code, ', ' order by rm.code) into rooms
      from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = p.reservation_id;
  elsif p.lease_id is not null then
    g := private.lease_tenant_name(p.lease_id);
    select rm.code into rooms from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = p.lease_id;
    select jsonb_agg(jsonb_build_object('number', i.invoice_no, 'period_month', i.period_month, 'amount', a.amount) order by i.due_date)
      into bills from public.payment_allocations a join public.invoices i on i.id = a.invoice_id where a.payment_id = p.id and a.amount > 0;
  end if;

  yr := extract(year from d)::int;
  insert into public.receipt_sequences(property_id, year, last_value) values (p.property_id, yr, 1)
  on conflict (property_id, year) do update set last_value = public.receipt_sequences.last_value + 1
  returning last_value into seq;
  num := prop.receipt_prefix || yr || '-' || lpad(seq::text, 4, '0');

  insert into public.receipts(property_id, payment_id, number, language, snapshot, backdate_reason)
  values (p.property_id, p.id, num, p_lang, jsonb_build_object(
    'number', num, 'issued_on', d, 'backdated', d < today,
    'property', jsonb_build_object('name', prop.name, 'legal_name', coalesce(prop.legal_name, prop.name), 'address', prop.address,
                                   'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name),
    'guest_name', g,
    'stay', case when stay is null then null else stay || jsonb_build_object('rooms', rooms) end,
    'lease', case when p.lease_id is null then null else jsonb_build_object('room', rooms, 'bills', coalesce(bills, '[]'::jsonb)) end,
    'kind', p.kind, 'method', p.method, 'amount', p.amount, 'currency', prop.currency,
    'received_on', p.received_on, 'reference', p.reference),
    case when d < today then btrim(p_reason) end)
  returning id into rid;
  perform private.audit(p.property_id, 'issue', 'receipts', rid::text, null,
    jsonb_build_object('number', num, 'payment_id', p.id, 'issued_on', d, 'backdate_reason', case when d < today then p_reason end));
  return rid;
end $$;

create or replace function public.issue_receipt(p_payment uuid, p_lang text)
returns uuid language sql security definer set search_path = '' as $$
  select public.issue_receipt_on(p_payment, p_lang, null, null)
$$;

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['room_types','leases','lease_occupants','lease_sequences','room_occupancies','meters','meter_readings',
    'doc_sequences','invoices','invoice_lines','payment_allocations','deposit_ledger','move_outs']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

create policy rt_read  on public.room_types for select to authenticated using (private.is_member(property_id));
create policy rt_write on public.room_types for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
-- occupancy shows only dates per room (no names): every member, so housekeeping sees which rooms are taken
create policy occ_read on public.room_occupancies for select to authenticated using (private.is_member(property_id));
create policy meters_read on public.meters for select to authenticated using (private.is_member(property_id));
create policy meters_write on public.meters for all to authenticated using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
-- housekeeping may read meters on the walk-round (record_meter_readings); never sees money
create policy mr_read on public.meter_readings for select to authenticated using (private.is_member(property_id));

create policy lease_read on public.leases for select to authenticated using (private.can(property_id,'guests') or private.can(property_id,'finance_view'));
create policy lo_read on public.lease_occupants for select to authenticated using (private.can(property_id,'guests'));
create policy mo_read on public.move_outs for select to authenticated using (private.can(property_id,'guests'));
create policy inv_read on public.invoices for select to authenticated using (private.can(property_id,'finance_view'));
create policy invl_read on public.invoice_lines for select to authenticated using (private.can(property_id,'finance_view'));
create policy alloc_read on public.payment_allocations for select to authenticated using (private.can(property_id,'finance_view'));
create policy dep_read on public.deposit_ledger for select to authenticated using (private.can(property_id,'finance_view'));

-- Everything below is written only through the functions above.
revoke insert, update, delete on public.leases, public.lease_occupants, public.lease_sequences, public.room_occupancies,
  public.meter_readings, public.doc_sequences, public.invoices, public.invoice_lines, public.payment_allocations,
  public.deposit_ledger, public.move_outs from authenticated, anon;
revoke all on public.lease_sequences, public.doc_sequences from authenticated;

do $$
declare t text;
begin
  foreach t in array array['room_types','leases','lease_occupants','meters','invoices','payment_allocations','deposit_ledger','move_outs']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit_row()', 'audit_' || t, t);
  end loop;
end $$;

revoke all on function private.sync_occ_reservation(), private.sync_occ_lease(), private.read_order(date, text),
  private.prev_reading(uuid, date, text), private.invoice_lines_guard(), private.invoice_total(), private.freeze_invoice(),
  private.apply_allocation(), private.check_deposit_balance(), private.next_doc_no(uuid, text, int),
  private.lease_tenant_name(uuid), private.money_or_null(text), private.bill_lines_for(uuid),
  private.lease_payment(uuid, jsonb, boolean, uuid) from public, anon;
grant execute on function private.today_at(uuid) to authenticated;

do $$
declare f text;
begin
  foreach f in array array['public.create_lease(uuid, jsonb)','public.renew_lease(uuid, date, numeric, text)',
    'public.give_notice(uuid, date)','public.move_out(uuid, jsonb)','public.record_meter_readings(uuid, date, jsonb)',
    'public.generate_bills(uuid, date)','public.refresh_bill(uuid)','public.add_bill_line(uuid, text, text, numeric)',
    'public.remove_bill_line(uuid)','public.create_booking_invoice(uuid)','public.issue_invoice(uuid, date, text)',
    'public.void_invoice(uuid, text)','public.reissue_invoice(uuid)','public.record_lease_payment(uuid, jsonb)',
    'public.void_payment(uuid, text)','public.deposit_receive(uuid, jsonb)','public.deposit_deduct(uuid, jsonb)',
    'public.deposit_refund(uuid, jsonb)','public.deposit_forfeit(uuid, jsonb)','public.deposit_reverse(uuid, text)',
    'public.issue_receipt_on(uuid, text, date, text)','public.issue_receipt(uuid, text)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ===== 20261221000010_links_checkin.sql =====
-- =====================================================================
-- HostFlow · Phase 2A · part 2: links for people without an account
--   * Online check-in: the guest/tenant types their own details (Thai or foreign, several people)
--   * Tenant bill link: see own bills, attach a transfer slip (owner approves)
--   * TM.30 per person for daily AND monthly stays, prepared from check-in data
--
-- Link safety: only the SHA-256 of a link token is stored. A link opens exactly one stay,
-- expires, can be revoked, and wrong / expired / revoked tokens all answer the same way.
-- Files (slips, ID photos) are stored encrypted inside the database, read only through
-- a permission-checked function. ID photos have a delete date (PDPA).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Encrypted private files (slips, optional ID photos)
-- ---------------------------------------------------------------------
create table public.secure_files (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  kind         text not null check (kind in ('slip','id_photo')),
  mime         text not null check (mime in ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes   int not null check (size_bytes between 1 and 3145728),   -- 3 MB
  sha256       bytea not null,
  data_enc     bytea not null,
  purge_after  date,
  created_at   timestamptz not null default now(),
  unique (property_id, id)
);
create index on public.secure_files (property_id, sha256);

create or replace function private.store_file(p_property uuid, p_kind text, p_mime text, p_b64 text, p_purge date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare raw bytea; fid uuid;
begin
  if p_b64 is null or p_b64 = '' then return null; end if;
  begin raw := decode(p_b64, 'base64'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if length(raw) > 3145728 then raise exception 'file is too large' using errcode = 'P0001'; end if;
  if p_mime not in ('image/jpeg','image/png','image/webp','application/pdf') then raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc, purge_after)
  values (p_property, p_kind, p_mime, length(raw), extensions.digest(raw, 'sha256'),
          extensions.pgp_sym_encrypt_bytea(raw, private.data_key()), p_purge)
  returning id into fid;
  return fid;
end $$;

-- Read a file (base64). Slip: finance_view. ID photo: tm30. Every read is logged.
create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(f.property_id, case f.kind when 'slip' then 'finance_view' else 'tm30' end) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- PDPA: delete files past their delete date (run daily by the backup job, or by hand).
create or replace function public.purge_expired_files(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.checkin_submission_guests set doc_file_id = null
   where doc_file_id in (select id from public.secure_files where property_id = p_property and purge_after < private.today_at(p_property));
  delete from public.secure_files where property_id = p_property and purge_after < private.today_at(p_property);
  get diagnostics n = row_count;
  perform private.audit(p_property, 'purge_files', 'secure_files', null, null, jsonb_build_object('deleted', n));
  return n;
end $$;

-- ---------------------------------------------------------------------
-- 2. Person details needed for TM.30 / guest register (typed by the guest)
-- ---------------------------------------------------------------------
alter table public.guests
  add column first_name  text,
  add column middle_name text,
  add column last_name   text,
  add column gender      text check (gender is null or gender in ('M','F','X')),
  add column birth_date  date;

alter table public.properties
  add column house_rules_th text,
  add column house_rules_en text;

create or replace function private.notify(p_property uuid, p_perm text, p_type text, p_payload jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.notifications(property_id, user_id, type, payload)
  select p_property, m.user_id, p_type, p_payload from public.memberships m
  where m.property_id = p_property
    and (m.role = 'owner' or (m.role = 'admin' and coalesce((m.permissions->>p_perm)::boolean, false)))
$$;

create or replace function private.token_hash(p text)
returns bytea language sql immutable set search_path = '' as $$
  select extensions.digest(coalesce(p, ''), 'sha256')
$$;

create or replace function private.new_token()
returns text language sql volatile set search_path = '' as $$
  select translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/=', '-_')
$$;

-- Thai national ID checksum (13 digits)
create or replace function private.thai_id_ok(p text)
returns boolean language plpgsql immutable as $$
declare s int := 0; i int;
begin
  if p !~ '^[0-9]{13}$' then return false; end if;
  for i in 1..12 loop s := s + substr(p, i, 1)::int * (14 - i); end loop;
  return (11 - s % 11) % 10 = substr(p, 13, 1)::int;
end $$;

-- ---------------------------------------------------------------------
-- 3. Online check-in links and submissions
-- ---------------------------------------------------------------------
create type public.checkin_status as enum ('submitted','approved','rejected');

create table public.checkin_links (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  reservation_id  uuid,
  lease_id        uuid,
  token_hash      bytea not null unique,
  expected_guests int not null default 1 check (expected_guests between 1 and 10),
  expires_at      timestamptz not null,
  revoked_at      timestamptz,
  max_submissions int not null default 3 check (max_submissions between 1 and 10),
  submissions     int not null default 0,
  opened_at       timestamptz,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  check (num_nonnulls(reservation_id, lease_id) = 1),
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
  foreign key (property_id, link_id) references public.checkin_links(property_id, id) on delete cascade,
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
  nationality      char(3) not null check (nationality ~ '^[A-Z]{3}$'),
  gender           text not null check (gender in ('M','F','X')),
  birth_date       date not null,
  phone            text,
  id_kind          text not null check (id_kind in ('thai_id','passport')),
  id_no_enc        bytea not null,
  id_last4         text not null,
  -- foreigners only (TM.30)
  entry_date       date,
  visa_type        text,
  point_of_entry   text,
  arrival_card_no  text,
  stay_permitted_until date,
  doc_file_id      uuid,
  guest_id         uuid,                         -- set when the owner approves
  foreign key (property_id, submission_id) references public.checkin_submissions(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  foreign key (property_id, doc_file_id) references public.secure_files(property_id, id)
);

-- Owner / admin(tm30) creates a link. Returns the raw token ONCE (only its hash is stored).
create or replace function public.create_checkin_link(p_kind text, p_stay uuid, p_guests int, p_days int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare prop uuid; tok text := private.new_token(); lid uuid; exp timestamptz; co date;
begin
  if p_kind = 'daily' then
    select property_id, check_out_date into prop, co from public.reservations where id = p_stay and status in ('confirmed','checked_in');
  elsif p_kind = 'monthly' then
    select property_id, coalesce(move_out_date, end_date) into prop, co from public.leases where id = p_stay and status in ('active','notice','draft');
  end if;
  if prop is null then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(prop, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  exp := now() + make_interval(days => least(greatest(coalesce(p_days, 7), 1), 60));
  if co is not null then exp := least(exp, (co + 1)::timestamp at time zone 'Asia/Bangkok'); end if;
  if exp <= now() then raise exception 'this stay has already ended' using errcode = 'P0001'; end if;
  insert into public.checkin_links(property_id, reservation_id, lease_id, token_hash, expected_guests, expires_at)
  values (prop, case when p_kind = 'daily' then p_stay end, case when p_kind = 'monthly' then p_stay end,
          private.token_hash(tok), least(greatest(coalesce(p_guests, 1), 1), 10), exp)
  returning id into lid;
  perform private.audit(prop, 'create_checkin_link', 'checkin_links', lid::text, null, jsonb_build_object('expires_at', exp));
  return jsonb_build_object('id', lid, 'token', tok, 'expires_at', exp);
end $$;

create or replace function public.revoke_checkin_link(p_link uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.checkin_links where id = p_link;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.checkin_links set revoked_at = coalesce(revoked_at, now()) where id = l.id;
  perform private.audit(l.property_id, 'revoke_checkin_link', 'checkin_links', l.id::text, null, null);
end $$;

-- Guest side (anon). Shows ONLY: property name, room code, dates, house rules. No names, no other stays.
create or replace function public.checkin_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; v jsonb; ci date; co date; room text;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions;
  if not found then return jsonb_build_object('ok', false); end if;
  update public.checkin_links set opened_at = coalesce(opened_at, now()) where id = l.id;
  if l.reservation_id is not null then
    select r.check_in_date, r.check_out_date, (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = r.id)
      into ci, co, room from public.reservations r where r.id = l.reservation_id;
  else
    select ls.start_date, coalesce(ls.move_out_date, ls.end_date), rm.code into ci, co, room
      from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id;
  end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'expected_guests', l.expected_guests,
           'kind', case when l.lease_id is null then 'daily' else 'monthly' end,
           'room', room, 'check_in', ci, 'check_out', co,
           'check_in_time', to_char(p.check_in_time, 'HH24:MI'), 'check_out_time', to_char(p.check_out_time, 'HH24:MI'),
           'house_rules_th', p.house_rules_th, 'house_rules_en', p.house_rules_en,
           'already_sent', l.submissions)
    into v from public.properties p where p.id = l.property_id;
  return v;
end $$;

-- p: {lang, arrival_date, arrival_time, house_rules_ok, privacy_ok,
--     guests: [{first_name, middle_name?, last_name, nationality (ISO-3), gender M/F/X, birth_date, phone?,
--               id_no, entry_date?, visa_type?, point_of_entry?, arrival_card_no?, stay_permitted_until?,
--               photo_b64?, photo_mime?}]}
create or replace function public.checkin_submit(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; sid uuid; g jsonb; n int := 0; nat text; idno text; kind text; bd date; today date; fid uuid;
        fn text; ln text; ed date; until date;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  today := private.today_at(l.property_id);
  if jsonb_typeof(p->'guests') <> 'array' or jsonb_array_length(p->'guests') not between 1 and l.expected_guests + 2 then
    raise exception 'guests required' using errcode = 'P0001'; end if;
  if not coalesce((p->>'house_rules_ok')::boolean, false) or not coalesce((p->>'privacy_ok')::boolean, false) then
    raise exception 'please accept the house rules and privacy notice' using errcode = 'P0001'; end if;
  insert into public.checkin_submissions(property_id, link_id, arrival_date, arrival_time, house_rules_ok, privacy_ok, lang)
  values (l.property_id, l.id, nullif(p->>'arrival_date','')::date, nullif(p->>'arrival_time','')::time, true, true,
          case when p->>'lang' = 'en' then 'en' else 'th' end)
  returning id into sid;
  for g in select * from jsonb_array_elements(p->'guests') loop
    n := n + 1;
    fn := btrim(coalesce(g->>'first_name', '')); ln := btrim(coalesce(g->>'last_name', ''));
    nat := upper(btrim(coalesce(g->>'nationality', '')));
    idno := upper(regexp_replace(coalesce(g->>'id_no', ''), '[\s-]', '', 'g'));
    if fn = '' or ln = '' or length(fn) > 80 or length(ln) > 80 then raise exception 'name is required' using errcode = 'P0001'; end if;
    if nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
    if coalesce(g->>'gender', '') not in ('M','F','X') then raise exception 'gender is required' using errcode = 'P0001'; end if;
    begin bd := (g->>'birth_date')::date; ed := nullif(g->>'entry_date','')::date; until := nullif(g->>'stay_permitted_until','')::date;
    exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
    if bd is null or bd > today or bd < date '1900-01-01' then raise exception 'invalid date' using errcode = 'P0001'; end if;
    if nat = 'THA' then
      kind := 'thai_id';
      if not private.thai_id_ok(idno) then raise exception 'Thai ID number is not valid' using errcode = 'P0001'; end if;
    else
      kind := 'passport';
      if idno !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
      if ed is null then raise exception 'entry date is required' using errcode = 'P0001'; end if;
      if ed > today then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
      if until is not null and until < ed then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;
    end if;
    fid := private.store_file(l.property_id, 'id_photo', g->>'photo_mime', g->>'photo_b64', today + 90);
    insert into public.checkin_submission_guests(property_id, submission_id, is_primary, first_name, middle_name, last_name,
      nationality, gender, birth_date, phone, id_kind, id_no_enc, id_last4, entry_date, visa_type, point_of_entry,
      arrival_card_no, stay_permitted_until, doc_file_id)
    values (l.property_id, sid, n = 1, fn, nullif(btrim(g->>'middle_name'), ''), ln, nat, g->>'gender', bd,
      nullif(left(btrim(g->>'phone'), 30), ''), kind, private.enc(idno), right(idno, 4),
      case when kind = 'passport' then ed end, case when kind = 'passport' then nullif(left(btrim(g->>'visa_type'), 40), '') end,
      case when kind = 'passport' then nullif(left(btrim(g->>'point_of_entry'), 80), '') end,
      case when kind = 'passport' then nullif(upper(left(btrim(g->>'arrival_card_no'), 40)), '') end,
      case when kind = 'passport' then until end, fid);
  end loop;
  update public.checkin_links set submissions = submissions + 1 where id = l.id;
  perform private.notify(l.property_id, 'tm30', 'checkin_submitted', jsonb_build_object('submission_id', sid, 'guests', n));
  return jsonb_build_object('ok', true, 'guests', n);
end $$;

-- Owner reviews: list with masked ID (last 4) only.
create or replace function public.checkin_inbox(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x->>'submitted_at' desc) from (
    select jsonb_build_object('id', s.id, 'status', s.status, 'submitted_at', s.submitted_at, 'arrival_date', s.arrival_date,
      'arrival_time', s.arrival_time, 'lang', s.lang, 'reject_reason', s.reject_reason,
      'kind', case when l.lease_id is null then 'daily' else 'monthly' end, 'reservation_id', l.reservation_id, 'lease_id', l.lease_id,
      'room', coalesce((select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = l.reservation_id),
                       (select rm.code from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id)),
      'guests', (select jsonb_agg(jsonb_build_object('id', g.id, 'is_primary', g.is_primary, 'first_name', g.first_name,
                  'middle_name', g.middle_name, 'last_name', g.last_name, 'nationality', g.nationality, 'gender', g.gender,
                  'birth_date', g.birth_date, 'phone', g.phone, 'id_kind', g.id_kind, 'id_last4', g.id_last4,
                  'entry_date', g.entry_date, 'visa_type', g.visa_type, 'point_of_entry', g.point_of_entry,
                  'arrival_card_no', g.arrival_card_no, 'stay_permitted_until', g.stay_permitted_until,
                  'has_photo', g.doc_file_id is not null, 'doc_file_id', g.doc_file_id) order by g.is_primary desc, g.last_name)
                 from public.checkin_submission_guests g where g.submission_id = s.id)) x
    from public.checkin_submissions s join public.checkin_links l on l.id = s.link_id
    where s.property_id = p_property and s.submitted_at > now() - interval '120 days') q), '[]'::jsonb);
end $$;

-- Approve: people become guests of the booking / tenants of the lease, with encrypted ID documents.
-- The first submitted person fills the booking's primary guest (no duplicate person).
create or replace function public.checkin_review(p_submission uuid, p_approve boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record; l record; g record; gid uuid; prim uuid; fullname text; prop uuid;
begin
  select * into s from public.checkin_submissions where id = p_submission for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  prop := s.property_id;
  if not (private.can(prop, 'tm30') and private.can(prop, 'guests')) then raise exception 'forbidden' using errcode = '42501'; end if;
  if s.status <> 'submitted' then raise exception 'already reviewed' using errcode = 'P0001'; end if;
  select * into l from public.checkin_links where id = s.link_id;
  if not p_approve then
    if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.checkin_submissions set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), reject_reason = btrim(p_reason) where id = s.id;
    perform private.audit(prop, 'checkin_reject', 'checkin_submissions', s.id::text, null, jsonb_build_object('reason', p_reason));
    return;
  end if;
  if l.reservation_id is not null then
    select guest_id into prim from public.reservation_guests where reservation_id = l.reservation_id and is_primary;
  else
    select guest_id into prim from public.lease_occupants where lease_id = l.lease_id and is_primary;
  end if;
  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name loop
    fullname := btrim(g.first_name || ' ' || coalesce(g.middle_name || ' ', '') || g.last_name);
    if g.is_primary and prim is not null then
      gid := prim;
      update public.guests set full_name = fullname, first_name = g.first_name, middle_name = g.middle_name, last_name = g.last_name,
             nationality = g.nationality, gender = g.gender, birth_date = g.birth_date, phone = coalesce(g.phone, phone), consent_at = s.submitted_at
       where id = gid;
    else
      insert into public.guests(property_id, full_name, first_name, middle_name, last_name, nationality, gender, birth_date, phone, consent_at)
      values (prop, fullname, g.first_name, g.middle_name, g.last_name, g.nationality, g.gender, g.birth_date, g.phone, s.submitted_at)
      returning id into gid;
      if l.reservation_id is not null then
        insert into public.reservation_guests(property_id, reservation_id, guest_id, is_primary)
        values (prop, l.reservation_id, gid, prim is null and g.is_primary);
      else
        insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary)
        values (prop, l.lease_id, gid, prim is null and g.is_primary);
      end if;
    end if;
    insert into public.guest_documents(property_id, guest_id, doc_type, passport_no_enc, passport_last4, issuing_country,
        visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (prop, gid, g.id_kind, g.id_no_enc, g.id_last4, case when g.id_kind = 'passport' then g.nationality end,
        g.visa_type, g.entry_date, g.point_of_entry, g.arrival_card_no, g.stay_permitted_until, now())
    on conflict (guest_id, doc_type) do update set passport_no_enc = excluded.passport_no_enc, passport_last4 = excluded.passport_last4,
        issuing_country = excluded.issuing_country, visa_type = excluded.visa_type, entry_date = excluded.entry_date,
        point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
        stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
    update public.checkin_submission_guests set guest_id = gid where id = g.id;
  end loop;
  if l.reservation_id is not null and s.arrival_time is not null then
    update public.reservations set expected_arrival_time = s.arrival_time where id = l.reservation_id and expected_arrival_time is null;
  end if;
  update public.checkin_submissions set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now() where id = s.id;
  perform private.audit(prop, 'checkin_approve', 'checkin_submissions', s.id::text, null, null);
end $$;

-- ---------------------------------------------------------------------
-- 4. TM.30 per person for daily and monthly stays
--    HostFlow never submits to Immigration. It prepares the data, shows the 24-hour deadline
--    and records the official reference number + evidence after the owner reports.
-- ---------------------------------------------------------------------
alter table public.tm30_reports
  alter column reservation_id drop not null,
  add column lease_id uuid,
  add foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  add constraint tm30_one_stay check (num_nonnulls(reservation_id, lease_id) = 1),
  add constraint tm30_lease_guest unique (lease_id, guest_id);

-- daily part unchanged; monthly tenants added (arrival = key hand-over time)
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or d.arrival_card_no is null or g.nationality is null then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA')
union all
select g.property_id, null::uuid, g.id, t.id, l.moved_in_at, (l.moved_in_at + interval '24 hours'),
       case
         when t.confirmed_at is not null then 'reported'
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or g.nationality is null then 'waiting_info'
         else 'ready'
       end,
       l.id
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

-- One list for the TM.30 screen (daily + monthly). Passport: last 4 only.
create or replace function public.tm30_people(p_property uuid, p_from date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object(
      'kind', case when s.lease_id is null then 'daily' else 'monthly' end,
      'stay_id', coalesce(s.reservation_id, s.lease_id), 'guest_id', s.guest_id,
      'full_name', g.full_name, 'first_name', g.first_name, 'middle_name', g.middle_name, 'last_name', g.last_name,
      'gender', g.gender, 'birth_date', g.birth_date, 'nationality', g.nationality,
      'room', case when s.lease_id is null then (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = s.reservation_id)
                   else (select rm.code from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = s.lease_id) end,
      'check_in', coalesce(r.check_in_date, l.start_date), 'check_out', coalesce(r.check_out_date, l.move_out_date, l.end_date),
      'arrived_at', s.actual_check_in_at, 'due_at', s.due_at, 'status', s.status,
      'passport_last4', d.passport_last4, 'issuing_country', d.issuing_country, 'visa_type', d.visa_type,
      'entry_date', d.entry_date, 'point_of_entry', d.point_of_entry, 'arrival_card_no', d.arrival_card_no,
      'stay_permitted_until', d.stay_permitted_until,
      'reference_no', t.reference_no, 'reported_at', t.reported_at, 'evidence_path', t.evidence_path, 'confirmed_at', t.confirmed_at) x,
      (s.status = 'reported') o1, s.due_at o2, g.full_name o3
    from public.tm30_status s
    join public.guests g on g.id = s.guest_id
    left join public.reservations r on r.id = s.reservation_id
    left join public.leases l on l.id = s.lease_id
    left join public.guest_documents d on d.guest_id = s.guest_id and d.doc_type = 'passport'
    left join public.tm30_reports t on t.id = s.report_id
    where s.property_id = p_property
      and (coalesce(r.check_out_date, l.move_out_date, l.end_date, 'infinity'::date) >= p_from or (t.confirmed_at is null and (r.status = 'checked_in' or l.id is not null)))
    order by o1, o2 nulls last, o3) q), '[]'::jsonb);
end $$;

-- Record the official reference for a monthly tenant (daily keeps confirm_tm30).
create or replace function public.confirm_tm30_lease(p_lease uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; tid uuid; ref text := nullif(trim(p_reference), '');
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.lease_occupants where lease_id = l.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  if p_evidence is not null and split_part(p_evidence, '/', 1) <> l.property_id::text then
    raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  insert into public.tm30_reports(property_id, lease_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (l.property_id, l.id, p_guest, p_reported_at, ref, p_evidence, auth.uid(), now())
  on conflict (lease_id, guest_id) do update set reported_at = excluded.reported_at, reference_no = excluded.reference_no,
    evidence_path = coalesce(excluded.evidence_path, public.tm30_reports.evidence_path),
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(l.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest, 'lease_id', l.id));
  return tid;
end $$;

-- Edit passport details for a daily guest or a monthly tenant.
create or replace function public.save_tm30_info(p_reservation uuid, p_guest uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; g record; d record; nat text; pass text; country text; entry date; until date; prop uuid;
begin
  -- p_reservation may be a booking id or (Phase 2A) a monthly lease id
  select property_id into prop from public.reservations where id = p_reservation;
  if prop is null then select property_id into prop from public.leases where id = p_reservation; end if;
  if prop is null then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(prop, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select gu.* into g from public.guests gu
   where gu.id = p_guest and gu.property_id = prop
     and (exists (select 1 from public.reservation_guests rg where rg.reservation_id = p_reservation and rg.guest_id = gu.id)
       or exists (select 1 from public.lease_occupants lo where lo.lease_id = p_reservation and lo.guest_id = gu.id));
  if not found then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  select prop as property_id into r;

  nat := upper(nullif(trim(p->>'nationality'), ''));
  country := upper(nullif(trim(p->>'issuing_country'), ''));
  pass := upper(regexp_replace(coalesce(p->>'passport_no', ''), '\s', '', 'g'));
  if nat is not null and nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if country is not null and country !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if pass <> '' and pass !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
  begin
    entry := nullif(p->>'entry_date', '')::date;
    until := nullif(p->>'stay_permitted_until', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if entry is not null and entry > private.today_at(r.property_id) then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
  if entry is not null and until is not null and until < entry then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;

  if nat is distinct from g.nationality and nat is not null then
    update public.guests set nationality = nat where id = g.id;
  end if;

  select * into d from public.guest_documents where guest_id = g.id and doc_type = 'passport';
  if pass = '' and d.passport_no_enc is null then
    -- no passport yet: store the other details, passport can follow later
    insert into public.guest_documents(property_id, guest_id, issuing_country, visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set issuing_country = excluded.issuing_country, visa_type = excluded.visa_type,
      entry_date = excluded.entry_date, point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  else
    insert into public.guest_documents(property_id, guest_id, passport_no_enc, passport_last4, issuing_country, visa_type,
                                       entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, case when pass <> '' then private.enc(pass) end, case when pass <> '' then right(pass, 4) end,
            country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set
      passport_no_enc = coalesce(excluded.passport_no_enc, public.guest_documents.passport_no_enc),
      passport_last4 = coalesce(excluded.passport_last4, public.guest_documents.passport_last4),
      issuing_country = excluded.issuing_country, visa_type = excluded.visa_type, entry_date = excluded.entry_date,
      point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  end if;
  perform private.audit(g.property_id, 'save_tm30_info', 'guest_documents', g.id::text, null,
    jsonb_build_object('passport_changed', pass <> '', 'nationality', nat));
end $$;

-- Rows for the owner to copy into the official TM.30 form (passport number decrypted; logged).
create or replace function public.tm30_export_rows(p_property uuid, p_guests uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_agg(jsonb_build_object('guest_id', g.id, 'first_name', coalesce(g.first_name, g.full_name), 'middle_name', g.middle_name,
           'last_name', g.last_name, 'gender', g.gender, 'passport_no', private.dec(d.passport_no_enc), 'nationality', g.nationality,
           'birth_date', g.birth_date, 'stay_until', s.co, 'phone', g.phone) order by g.full_name)
    into res
    from public.guests g
    join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
    join lateral (select max(coalesce(r.check_out_date, l.move_out_date, l.end_date)) co from public.tm30_status t
                  left join public.reservations r on r.id = t.reservation_id left join public.leases l on l.id = t.lease_id
                  where t.guest_id = g.id) s on true
   where g.property_id = p_property and g.id = any(p_guests);
  perform private.audit(p_property, 'tm30_export', 'guest_documents', null, null, jsonb_build_object('people', coalesce(array_length(p_guests, 1), 0)));
  return coalesce(res, '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 5. Tenant bill link + transfer slips
-- ---------------------------------------------------------------------
create table public.bill_links (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  lease_id     uuid not null,
  invoice_id   uuid,                               -- kept for void handling; link shows the lease's bills
  token_hash   bytea not null unique,
  expires_at   timestamptz not null,
  revoked_at   timestamptz,
  opened_at    timestamptz,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, invoice_id) references public.invoices(property_id, id),
  check (expires_at <= created_at + interval '370 days'),
  unique (property_id, id)
);

create table public.payment_slips (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null,
  lease_id       uuid not null,
  invoice_id     uuid,
  link_id        uuid,
  amount         numeric(12,2) not null check (amount > 0),
  transfer_date  date not null,
  note           text,
  file_id        uuid not null,
  file_sha256    bytea not null,
  flags          text[] not null default '{}',     -- amount_mismatch, duplicate_amount_date
  status         text not null default 'pending' check (status in ('pending','approved','rejected')),
  payment_id     uuid,
  reviewed_by    uuid,
  reviewed_at    timestamptz,
  reject_reason  text,
  submitted_at   timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, invoice_id) references public.invoices(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id),
  foreign key (property_id, payment_id) references public.payments(property_id, id),
  check (status <> 'rejected' or length(trim(coalesce(reject_reason,''))) > 0)
);
-- the same slip image cannot be used twice (unless the earlier one was rejected)
create unique index one_live_slip_file on public.payment_slips (property_id, file_sha256) where status <> 'rejected';

create or replace function public.create_bill_link(p_lease uuid, p_days int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l record; tok text := private.new_token(); bid uuid; exp timestamptz;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  exp := now() + make_interval(days => least(greatest(coalesce(p_days, 120), 1), 365));
  update public.bill_links set revoked_at = now() where lease_id = l.id and revoked_at is null;   -- one live link per lease
  insert into public.bill_links(property_id, lease_id, token_hash, expires_at) values (l.property_id, l.id, private.token_hash(tok), exp)
  returning id into bid;
  perform private.audit(l.property_id, 'create_bill_link', 'bill_links', bid::text, null, jsonb_build_object('expires_at', exp));
  return jsonb_build_object('id', bid, 'token', tok, 'expires_at', exp);
end $$;

create or replace function public.revoke_bill_link(p_link uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.bill_links where id = p_link;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(b.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.bill_links set revoked_at = coalesce(revoked_at, now()) where id = b.id;
  perform private.audit(b.property_id, 'revoke_bill_link', 'bill_links', b.id::text, null, null);
end $$;

-- Tenant side (anon): room, issued bills of THIS lease (last 12 months), pay-to accounts, own pending slips.
-- No names, no phone numbers, nothing about other rooms.
create or replace function public.bill_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; v jsonb;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  update public.bill_links set opened_at = coalesce(opened_at, now()) where id = b.id;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', rm.code, 'pay_to', p.pay_to, 'note', p.bill_note,
    'bills', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'number', i.invoice_no, 'period_month', i.period_month,
                'issue_date', i.issue_date, 'due_date', i.due_date, 'status', i.status, 'total', i.total, 'paid', i.paid,
                'balance', i.total - i.paid, 'lines', i.snapshot->'lines') order by i.period_month desc nulls last, i.issue_date desc)
              from public.invoices i where i.lease_id = b.lease_id and i.status in ('issued','partial','paid')
                and i.issue_date > private.today_at(b.property_id) - 370), '[]'::jsonb),
    'slips', coalesce((select jsonb_agg(jsonb_build_object('amount', s.amount, 'transfer_date', s.transfer_date, 'status', s.status,
                'reject_reason', s.reject_reason, 'submitted_at', s.submitted_at) order by s.submitted_at desc)
              from public.payment_slips s where s.lease_id = b.lease_id and s.submitted_at > now() - interval '120 days'), '[]'::jsonb))
    into v
    from public.leases l join public.properties p on p.id = l.property_id join public.rooms rm on rm.id = l.room_id
   where l.id = b.lease_id;
  return v;
end $$;

-- p: {invoice_id?, amount, transfer_date, note?, file_b64, file_mime}
create or replace function public.bill_submit_slip(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; amt numeric; d date; inv record; fid uuid; sha bytea; flags text[] := '{}'; sid uuid; today date;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now()
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  today := private.today_at(b.property_id);
  if (select count(*) from public.payment_slips where lease_id = b.lease_id and status = 'pending') >= 5 then
    raise exception 'too many slips waiting for review' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'transfer_date')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null or d > today or d < today - 120 then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if coalesce(p->>'file_b64', '') = '' then raise exception 'please attach the slip' using errcode = 'P0001'; end if;
  if p->>'invoice_id' is not null then
    select * into inv from public.invoices where id = private.try_uuid(p->>'invoice_id') and lease_id = b.lease_id and status in ('issued','partial');
    if not found then raise exception 'invoice not payable' using errcode = 'P0001'; end if;
    if amt <> inv.total - inv.paid then flags := flags || 'amount_mismatch'::text; end if;
  end if;
  begin sha := extensions.digest(decode(p->>'file_b64', 'base64'), 'sha256');
  exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if exists (select 1 from public.payment_slips where property_id = b.property_id and file_sha256 = sha and status <> 'rejected') then
    raise exception 'this slip was already sent' using errcode = 'P0001'; end if;
  if exists (select 1 from public.payment_slips where lease_id = b.lease_id and amount = amt and transfer_date = d and status <> 'rejected') then
    flags := flags || 'duplicate_amount_date'::text; end if;
  fid := private.store_file(b.property_id, 'slip', p->>'file_mime', p->>'file_b64', null);
  insert into public.payment_slips(property_id, lease_id, invoice_id, link_id, amount, transfer_date, note, file_id, file_sha256, flags)
  values (b.property_id, b.lease_id, inv.id, b.id, amt, d, nullif(left(btrim(p->>'note'), 300), ''), fid, sha, flags)
  returning id into sid;
  perform private.notify(b.property_id, 'finance_edit', 'slip_submitted', jsonb_build_object('slip_id', sid, 'amount', amt));
  return jsonb_build_object('ok', true, 'flags', flags);
end $$;

-- Owner approves (money is recorded on the bill) or rejects with a reason.
create or replace function public.slip_review(p_slip uuid, p_approve boolean, p_reason text, p_amount numeric default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s record; pid uuid;
begin
  select * into s from public.payment_slips where id = p_slip for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(s.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if s.status <> 'pending' then raise exception 'already reviewed' using errcode = 'P0001'; end if;
  if not p_approve then
    if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.payment_slips set status = 'rejected', reject_reason = btrim(p_reason), reviewed_by = auth.uid(), reviewed_at = now() where id = s.id;
    perform private.audit(s.property_id, 'slip_reject', 'payment_slips', s.id::text, null, jsonb_build_object('reason', p_reason));
    return null;
  end if;
  pid := private.lease_payment(s.lease_id, jsonb_build_object('amount', coalesce(p_amount, s.amount), 'method', 'transfer',
           'received_on', s.transfer_date, 'idempotency_key', s.id, 'note', 'สลิปจากลิงก์บิล',
           'invoice_ids', case when s.invoice_id is null then null else jsonb_build_array(s.invoice_id) end), false, s.id);
  update public.payment_slips set status = 'approved', payment_id = pid, reviewed_by = auth.uid(), reviewed_at = now() where id = s.id;
  perform private.audit(s.property_id, 'slip_approve', 'payment_slips', s.id::text, null, jsonb_build_object('payment_id', pid));
  return pid;
end $$;

-- ---------------------------------------------------------------------
-- RLS, privileges
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['secure_files','checkin_links','checkin_submissions','checkin_submission_guests','bill_links','payment_slips']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
  end loop;
end $$;

create policy cl_read on public.checkin_links for select to authenticated using (private.can(property_id,'tm30'));
create policy cs_read on public.checkin_submissions for select to authenticated using (private.can(property_id,'tm30'));
create policy bl_read on public.bill_links for select to authenticated using (private.can(property_id,'finance_view'));
create policy ps_read on public.payment_slips for select to authenticated using (private.can(property_id,'finance_view'));
-- secure_files and checkin_submission_guests: no direct reads at all (functions only)

revoke all on public.secure_files, public.checkin_submission_guests from authenticated, anon;
revoke insert, update, delete on public.checkin_links, public.checkin_submissions, public.bill_links, public.payment_slips
  from authenticated, anon;
revoke select (token_hash) on public.checkin_links from authenticated;
revoke select (token_hash) on public.bill_links from authenticated;
revoke select (file_sha256) on public.payment_slips from authenticated;
revoke select on public.checkin_links, public.bill_links, public.payment_slips from authenticated;
grant select (id, property_id, reservation_id, lease_id, expected_guests, expires_at, revoked_at, max_submissions, submissions,
              opened_at, created_by, created_at) on public.checkin_links to authenticated;
grant select (id, property_id, lease_id, invoice_id, expires_at, revoked_at, opened_at, created_by, created_at) on public.bill_links to authenticated;
grant select (id, property_id, lease_id, invoice_id, link_id, amount, transfer_date, note, file_id, flags, status, payment_id,
              reviewed_by, reviewed_at, reject_reason, submitted_at) on public.payment_slips to authenticated;

do $$
declare t text;
begin
  foreach t in array array['checkin_links','checkin_submissions','bill_links','payment_slips']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function private.audit_row()', 'audit_' || t, t);
  end loop;
end $$;

revoke all on function private.store_file(uuid, text, text, text, date), private.notify(uuid, text, text, jsonb),
  private.token_hash(text), private.new_token(), private.thai_id_ok(text) from public, anon;

do $$
declare f text;
begin
  foreach f in array array['public.file_get(uuid)','public.purge_expired_files(uuid)','public.create_checkin_link(text, uuid, int, int)',
    'public.revoke_checkin_link(uuid)','public.checkin_inbox(uuid)','public.checkin_review(uuid, boolean, text)',
    'public.tm30_people(uuid, date)','public.confirm_tm30_lease(uuid, uuid, text, timestamptz, text)',
    'public.tm30_export_rows(uuid, uuid[])','public.create_bill_link(uuid, int)','public.revoke_bill_link(uuid)',
    'public.slip_review(uuid, boolean, text, numeric)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  -- the only functions a signed-out visitor can call: open / submit with a valid link token
  foreach f in array array['public.checkin_open(text)','public.checkin_submit(text, jsonb)','public.bill_open(text)',
    'public.bill_submit_slip(text, jsonb)']
  loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to anon, authenticated', f);
  end loop;
end $$;

-- ===== 20261221000011_import_overview.sql =====
-- =====================================================================
-- HostFlow · Phase 2A · part 3: data import with preview + reconciliation, building overview
--
-- Import rules:
--   * nothing is written to real tables until the owner presses "commit" on a preview
--   * every row gets an action (create / update / skip_duplicate / error) and a message
--   * imported old bills become DRAFT bills marked source = 'import': they are NOT receivables
--     until the owner checks each one and issues it (or voids it)
-- =====================================================================

create table public.import_jobs (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  source        text not null check (source in ('rooms','tenants','bookings','bills')),
  file_name     text not null,
  status        text not null default 'preview' check (status in ('preview','committed','discarded')),
  expected      jsonb not null default '{}'::jsonb,     -- what the owner expects: {rows, total}
  summary       jsonb not null default '{}'::jsonb,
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
  data          jsonb not null,
  action        text not null check (action in ('create','update','skip_duplicate','error')),
  match_key     text,
  message       text,
  target_id     uuid,
  foreign key (property_id, job_id) references public.import_jobs(property_id, id) on delete cascade,
  unique (job_id, row_no)
);

-- Check one row against what is already in HostFlow. Returns {action, key, message}.
create or replace function private.import_check(p_property uuid, p_source text, d jsonb, p_seen text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k text; rid uuid; rm record; n numeric; ci date; co date; mode text;
begin
  if p_source = 'rooms' then
    k := btrim(coalesce(d->>'code', ''));
    if k = '' then return jsonb_build_object('action','error','message','ไม่มีเลขห้อง'); end if;
    if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','เลขห้องซ้ำในไฟล์'); end if;
    mode := coalesce(nullif(d->>'rental_mode',''), 'monthly');
    if mode not in ('daily','monthly','flex','storage') then return jsonb_build_object('action','error','key',k,'message','ประเภทห้องไม่ถูกต้อง: ' || mode); end if;
    begin n := nullif(d->>'monthly_rent','')::numeric; exception when others then return jsonb_build_object('action','error','key',k,'message','ค่าเช่าไม่ใช่ตัวเลข'); end;
    if mode = 'monthly' and n is null then return jsonb_build_object('action','error','key',k,'message','ห้องรายเดือนต้องมีค่าเช่า'); end if;
    if exists (select 1 from public.rooms where property_id = p_property and code = k) then
      return jsonb_build_object('action','update','key',k,'message','มีห้องนี้แล้ว จะอัปเดตประเภท/ค่าเช่า');
    end if;
    return jsonb_build_object('action','create','key',k);
  elsif p_source = 'tenants' then
    k := btrim(coalesce(d->>'room', ''));
    select * into rm from public.rooms where property_id = p_property and code = k;
    if not found then return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง ' || k || ' (นำเข้าห้องก่อน)'); end if;
    if coalesce(btrim(d->>'full_name'), '') = '' then return jsonb_build_object('action','error','key',k,'message','ไม่มีชื่อผู้เช่า'); end if;
    if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','ห้องนี้มีผู้เช่าซ้ำในไฟล์'); end if;
    begin ci := (d->>'start_date')::date; n := (d->>'monthly_rent')::numeric;
    exception when others then return jsonb_build_object('action','error','key',k,'message','วันที่เริ่มหรือค่าเช่าไม่ถูกต้อง'); end;
    if ci is null or n is null then return jsonb_build_object('action','error','key',k,'message','ต้องมีวันที่เริ่มและค่าเช่า'); end if;
    if exists (select 1 from public.leases where room_id = rm.id and status in ('active','notice')) then
      return jsonb_build_object('action','skip_duplicate','key',k,'message','ห้องนี้มีสัญญาอยู่แล้ว');
    end if;
    if exists (select 1 from public.room_occupancies o where o.room_id = rm.id and o.period && daterange(ci, null, '[)')) then
      return jsonb_build_object('action','error','key',k,'message','ห้องนี้มีการจองรายวันทับช่วงเวลา');
    end if;
    return jsonb_build_object('action','create','key',k);
  elsif p_source = 'bookings' then
    k := btrim(coalesce(d->>'external_uid', ''));
    select * into rm from public.rooms where property_id = p_property and code = btrim(coalesce(d->>'room',''));
    if not found then return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง ' || coalesce(d->>'room','')); end if;
    begin ci := (d->>'check_in_date')::date; co := (d->>'check_out_date')::date;
    exception when others then return jsonb_build_object('action','error','key',k,'message','วันที่ไม่ถูกต้อง'); end;
    if ci is null or co is null or co <= ci then return jsonb_build_object('action','error','key',k,'message','วันเช็กเอาต์ต้องหลังเช็กอิน'); end if;
    if k <> '' and k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','รหัสการจองซ้ำในไฟล์'); end if;
    if exists (select 1 from unnest(p_seen) x where split_part(x, '|', 1) = 'R' and split_part(x, '|', 2) = rm.code
               and daterange(split_part(x, '|', 3)::date, split_part(x, '|', 4)::date, '[)') && daterange(ci, co, '[)')) then
      return jsonb_build_object('action','error','key',k,'message','วันทับกับแถวอื่นในไฟล์เดียวกัน');
    end if;
    if k <> '' and exists (select 1 from public.reservations where property_id = p_property and external_uid = k
                           and channel = coalesce(nullif(d->>'channel',''), 'airbnb')::public.booking_channel) then
      return jsonb_build_object('action','skip_duplicate','key',k,'message','มีการจองนี้แล้ว');
    end if;
    if exists (select 1 from public.room_occupancies o where o.room_id = rm.id and o.period && daterange(ci, co, '[)')) then
      return jsonb_build_object('action','error','key',k,'message','วันทับกับการจองหรือสัญญาที่มีอยู่');
    end if;
    return jsonb_build_object('action','create','key',k,'span','R|' || rm.code || '|' || ci || '|' || co);
  elsif p_source = 'bills' then
    k := btrim(coalesce(d->>'room','')) || ' ' || coalesce(d->>'period_month','');
    select * into rm from public.rooms where property_id = p_property and code = btrim(coalesce(d->>'room',''));
    if not found then return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง'); end if;
    begin ci := date_trunc('month', (d->>'period_month')::date)::date; n := (d->>'total')::numeric;
    exception when others then return jsonb_build_object('action','error','key',k,'message','เดือนหรือยอดไม่ถูกต้อง'); end;
    if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','บิลห้องเดียวกันเดือนเดียวกันซ้ำในไฟล์'); end if;
    select l.id into rid from public.leases l where l.room_id = rm.id and l.start_date < (ci + interval '1 month')::date
       and coalesce(l.move_out_date, l.end_date, 'infinity'::date) > ci and l.status in ('active','notice','ended') limit 1;
    if rid is null then return jsonb_build_object('action','error','key',k,'message','ไม่พบสัญญาของห้องนี้ในเดือนนั้น (นำเข้าผู้เช่าก่อน)'); end if;
    if exists (select 1 from public.invoices where lease_id = rid and period_month = ci and kind = 'monthly' and status <> 'void') then
      return jsonb_build_object('action','skip_duplicate','key',k,'message','มีบิลเดือนนี้แล้ว');
    end if;
    if abs(coalesce((select sum((x->>'amount')::numeric) from jsonb_array_elements(coalesce(d->'lines','[]'::jsonb)) x), n) - n) > 0.005 then
      return jsonb_build_object('action','error','key',k,'message','ผลรวมรายการไม่เท่ากับยอดบิล');
    end if;
    return jsonb_build_object('action','create','key',k,'message','นำเข้าเป็นบิลร่าง รอตรวจ ไม่นับเป็นลูกหนี้');
  end if;
  return jsonb_build_object('action','error','message','unknown source');
end $$;

-- Stage a file. p_rows = array of objects already parsed from CSV by the app. Owner only.
create or replace function public.import_stage(p_property uuid, p_source text, p_file text, p_rows jsonb, p_expected jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare jid uuid; d jsonb; i int := 0; c jsonb; seen text[] := '{}';
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 or jsonb_array_length(p_rows) > 2000 then
    raise exception 'file has no rows' using errcode = 'P0001'; end if;
  insert into public.import_jobs(property_id, source, file_name, expected)
  values (p_property, p_source, left(coalesce(p_file, 'file'), 200), coalesce(p_expected, '{}'::jsonb)) returning id into jid;
  for d in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    c := private.import_check(p_property, p_source, d, seen);
    if c->>'key' is not null and c->>'action' <> 'error' then seen := seen || (c->>'key'); end if;
    if c->>'span' is not null then seen := seen || (c->>'span'); end if;
    insert into public.import_rows(property_id, job_id, row_no, data, action, match_key, message)
    values (p_property, jid, i, d, c->>'action', c->>'key', c->>'message');
  end loop;
  perform public.import_reconcile(jid);
  return jid;
end $$;

-- Reconciliation: counts and money totals in the file vs what will be created vs what the owner expected.
create or replace function public.import_reconcile(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; s jsonb;
begin
  select * into j from public.import_jobs where id = p_job;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_build_object(
    'rows', count(*),
    'create', count(*) filter (where action = 'create'),
    'update', count(*) filter (where action = 'update'),
    'skip_duplicate', count(*) filter (where action = 'skip_duplicate'),
    'error', count(*) filter (where action = 'error'),
    'file_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end), 0),
    'create_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end) filter (where action in ('create','update')), 0),
    'expected_rows', nullif(j.expected->>'rows','')::int,
    'expected_total', nullif(j.expected->>'total','')::numeric,
    'by_mode', case when j.source = 'rooms' then (select jsonb_object_agg(m, n) from (select coalesce(nullif(data->>'rental_mode',''),'monthly') m, count(*) n
                    from public.import_rows where job_id = j.id group by 1) x) end,
    'deposit_total', case when j.source = 'tenants' then coalesce(sum(nullif(data->>'deposit_amount','')::numeric), 0) end,
    'legacy_status', case when j.source = 'bills' then (select jsonb_object_agg(st, n) from (select coalesce(nullif(data->>'legacy_status',''),'-') st, count(*) n
                    from public.import_rows where job_id = j.id group by 1) x) end)
  into s from public.import_rows where job_id = j.id;
  s := s || jsonb_build_object(
    'rows_match', case when s->>'expected_rows' is null then null else (s->>'rows')::int = (s->>'expected_rows')::int end,
    'total_match', case when s->>'expected_total' is null then null else (s->>'file_total')::numeric = (s->>'expected_total')::numeric end);
  update public.import_jobs set summary = s where id = j.id;
  return s;
end $$;

-- Commit: re-checks every row (data may have changed since preview), then writes. All or nothing.
create or replace function public.import_commit(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; r record; c jsonb; seen text[] := '{}'; tid uuid; rmid uuid; lid uuid; iid uuid; ln jsonb; n int := 0;
begin
  select * into j from public.import_jobs where id = p_job for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if j.status <> 'preview' then raise exception 'this import is already finished' using errcode = 'P0001'; end if;
  for r in select * from public.import_rows where job_id = j.id order by row_no loop
    c := private.import_check(j.property_id, j.source, r.data, seen);
    if c->>'action' is distinct from r.action then
      raise exception 'data changed since preview (row %); make a new preview', r.row_no using errcode = 'P0001'; end if;
    if c->>'key' is not null and c->>'action' <> 'error' then seen := seen || (c->>'key'); end if;
    if c->>'span' is not null then seen := seen || (c->>'span'); end if;
    if r.action not in ('create','update') then continue; end if;
    tid := null;
    if j.source = 'rooms' then
      insert into public.rooms(property_id, code, name, max_guests, rental_mode, floor, monthly_rent, sort_order, status)
      values (j.property_id, btrim(r.data->>'code'), nullif(r.data->>'name',''), coalesce(nullif(r.data->>'max_guests','')::int, 2),
              coalesce(nullif(r.data->>'rental_mode',''), 'monthly')::public.rental_mode, nullif(r.data->>'floor','')::int,
              nullif(r.data->>'monthly_rent','')::numeric, r.row_no,
              case when r.data->>'rental_mode' = 'storage' then 'inactive'::public.room_status else 'active'::public.room_status end)
      on conflict (property_id, code) do update set rental_mode = excluded.rental_mode, floor = coalesce(excluded.floor, public.rooms.floor),
              monthly_rent = coalesce(excluded.monthly_rent, public.rooms.monthly_rent)
      returning id into tid;
    elsif j.source = 'tenants' then
      select id into rmid from public.rooms where property_id = j.property_id and code = btrim(r.data->>'room');
      tid := public.create_lease(j.property_id, jsonb_build_object(
        'room_id', rmid, 'start_date', r.data->>'start_date', 'end_date', nullif(r.data->>'end_date',''),
        'monthly_rent', r.data->>'monthly_rent', 'deposit_amount', coalesce(nullif(r.data->>'deposit_amount',''), '0'),
        'water_mode', coalesce(nullif(r.data->>'water_mode',''), 'flat'), 'note', 'นำเข้าจากระบบเดิม',
        'tenant', jsonb_build_object('full_name', r.data->>'full_name', 'phone', r.data->>'phone', 'nationality', r.data->>'nationality'),
        'deposit_received', case when nullif(r.data->>'deposit_received','') is not null then jsonb_build_object(
            'amount', r.data->>'deposit_received', 'received_on', coalesce(nullif(r.data->>'deposit_received_on',''), r.data->>'start_date'),
            'method', 'other', 'note', 'ยอดยกมาจากระบบเดิม') end));
    elsif j.source = 'bookings' then
      select id into rmid from public.rooms where property_id = j.property_id and code = btrim(r.data->>'room');
      tid := public.save_reservation(j.property_id, jsonb_build_object(
        'channel', coalesce(nullif(r.data->>'channel',''), 'airbnb'), 'room_id', rmid,
        'check_in_date', r.data->>'check_in_date', 'check_out_date', r.data->>'check_out_date',
        'adults', coalesce(nullif(r.data->>'adults',''), '1'), 'children', '0',
        'gross_amount', nullif(r.data->>'gross_amount',''), 'channel_fee', nullif(r.data->>'channel_fee',''),
        'external_uid', nullif(r.data->>'external_uid',''), 'notes', 'นำเข้าจากระบบเดิม',
        'primary_guest', case when coalesce(r.data->>'guest_name','') <> '' then jsonb_build_object('full_name', r.data->>'guest_name') end));
      update public.reservations set guest_count_confirmed = (r.data->>'adults') is not null where id = tid;
    elsif j.source = 'bills' then
      select l.id into lid from public.leases l join public.rooms rm on rm.id = l.room_id
       where rm.property_id = j.property_id and rm.code = btrim(r.data->>'room')
         and l.start_date < (date_trunc('month', (r.data->>'period_month')::date) + interval '1 month')::date
         and coalesce(l.move_out_date, l.end_date, 'infinity'::date) > date_trunc('month', (r.data->>'period_month')::date)::date
       limit 1;
      insert into public.invoices(property_id, lease_id, kind, period_month, source, legacy_ref, needs_review)
      values (j.property_id, lid, 'monthly', date_trunc('month', (r.data->>'period_month')::date)::date, 'import',
              nullif(r.data->>'legacy_status',''), 'นำเข้าจากระบบเดิม ยังไม่ยืนยันยอด')
      returning id into tid;
      if jsonb_array_length(coalesce(r.data->'lines', '[]'::jsonb)) > 0 then
        for ln in select * from jsonb_array_elements(r.data->'lines') loop
          insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
          values (j.property_id, tid, 5, coalesce(nullif(ln->>'kind',''), 'other'), coalesce(nullif(ln->>'description',''), 'รายการจากระบบเดิม'),
                  1, (ln->>'amount')::numeric, (ln->>'amount')::numeric);
        end loop;
      else
        insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
        values (j.property_id, tid, 5, 'other', 'ยอดบิลจากระบบเดิม', 1, (r.data->>'total')::numeric, (r.data->>'total')::numeric);
      end if;
    end if;
    update public.import_rows set target_id = tid where id = r.id;
    n := n + 1;
  end loop;
  update public.import_jobs set status = 'committed', committed_at = now() where id = j.id;
  perform private.audit(j.property_id, 'import_commit', 'import_jobs', j.id::text, null,
    jsonb_build_object('source', j.source, 'written', n, 'file', j.file_name));
  return jsonb_build_object('written', n);
end $$;

create or replace function public.import_discard(p_job uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare j record;
begin
  select * into j from public.import_jobs where id = p_job for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if j.status <> 'preview' then raise exception 'this import is already finished' using errcode = 'P0001'; end if;
  delete from public.import_rows where job_id = j.id;          -- personal data in the file is not kept
  update public.import_jobs set status = 'discarded' where id = j.id;
end $$;

-- ---------------------------------------------------------------------
-- Building overview for one month (numbers only, no names).
--   income      = earned in the month: monthly bills issued for the month + daily stays by night + other income
--   cash_in     = money actually received in the month (deposits shown separately, deposit offsets excluded)
--   receivable  = issued bills not yet paid (imported drafts excluded and shown on their own)
--   deposits    = money held for tenants right now (a liability, not income)
-- ---------------------------------------------------------------------
create or replace function public.building_overview(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; today date; days int; res jsonb; fm jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date; days := m1 - m0; today := private.today_at(p_property);
  fm := public.finance_month(p_property, m0);
  select jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'rooms', jsonb_build_object(
      'total', (select count(*) from public.rooms where property_id = p_property and rental_mode <> 'storage' and status <> 'inactive'),
      'daily', (select count(*) from public.rooms where property_id = p_property and rental_mode in ('daily','flex') and status <> 'inactive'),
      'monthly', (select count(*) from public.rooms where property_id = p_property and rental_mode = 'monthly' and status <> 'inactive'),
      'occupied_today', (select count(distinct room_id) from public.room_occupancies where property_id = p_property and period @> today),
      'monthly_occupied', (select count(distinct room_id) from public.room_occupancies where property_id = p_property and lease_id is not null and period @> today),
      'daily_occupied', (select count(distinct room_id) from public.room_occupancies where property_id = p_property and reservation_room_id is not null and period @> today)),
    'income', jsonb_build_object(
      'monthly', (select coalesce(sum(total), 0) from public.invoices where property_id = p_property and kind = 'monthly'
                  and status not in ('draft','void') and period_month = m0),
      'daily', (fm->'stays'->>'gross')::numeric,
      'daily_channel_fee', (fm->'stays'->>'channel_fee')::numeric,
      'other', (select coalesce(sum(amount), 0) from public.transactions where property_id = p_property and type = 'income'
                and voided_at is null and occurred_on >= m0 and occurred_on < m1)),
    'expenses', (fm->'cash'->>'expenses')::numeric,
    'expenses_by_category', fm->'expenses_by_category',
    'cash_in', jsonb_build_object(
      'monthly', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and lease_id is not null
                  and kind = 'payment' and not deposit_offset and voided_at is null and received_on >= m0 and received_on < m1),
      'daily', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and reservation_id is not null
                  and kind in ('payment','deposit','channel_payout') and voided_at is null and received_on >= m0 and received_on < m1),
      'deposits_received', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and lease_id is not null
                  and kind = 'deposit' and voided_at is null and received_on >= m0 and received_on < m1),
      'refunds', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property
                  and kind = 'refund' and voided_at is null and received_on >= m0 and received_on < m1)),
    'receivable', jsonb_build_object(
      'monthly', (select coalesce(sum(total - paid), 0) from public.invoices where property_id = p_property and kind <> 'daily' and status in ('issued','partial')),
      'monthly_overdue', (select coalesce(sum(total - paid), 0) from public.invoices where property_id = p_property and kind <> 'daily'
                          and status in ('issued','partial') and due_date < today),
      'overdue_bills', (select count(*) from public.invoices where property_id = p_property and kind <> 'daily' and status in ('issued','partial') and due_date < today),
      'daily', (select coalesce(sum(b.outstanding), 0) from public.reservation_balances b join public.reservations r on r.id = b.reservation_id
                where b.property_id = p_property and r.status in ('checked_in','checked_out') and b.outstanding > 0)),
    'unconfirmed_import', jsonb_build_object(
      'bills', (select count(*) from public.invoices where property_id = p_property and source = 'import' and status = 'draft'),
      'total', (select coalesce(sum(total), 0) from public.invoices where property_id = p_property and source = 'import' and status = 'draft')),
    'drafts', (select count(*) from public.invoices where property_id = p_property and source = 'hostflow' and status = 'draft'),
    'deposits_held', (select coalesce(sum(delta), 0) from public.deposit_ledger where property_id = p_property),
    'todo', jsonb_build_object(
      'slips', (select count(*) from public.payment_slips where property_id = p_property and status = 'pending'),
      'checkins', (select count(*) from public.checkin_submissions where property_id = p_property and status = 'submitted'),
      'tm30_overdue', (select count(*) from public.tm30_status where property_id = p_property and status = 'overdue'),
      'leases_ending', (select count(*) from public.leases where property_id = p_property and status in ('active','notice')
                        and coalesce(move_out_date, end_date) between today and today + 30)),
    'occupancy_pct', fm->'stays'->'occupancy_pct'
  ) into res;
  return res;
end $$;

-- Twelve months for the financial report (income earned, expenses, cash received).
create or replace function public.finance_year(p_property uuid, p_year int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m int; o jsonb; out jsonb := '[]'::jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_year not between 2020 and 2100 then raise exception 'invalid date' using errcode = 'P0001'; end if;
  for m in 1..12 loop
    o := public.building_overview(p_property, make_date(p_year, m, 1));
    out := out || jsonb_build_array(jsonb_build_object('month', o->>'month', 'income', o->'income', 'expenses', o->'expenses', 'cash_in', o->'cash_in'));
  end loop;
  return out;
end $$;

-- ---------------------------------------------------------------------
-- RLS / privileges
-- ---------------------------------------------------------------------
alter table public.import_jobs enable row level security;
alter table public.import_jobs force row level security;
alter table public.import_rows enable row level security;
alter table public.import_rows force row level security;
create policy ij_read on public.import_jobs for select to authenticated using (private.is_owner(property_id));
create policy ir_read on public.import_rows for select to authenticated using (private.is_owner(property_id));
revoke insert, update, delete on public.import_jobs, public.import_rows from authenticated, anon;
create trigger audit_import_jobs after insert or update or delete on public.import_jobs for each row execute function private.audit_row();

revoke all on function private.import_check(uuid, text, jsonb, text[]) from public, anon;
do $$
declare f text;
begin
  foreach f in array array['public.import_stage(uuid, text, text, jsonb, jsonb)','public.import_reconcile(uuid)',
    'public.import_commit(uuid)','public.import_discard(uuid)','public.building_overview(uuid, date)','public.finance_year(uuid, int)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ===== 20261222000012_phase2b.sql =====
-- =====================================================================
-- HostFlow · Phase 2B: billing rules per room / per lease, contract terms and documents,
-- signed contract files, data reconciliation, Excel import (bill history + opening meters),
-- late-fee suggestions and deposit deduction presets.
--
-- Safety rules kept from earlier phases:
--   * nothing here charges a late fee or deducts a deposit by itself (owner confirms every step)
--   * old bills from Excel go to legacy_bills: they are NEVER receivables or income
--   * opening meter readings never create a bill; months before monthly_billing_from cannot be billed
--   * every change is audited; files are encrypted inside the database
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Billing rules: building default -> room -> lease (the most specific wins)
-- ---------------------------------------------------------------------
alter table public.properties
  add column water_mode_default   text not null default 'flat' check (water_mode_default in ('flat','metered','per_person','none')),
  add column water_per_person     numeric(12,2) check (water_per_person is null or water_per_person >= 0),
  add column prorate_mode         text not null default 'days' check (prorate_mode in ('days','daily_rate','none')),
  add column prorate_daily_rate   numeric(12,2) check (prorate_daily_rate is null or prorate_daily_rate >= 0),
  -- water / common fee in a part month: full, half (what the Excel file did), by days, or not charged
  add column partial_month_fees   text not null default 'full' check (partial_month_fees in ('full','half','days','none')),
  -- first month HostFlow may bill monthly tenants (months before it were billed in the old system)
  add column monthly_billing_from date check (monthly_billing_from is null or extract(day from monthly_billing_from) = 1),
  -- late fee: off, or "suggest" (shows a suggested amount; the owner adds it by hand). There is no automatic mode yet.
  add column late_fee_mode        text not null default 'off' check (late_fee_mode in ('off','suggest')),
  add column late_fee_per_day     numeric(12,2) check (late_fee_per_day is null or late_fee_per_day >= 0),
  add column late_fee_grace_days  int not null default 0 check (late_fee_grace_days between 0 and 60),
  add column late_fee_max         numeric(12,2) check (late_fee_max is null or late_fee_max >= 0),
  -- contract template values (printed on the lease contract)
  add column contract_landlord_name    text,
  add column contract_landlord_address text,
  add column contract_place            text,
  add column contract_term_months      int not null default 3 check (contract_term_months between 1 and 60),
  add column contract_notice_days      int not null default 30 check (contract_notice_days between 0 and 365),
  add column utility_notice_day        int check (utility_notice_day is null or utility_notice_day between 1 and 31),
  -- only a warning on the move-out screen; nothing is forfeited automatically
  add column early_exit_forfeit        boolean not null default true;

alter table public.rooms
  add column water_mode          text check (water_mode is null or water_mode in ('flat','metered','per_person','none')),
  add column water_flat          numeric(12,2) check (water_flat is null or water_flat >= 0),
  add column water_per_person    numeric(12,2) check (water_per_person is null or water_per_person >= 0),
  add column electric_unit_price numeric(12,2) check (electric_unit_price is null or electric_unit_price >= 0),
  add column common_fee          numeric(12,2) check (common_fee is null or common_fee >= 0),
  add column due_day             int check (due_day is null or due_day between 1 and 28),
  add column prorate_mode        text check (prorate_mode is null or prorate_mode in ('days','daily_rate','none')),
  add column prorate_daily_rate  numeric(12,2) check (prorate_daily_rate is null or prorate_daily_rate >= 0);

alter table public.leases drop constraint if exists leases_water_mode_check;
alter table public.leases alter column water_mode drop not null, alter column water_mode drop default;
alter table public.leases
  add constraint leases_water_mode_check check (water_mode is null or water_mode in ('flat','metered','per_person','none')),
  add column water_per_person   numeric(12,2) check (water_per_person is null or water_per_person >= 0),
  add column prorate_mode       text check (prorate_mode is null or prorate_mode in ('days','daily_rate','none')),
  add column prorate_daily_rate numeric(12,2) check (prorate_daily_rate is null or prorate_daily_rate >= 0),
  add column occupants          int check (occupants is null or occupants between 1 and 20),
  -- fields still waiting for the owner to confirm (shown as "รอยืนยัน" instead of a value)
  add column pending_fields     text[] not null default '{}';

-- Leases imported from the old web system used a placeholder start date and no deposit: mark them pending.
update public.leases set pending_fields = array['start_date','deposit_amount','deposit_received','occupants']
 where note = 'นำเข้าจากระบบเดิม' and pending_fields = '{}';

-- Effective rules for one lease, with where each value came from.
create or replace function private.lease_rules(p_lease uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'water_mode',          coalesce(l.water_mode, r.water_mode, p.water_mode_default),
    'water_mode_src',      case when l.water_mode is not null then 'lease' when r.water_mode is not null then 'room' else 'property' end,
    'water_flat',          coalesce(l.water_flat, r.water_flat, p.water_flat_fee),
    'water_per_person',    coalesce(l.water_per_person, r.water_per_person, p.water_per_person),
    'water_unit_price',    coalesce(l.water_unit_price, p.water_unit_price),
    'electric_unit_price', coalesce(l.electric_unit_price, r.electric_unit_price, p.electric_unit_price),
    'electric_src',        case when l.electric_unit_price is not null then 'lease' when r.electric_unit_price is not null then 'room' else 'property' end,
    'common_fee',          coalesce(l.common_fee, r.common_fee, p.common_fee),
    'common_src',          case when l.common_fee is not null then 'lease' when r.common_fee is not null then 'room' else 'property' end,
    'prorate_mode',        coalesce(l.prorate_mode, case when not l.prorate then 'none' end, r.prorate_mode, p.prorate_mode),
    'prorate_src',         case when l.prorate_mode is not null or not l.prorate then 'lease' when r.prorate_mode is not null then 'room' else 'property' end,
    'prorate_daily_rate',  coalesce(l.prorate_daily_rate, r.prorate_daily_rate, p.prorate_daily_rate),
    'partial_month_fees',  p.partial_month_fees,
    'due_day',             l.due_day,
    'occupants',           l.occupants)
  from public.leases l join public.rooms r on r.id = l.room_id join public.properties p on p.id = l.property_id
  where l.id = p_lease
$$;

create or replace function public.lease_rules(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pid uuid;
begin
  select property_id into pid from public.leases where id = p_lease;
  if pid is null then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(pid, 'guests') or private.can(pid, 'finance_view')) then raise exception 'forbidden' using errcode = '42501'; end if;
  return private.lease_rules(p_lease);
end $$;

-- Bill lines, now using the effective rules (per-person water, daily-rate part months, part-month fees).
create or replace function private.bill_lines_for(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  i record; l record; ru jsonb; m0 date; m1 date; days int; from_d date; to_d date; used int; rent numeric; rate numeric;
  k text; mid uuid; c_id uuid; c_val numeric; c_type text; prev numeric; price numeric; base numeric; fee numeric;
  factor numeric := 1; partial boolean; wmode text; pmode text; warn text[] := '{}'; occ int; fees text;
begin
  select * into i from public.invoices where id = p_invoice;
  select * into l from public.leases where id = i.lease_id;
  ru := private.lease_rules(l.id);
  delete from public.invoice_lines where invoice_id = i.id;
  m0 := i.period_month; m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  from_d := greatest(m0, l.start_date);
  -- an active lease keeps being billed after its contract end date (month to month) until a move-out is recorded
  to_d := least(m1, coalesce(l.move_out_date, m1));
  used := greatest(0, to_d - from_d);
  partial := used < days;
  pmode := ru->>'prorate_mode';
  wmode := ru->>'water_mode';
  fees := ru->>'partial_month_fees';

  -- rent
  if partial and pmode = 'daily_rate' then
    rate := (ru->>'prorate_daily_rate')::numeric;
    if rate is null then
      warn := warn || 'ยังไม่ได้ตั้งค่าเช่ารายวันสำหรับเศษเดือน (คิดตามสัดส่วนวันแทน)'::text;
      pmode := 'days';
    else
      rent := least(l.monthly_rent, round(rate * used, 2));
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || ' วัน × ' || rate || ' · Rent ' || used || ' days', used, rate, rent);
    end if;
  end if;
  if not (partial and pmode = 'daily_rate') then
    if partial and pmode = 'days' then
      rent := round(l.monthly_rent * used / days, 2);
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || '/' || days || ' วัน · Rent', 1, rent, rent);
    else
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า · Rent', 1, l.monthly_rent, l.monthly_rent);
    end if;
  end if;

  -- metered electricity (and water when metered)
  foreach k in array array['electric','water'] loop
    if k = 'water' and wmode <> 'metered' then continue; end if;
    price := case k when 'electric' then (ru->>'electric_unit_price')::numeric else (ru->>'water_unit_price')::numeric end;
    select id into mid from public.meters where room_id = l.room_id and kind = k and active;
    c_id := null; c_val := null;
    c_type := case when l.move_out_date is not null and l.move_out_date < m1 then 'move_out' else 'regular' end;
    if mid is not null then
      select r.id, r.reading into c_id, c_val from public.meter_readings_current r
       where r.meter_id = mid and r.period_month = m0 and r.read_type = c_type;
    end if;
    if c_id is null then
      warn := warn || (case k when 'electric' then 'ไม่มีเลขมิเตอร์ไฟ' else 'ไม่มีเลขมิเตอร์น้ำ' end);
      continue;
    end if;
    prev := private.prev_reading(mid, m0, c_type);
    if prev is null then warn := warn || ('ไม่มีเลขมิเตอร์ก่อนหน้า (' || k || ')'); continue; end if;
    if price is null then warn := warn || ('ยังไม่ได้ตั้งราคาต่อหน่วย (' || k || ')'); continue; end if;
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount,
                                     meter_reading_id, prev_reading, curr_reading)
    values (i.property_id, i.id, case k when 'electric' then 2 else 3 end, k,
            case k when 'electric' then 'ค่าไฟฟ้า · Electricity' else 'ค่าน้ำ · Water' end,
            c_val - prev, price, round((c_val - prev) * price, 2), c_id, prev, c_val);
  end loop;

  -- part-month factor for fixed fees
  if partial then
    factor := case fees when 'full' then 1 when 'half' then 0.5 when 'days' then used::numeric / days else 0 end;
  end if;

  if wmode = 'flat' then
    base := (ru->>'water_flat')::numeric;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำเหมาจ่าย'::text;
    elsif round(base * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ (เหมาจ่าย) · Water (flat)' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              1, round(base * factor, 2), round(base * factor, 2));
    end if;
  elsif wmode = 'per_person' then
    base := (ru->>'water_per_person')::numeric; occ := (ru->>'occupants')::int;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำต่อคน'::text;
    elsif occ is null then warn := warn || 'ยังไม่ระบุจำนวนผู้พัก (ค่าน้ำต่อคน)'::text;
    elsif round(base * occ * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ ' || occ || ' คน · Water (' || occ || ' persons)' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              occ, round(base * factor, 2), round(base * occ * factor, 2));
    end if;
  end if;

  fee := (ru->>'common_fee')::numeric;
  if fee is not null and round(fee * factor, 2) > 0 then
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
    values (i.property_id, i.id, 4, 'common',
            'ค่าส่วนกลาง · Common fee' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
            1, round(fee * factor, 2), round(fee * factor, 2));
  end if;
  update public.invoices set needs_review = nullif(array_to_string(warn, ', '), '') where id = i.id;
end $$;

-- Billing start guard: months already billed in the old system cannot be billed again here.
create or replace function public.generate_bills(p_property uuid, p_month date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; l record; iid uuid; made int := 0; skipped int := 0; review int := 0; bf date;
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  select monthly_billing_from into bf from public.properties where id = p_property;
  if bf is not null and m0 < bf then
    raise exception 'months before % were billed in the old system; HostFlow does not bill them again', to_char(bf, 'YYYY-MM')
      using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  for l in select * from public.leases
           where property_id = p_property and status in ('active','notice','ended')
             and start_date < m1 and coalesce(move_out_date, m1) > m0
           order by lease_no
  loop
    if exists (select 1 from public.invoices where lease_id = l.id and period_month = m0 and kind = 'monthly' and status <> 'void') then
      skipped := skipped + 1; continue;
    end if;
    insert into public.invoices(property_id, lease_id, kind, period_month)
    values (p_property, l.id, 'monthly', m0) returning id into iid;
    perform private.bill_lines_for(iid);
    made := made + 1;
    if (select needs_review from public.invoices where id = iid) is not null then review := review + 1; end if;
  end loop;
  perform private.audit(p_property, 'generate_bills', 'invoices', to_char(m0, 'YYYY-MM'), null,
    jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review));
  return jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review);
end $$;

-- Create lease: water mode and due day now follow the room / building unless the lease sets them.
create or replace function public.create_lease(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  room uuid := private.try_uuid(p->>'room_id');
  rm record; lid uuid; gid uuid; yr int; seq int; t jsonb := p->'tenant'; c jsonb; m0 date; mid uuid; v numeric; k text;
  sd date; ed date; rent numeric; dep numeric;
begin
  if not (private.can(p_property, 'guests') and private.can(p_property, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  select * into rm from public.rooms where id = room and property_id = p_property;
  if not found then raise exception 'room not found' using errcode = 'P0002'; end if;
  if rm.rental_mode = 'storage' then raise exception 'this room is not rentable' using errcode = 'P0001'; end if;
  if coalesce(btrim(t->>'full_name'), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  begin sd := (p->>'start_date')::date; ed := nullif(p->>'end_date','')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if sd is null then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if ed is not null and ed <= sd then raise exception 'end date must be after start date' using errcode = 'P0001'; end if;
  rent := private.money_or_null(p->>'monthly_rent');
  if rent is null then raise exception 'rent is required' using errcode = 'P0001'; end if;
  dep := coalesce(private.money_or_null(p->>'deposit_amount'), 0);

  yr := extract(year from sd)::int;
  insert into public.lease_sequences(property_id, year, last_value) values (p_property, yr, 1)
  on conflict (property_id, year) do update set last_value = public.lease_sequences.last_value + 1 returning last_value into seq;

  insert into public.leases(property_id, room_id, lease_no, status, start_date, end_date, monthly_rent, deposit_amount,
      due_day, water_mode, water_flat, water_unit_price, electric_unit_price, common_fee, prorate, note, moved_in_at)
  values (p_property, room, 'L' || yr || '-' || lpad(seq::text, 3, '0'), 'active', sd, ed, rent, dep,
      coalesce(nullif(p->>'due_day','')::int, rm.due_day, (select bill_due_day from public.properties where id = p_property)),
      nullif(p->>'water_mode',''),   -- empty = follow the room / building default
      private.money_or_null(p->>'water_flat'), private.money_or_null(p->>'water_unit_price'),
      private.money_or_null(p->>'electric_unit_price'), private.money_or_null(p->>'common_fee'),
      coalesce((p->>'prorate')::boolean, true), nullif(btrim(p->>'note'), ''),
      case when sd <= private.today_at(p_property) then now() end)
  returning id into lid;

  insert into public.guests(property_id, full_name, nationality, phone)
  values (p_property, btrim(t->>'full_name'), nullif(upper(btrim(t->>'nationality')), ''), nullif(btrim(t->>'phone'), ''))
  returning id into gid;
  insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary) values (p_property, lid, gid, true);
  for c in select * from jsonb_array_elements(coalesce(p->'co_tenants', '[]'::jsonb)) loop
    if coalesce(btrim(c->>'full_name'), '') <> '' then
      insert into public.guests(property_id, full_name, nationality)
      values (p_property, btrim(c->>'full_name'), nullif(upper(btrim(c->>'nationality')), '')) returning id into gid;
      insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary) values (p_property, lid, gid, false);
    end if;
  end loop;

  -- move-in meter readings
  m0 := date_trunc('month', sd)::date;
  foreach k in array array['electric','water'] loop
    v := private.money_or_null(p->'move_in_readings'->>k);
    if v is not null then
      select id into mid from public.meters where room_id = room and kind = k and active;
      if mid is null then
        insert into public.meters(property_id, room_id, kind) values (p_property, room, k) returning id into mid;
      end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading)
      values (p_property, mid, m0, 'move_in', v);
    end if;
  end loop;

  if p ? 'deposit_received' and private.money_or_null(p->'deposit_received'->>'amount') is not null then
    perform public.deposit_receive(lid, p->'deposit_received');
  end if;
  update public.rooms set rental_mode = 'monthly' where id = room and rental_mode = 'daily'
    and not exists (select 1 from public.reservation_rooms rr where rr.room_id = room and rr.active and rr.check_out_date > sd);
  perform private.audit(p_property, 'create_lease', 'leases', lid::text, null,
    jsonb_build_object('room', rm.code, 'start_date', sd, 'end_date', ed, 'monthly_rent', rent, 'deposit_amount', dep));
  return lid;
end $$;

-- Change a lease's own rules / facts. p keys present = changed ('' = back to the room/building default).
-- Confirming a pending field removes it from pending_fields.
create or replace function public.update_lease_rules(p_lease uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare l record; nl record; k text; pend text[];
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(l.property_id, 'guests') and private.can(l.property_id, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if p ? 'water_mode' and nullif(p->>'water_mode','') is not null and p->>'water_mode' not in ('flat','metered','per_person','none') then
    raise exception 'invalid water mode' using errcode = 'P0001'; end if;
  if p ? 'prorate_mode' and nullif(p->>'prorate_mode','') is not null and p->>'prorate_mode' not in ('days','daily_rate','none') then
    raise exception 'invalid prorate mode' using errcode = 'P0001'; end if;
  update public.leases set
    water_mode         = case when p ? 'water_mode' then nullif(p->>'water_mode','') else water_mode end,
    water_flat         = case when p ? 'water_flat' then private.money_or_null(p->>'water_flat') else water_flat end,
    water_per_person   = case when p ? 'water_per_person' then private.money_or_null(p->>'water_per_person') else water_per_person end,
    electric_unit_price= case when p ? 'electric_unit_price' then private.money_or_null(p->>'electric_unit_price') else electric_unit_price end,
    common_fee         = case when p ? 'common_fee' then private.money_or_null(p->>'common_fee') else common_fee end,
    prorate_mode       = case when p ? 'prorate_mode' then nullif(p->>'prorate_mode','') else prorate_mode end,
    prorate            = case when p ? 'prorate_mode' then true else prorate end,
    prorate_daily_rate = case when p ? 'prorate_daily_rate' then private.money_or_null(p->>'prorate_daily_rate') else prorate_daily_rate end,
    occupants          = case when p ? 'occupants' then nullif(p->>'occupants','')::int else occupants end,
    due_day            = case when p ? 'due_day' and nullif(p->>'due_day','') is not null then (p->>'due_day')::int else due_day end
  where id = l.id returning * into nl;
  -- confirmations
  pend := l.pending_fields;
  for k in select jsonb_array_elements_text(coalesce(p->'confirm', '[]'::jsonb)) loop
    pend := array_remove(pend, k);
  end loop;
  if p ? 'occupants' and nl.occupants is not null then pend := array_remove(pend, 'occupants'); end if;
  if pend is distinct from l.pending_fields then update public.leases set pending_fields = pend where id = l.id; end if;
  perform private.audit(l.property_id, 'update_lease_rules', 'leases', l.id::text,
    to_jsonb(l) - 'note', to_jsonb(nl) - 'note' || jsonb_build_object('pending_fields', pend));
exception when invalid_text_representation then raise exception 'invalid number' using errcode = 'P0001';
end $$;

-- Owner-confirmed correction of the lease facts that the import guessed (start date, rent, end date, deposit).
create or replace function public.correct_lease_facts(p_lease uuid, p jsonb, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare l record; nl record; sd date; ed date; pend text[];
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(l.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  if l.status not in ('active','notice') then raise exception 'this lease is not active' using errcode = 'P0001'; end if;
  begin
    sd := case when p ? 'start_date' then (p->>'start_date')::date else l.start_date end;
    ed := case when p ? 'end_date' then nullif(p->>'end_date','')::date else l.end_date end;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if ed is not null and ed <= sd then raise exception 'end date must be after start date' using errcode = 'P0001'; end if;
  if p ? 'start_date' and exists (select 1 from public.invoices where lease_id = l.id and status not in ('draft','void') and period_month < date_trunc('month', sd)) then
    raise exception 'there are issued bills before the new start date; void them first' using errcode = 'P0001'; end if;
  update public.leases set start_date = sd, end_date = ed,
         monthly_rent = case when p ? 'monthly_rent' then coalesce(private.money_or_null(p->>'monthly_rent'), monthly_rent) else monthly_rent end,
         deposit_amount = case when p ? 'deposit_amount' then coalesce(private.money_or_null(p->>'deposit_amount'), deposit_amount) else deposit_amount end
   where id = l.id returning * into nl;
  pend := l.pending_fields;
  if p ? 'start_date' then pend := array_remove(pend, 'start_date'); end if;
  if p ? 'deposit_amount' then pend := array_remove(pend, 'deposit_amount'); end if;
  update public.leases set pending_fields = pend where id = l.id;
  -- the first contract term follows the corrected facts
  update public.lease_terms set start_date = sd, end_date = ed, monthly_rent = nl.monthly_rent, deposit_amount = nl.deposit_amount
   where lease_id = l.id and term_no = (select max(term_no) from public.lease_terms where lease_id = l.id) and kind = 'original';
  perform private.audit(l.property_id, 'correct_lease_facts', 'leases', l.id::text,
    jsonb_build_object('start_date', l.start_date, 'end_date', l.end_date, 'monthly_rent', l.monthly_rent, 'deposit_amount', l.deposit_amount),
    jsonb_build_object('start_date', sd, 'end_date', ed, 'monthly_rent', nl.monthly_rent, 'deposit_amount', nl.deposit_amount, 'reason', p_reason));
end $$;

-- ---------------------------------------------------------------------
-- 2. Contract terms (first contract + each renewal) and signed contract files
-- ---------------------------------------------------------------------
create table public.lease_terms (
  id              uuid primary key default gen_random_uuid(),
  property_id     uuid not null,
  lease_id        uuid not null,
  term_no         int not null,
  kind            text not null check (kind in ('original','renewal')),
  start_date      date not null,
  end_date        date,
  monthly_rent    numeric(12,2) not null check (monthly_rent >= 0),
  deposit_amount  numeric(12,2) not null default 0 check (deposit_amount >= 0),
  signed_on       date,
  note            text,
  created_by      uuid default auth.uid(),
  created_at      timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  check (end_date is null or end_date > start_date),
  unique (lease_id, term_no),
  unique (property_id, id)
);

insert into public.lease_terms(property_id, lease_id, term_no, kind, start_date, end_date, monthly_rent, deposit_amount, created_by, created_at)
select property_id, id, 1, 'original', start_date, end_date, monthly_rent, deposit_amount, created_by, created_at from public.leases;

create or replace function private.lease_first_term()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.lease_terms(property_id, lease_id, term_no, kind, start_date, end_date, monthly_rent, deposit_amount)
  values (new.property_id, new.id, 1, 'original', new.start_date, new.end_date, new.monthly_rent, new.deposit_amount);
  return null;
end $$;
create trigger lease_first_term after insert on public.leases for each row execute function private.lease_first_term();

-- Renew: also records the new term so the renewal contract can be printed and signed.
create or replace function public.renew_lease(p_lease uuid, p_end date, p_rent numeric, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare l record; n int;
begin
  select * into l from public.leases where id = p_lease for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not (private.can(l.property_id, 'guests') and private.can(l.property_id, 'finance_edit')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if l.status not in ('active','notice') then raise exception 'only an active lease can be renewed' using errcode = 'P0001'; end if;
  if p_end is not null and p_end <= greatest(l.start_date, coalesce(l.end_date, l.start_date)) then
    raise exception 'new end date must be after the current one' using errcode = 'P0001'; end if;
  if p_rent is not null then perform private.check_money(p_rent); end if;
  update public.leases set end_date = p_end, monthly_rent = coalesce(p_rent, monthly_rent), status = 'active', move_out_date = null,
         note = coalesce(nullif(btrim(p_note), ''), note)
   where id = l.id;
  select coalesce(max(term_no), 0) + 1 into n from public.lease_terms where lease_id = l.id;
  insert into public.lease_terms(property_id, lease_id, term_no, kind, start_date, end_date, monthly_rent, deposit_amount, note)
  values (l.property_id, l.id, n, 'renewal',
          coalesce(l.end_date + 1, private.today_at(l.property_id)), p_end, coalesce(p_rent, l.monthly_rent), l.deposit_amount,
          nullif(btrim(p_note), ''));
  perform private.audit(l.property_id, 'renew_lease', 'leases', l.id::text,
    jsonb_build_object('end_date', l.end_date, 'monthly_rent', l.monthly_rent),
    jsonb_build_object('end_date', p_end, 'monthly_rent', coalesce(p_rent, l.monthly_rent), 'note', p_note, 'term_no', n));
end $$;

-- Signed contracts: encrypted file in secure_files, readable by the owner or an admin given the "contracts" flag.
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check check (kind in ('slip','id_photo','contract'));
alter table public.secure_files drop constraint if exists secure_files_size_bytes_check;
alter table public.secure_files add constraint secure_files_size_bytes_check
  check (size_bytes between 1 and case when kind = 'contract' then 10485760 else 3145728 end);

create or replace function private.store_file(p_property uuid, p_kind text, p_mime text, p_b64 text, p_purge date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare raw bytea; fid uuid;
begin
  if p_b64 is null or p_b64 = '' then return null; end if;
  begin raw := decode(p_b64, 'base64'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if length(raw) > (case when p_kind = 'contract' then 10485760 else 3145728 end) then raise exception 'file is too large' using errcode = 'P0001'; end if;
  if p_mime not in ('image/jpeg','image/png','image/webp','application/pdf') then raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc, purge_after)
  values (p_property, p_kind, p_mime, length(raw), extensions.digest(raw, 'sha256'),
          extensions.pgp_sym_encrypt_bytea(raw, private.data_key()), p_purge)
  returning id into fid;
  return fid;
end $$;

create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

create table public.lease_files (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  lease_id      uuid not null,
  term_id       uuid,
  file_id       uuid not null,
  label         text not null default 'signed_contract' check (label in ('signed_contract','other')),
  file_name     text,
  uploaded_by   uuid default auth.uid(),
  uploaded_at   timestamptz not null default now(),
  removed_at    timestamptz,
  removed_reason text,
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, term_id) references public.lease_terms(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id),
  check (removed_at is null or length(btrim(coalesce(removed_reason,''))) > 0)
);

create or replace function public.attach_lease_file(p_lease uuid, p_term uuid, p_mime text, p_b64 text, p_file_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; fid uuid; lfid uuid;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'contracts') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_term is not null and not exists (select 1 from public.lease_terms where id = p_term and lease_id = l.id) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  fid := private.store_file(l.property_id, 'contract', p_mime, p_b64, null);
  if fid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.lease_files(property_id, lease_id, term_id, file_id, file_name)
  values (l.property_id, l.id, p_term, fid, left(nullif(btrim(p_file_name), ''), 120)) returning id into lfid;
  perform private.audit(l.property_id, 'attach_lease_file', 'lease_files', lfid::text, null,
    jsonb_build_object('lease', l.lease_no, 'term', p_term));
  return lfid;
end $$;

-- Files are never deleted from here: hidden with a reason (kept for the audit trail).
create or replace function public.remove_lease_file(p_file uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare f record;
begin
  select * into f from public.lease_files where id = p_file for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(f.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.lease_files set removed_at = now(), removed_reason = btrim(p_reason) where id = f.id and removed_at is null;
  perform private.audit(f.property_id, 'remove_lease_file', 'lease_files', f.id::text, null, jsonb_build_object('reason', p_reason));
end $$;

-- Tenant address (needed on the contract): stored encrypted.
alter table public.guests add column address_enc bytea;

create or replace function public.set_tenant_address(p_guest uuid, p_address text)
returns void language plpgsql security definer set search_path = '' as $$
declare g record;
begin
  select * into g from public.guests where id = p_guest;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(g.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(coalesce(p_address, '')) > 400 then raise exception 'address is too long' using errcode = 'P0001'; end if;
  update public.guests set address_enc = case when nullif(btrim(p_address), '') is null then null
         else extensions.pgp_sym_encrypt(btrim(p_address), private.data_key()) end where id = g.id;
  perform private.audit(g.property_id, 'set_tenant_address', 'guests', g.id::text, null, jsonb_build_object('has_address', nullif(btrim(p_address), '') is not null));
end $$;

-- Everything a contract / renewal needs, for one term. Reading the address is logged.
create or replace function public.lease_doc(p_term uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t record; l record; pr record; rm record; g record; addr text; co jsonb;
begin
  select * into t from public.lease_terms where id = p_term;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(t.property_id, 'guests') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into l from public.leases where id = t.lease_id;
  select * into pr from public.properties where id = t.property_id;
  select * into rm from public.rooms where id = l.room_id;
  select gg.* into g from public.lease_occupants o join public.guests gg on gg.id = o.guest_id where o.lease_id = l.id and o.is_primary;
  if g.address_enc is not null then addr := extensions.pgp_sym_decrypt(g.address_enc, private.data_key()); end if;
  select coalesce(jsonb_agg(gg.full_name order by gg.full_name), '[]'::jsonb) into co
    from public.lease_occupants o join public.guests gg on gg.id = o.guest_id where o.lease_id = l.id and not o.is_primary;
  perform private.audit(t.property_id, 'print_lease', 'lease_terms', t.id::text, null, jsonb_build_object('lease', l.lease_no));
  return jsonb_build_object(
    'term', to_jsonb(t), 'lease_no', l.lease_no, 'room', rm.code, 'floor', rm.floor,
    'tenant', jsonb_build_object('full_name', g.full_name, 'address', addr, 'nationality', g.nationality),
    'co_tenants', co, 'rules', private.lease_rules(l.id),
    'property', jsonb_build_object('name', pr.name, 'legal_name', pr.legal_name, 'address', pr.address, 'phone', pr.phone,
       'landlord_name', pr.contract_landlord_name, 'landlord_address', pr.contract_landlord_address,
       'place', pr.contract_place, 'notice_days', pr.contract_notice_days, 'utility_notice_day', pr.utility_notice_day,
       'early_exit_forfeit', pr.early_exit_forfeit, 'house_rules_th', pr.house_rules_th, 'house_rules_en', pr.house_rules_en,
       'late_fee_mode', pr.late_fee_mode, 'late_fee_per_day', pr.late_fee_per_day));
end $$;

-- Deposit refund statement for a lease (what was received, each deduction, what was paid back).
create or replace function public.deposit_doc(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare l record; pr record;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into pr from public.properties where id = l.property_id;
  return jsonb_build_object(
    'lease_no', l.lease_no, 'room', (select code from public.rooms where id = l.room_id),
    'tenant', private.lease_tenant_name(l.id), 'start_date', l.start_date, 'move_out_date', l.move_out_date,
    'deposit_amount', l.deposit_amount, 'status', l.status,
    'property', jsonb_build_object('name', pr.name, 'legal_name', pr.legal_name, 'address', pr.address, 'phone', pr.phone,
       'payee', pr.receipt_payee_name),
    'entries', coalesce((select jsonb_agg(jsonb_build_object('entry', d.entry, 'kind', d.kind, 'delta', d.delta, 'date', d.entry_date,
                 'note', d.note, 'reversed', exists (select 1 from public.deposit_ledger x where x.reverses_id = d.id)) order by d.entry_date, d.created_at)
               from public.deposit_ledger d where d.lease_id = l.id and d.entry <> 'reversal'), '[]'::jsonb),
    'balance', coalesce((select sum(delta) from public.deposit_ledger where lease_id = l.id), 0));
end $$;

-- ---------------------------------------------------------------------
-- 3. Deposit deduction presets (editable list; picking one only fills the form)
-- ---------------------------------------------------------------------
create table public.deposit_deduction_presets (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  name_th      text not null check (length(btrim(name_th)) between 1 and 80),
  name_en      text,
  amount       numeric(12,2) not null check (amount >= 0),
  active       boolean not null default true,
  sort         int not null default 0,
  created_at   timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4. Late fee suggestions (nothing is charged here)
-- ---------------------------------------------------------------------
create or replace function public.late_fee_suggestions(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pr record; today date;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into pr from public.properties where id = p_property;
  today := private.today_at(p_property);
  if pr.late_fee_mode <> 'suggest' or pr.late_fee_per_day is null then
    return jsonb_build_object('mode', pr.late_fee_mode, 'rows', '[]'::jsonb);
  end if;
  return jsonb_build_object('mode', pr.late_fee_mode, 'per_day', pr.late_fee_per_day, 'grace', pr.late_fee_grace_days, 'max', pr.late_fee_max,
    'rows', coalesce((select jsonb_agg(x order by x->>'due_date') from (
      select jsonb_build_object('invoice_id', b.invoice_id, 'invoice_no', b.invoice_no, 'lease_id', b.lease_id,
        'room', (select r.code from public.leases l join public.rooms r on r.id = l.room_id where l.id = b.lease_id),
        'due_date', b.due_date, 'balance', b.balance,
        'days_late', today - b.due_date - pr.late_fee_grace_days,
        'suggested', case when pr.late_fee_max is null then (today - b.due_date - pr.late_fee_grace_days) * pr.late_fee_per_day
                          else least(pr.late_fee_max, (today - b.due_date - pr.late_fee_grace_days) * pr.late_fee_per_day) end) x
      from public.invoice_balances b
      where b.property_id = p_property and b.kind = 'monthly' and b.status in ('issued','partial') and b.source = 'hostflow'
        and b.balance > 0 and today - b.due_date - pr.late_fee_grace_days > 0) s), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 5. Old bills from Excel: history only, never income or receivables
-- ---------------------------------------------------------------------
create table public.legacy_bills (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  room_code        text not null,
  period_month     date not null check (extract(day from period_month) = 1),
  rent             numeric(12,2),
  water            numeric(12,2),
  electric_prev    numeric(12,2),
  electric_curr    numeric(12,2),
  electric_amount  numeric(12,2),
  common_fee       numeric(12,2),
  total            numeric(12,2),
  occupied         boolean not null default true,
  legacy_note      text,
  status           text not null default 'unverified' check (status in ('unverified','confirmed_paid','confirmed_unpaid','ignored')),
  status_note      text,
  status_by        uuid,
  status_at        timestamptz,
  import_job_id    uuid,
  file_name        text,
  created_at       timestamptz not null default now(),
  foreign key (property_id, import_job_id) references public.import_jobs(property_id, id),
  unique (property_id, room_code, period_month)
);

create or replace function public.legacy_bill_set_status(p_bill uuid, p_status text, p_note text)
returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.legacy_bills where id = p_bill for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(b.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_status not in ('unverified','confirmed_paid','confirmed_unpaid','ignored') then raise exception 'invalid status' using errcode = 'P0001'; end if;
  if p_status in ('confirmed_paid','confirmed_unpaid') and length(btrim(coalesce(p_note, ''))) = 0 then
    raise exception 'please say what the evidence is' using errcode = 'P0001'; end if;
  update public.legacy_bills set status = p_status, status_note = nullif(btrim(p_note), ''), status_by = auth.uid(), status_at = now() where id = b.id;
  perform private.audit(b.property_id, 'legacy_bill_status', 'legacy_bills', b.id::text,
    jsonb_build_object('status', b.status), jsonb_build_object('status', p_status, 'note', p_note));
end $$;

-- Meter readings carried over from the old system are marked so they never look like HostFlow bills.
alter table public.meter_readings add column source text not null default 'hostflow' check (source in ('hostflow','opening_import'));
create or replace view public.meter_readings_current with (security_invoker = true) as
  select r.* from public.meter_readings r
  where not exists (select 1 from public.meter_readings s where s.supersedes_id = r.id);

-- ---------------------------------------------------------------------
-- 6. Reconciliation evidence (what each source says per room) and owner decisions
-- ---------------------------------------------------------------------
create table public.recon_evidence (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  room_code     text not null,
  source        text not null check (source in ('excel','contract')),
  ref           text not null,                  -- file name (no path)
  as_of         date,                           -- Excel month, or contract start date
  data          jsonb not null,                 -- {tenant_name, monthly_rent, start_date, end_date, deposit_amount, ...}
  import_job_id uuid,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  foreign key (property_id, import_job_id) references public.import_jobs(property_id, id),
  unique (property_id, room_code, source, ref)
);

create table public.recon_decisions (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  room_code    text not null,
  field        text not null check (field in ('tenant','monthly_rent','start_date','end_date','occupants','deposit_amount',
                                                'deposit_received','meter','room_status','other')),
  choice       text not null check (choice in ('hostflow','excel','contract','custom','later')),
  value        text,
  note         text,
  applied_at   timestamptz,
  decided_by   uuid default auth.uid(),
  decided_at   timestamptz not null default now()
);
create index on public.recon_decisions (property_id, room_code, field, decided_at desc);

-- Owner saves contract facts as evidence (e.g. typed from a signed contract). Not a change to the lease.
create or replace function public.recon_add_evidence(p_property uuid, p_room text, p_source text, p_ref text, p_as_of date, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare eid uuid;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_source not in ('excel','contract') then raise exception 'invalid source' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = btrim(p_room)) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  insert into public.recon_evidence(property_id, room_code, source, ref, as_of, data)
  values (p_property, btrim(p_room), p_source, left(btrim(p_ref), 200), p_as_of, coalesce(p_data, '{}'::jsonb))
  on conflict (property_id, room_code, source, ref) do update set as_of = excluded.as_of, data = excluded.data
  returning id into eid;
  perform private.audit(p_property, 'recon_evidence', 'recon_evidence', eid::text, null,
    jsonb_build_object('room', p_room, 'source', p_source, 'ref', p_ref));
  return eid;
end $$;

-- One row per room: HostFlow now + what Excel / contracts say + decisions. The app works out the differences.
create or replace function public.reconciliation(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(row order by sort_key) from (
    select r.sort_order * 10000 + coalesce(nullif(regexp_replace(r.code, '\D', '', 'g'), '')::int, 0) as sort_key,
      jsonb_build_object(
        'room', r.code, 'room_id', r.id, 'floor', r.floor, 'rental_mode', r.rental_mode, 'room_status', r.status, 'room_rent', r.monthly_rent,
        'lease', (select jsonb_build_object('id', l.id, 'lease_no', l.lease_no, 'status', l.status, 'tenant_name', private.lease_tenant_name(l.id),
                    'monthly_rent', l.monthly_rent, 'start_date', l.start_date, 'end_date', l.end_date, 'occupants', l.occupants,
                    'people', (select count(*) from public.lease_occupants o where o.lease_id = l.id),
                    'deposit_amount', l.deposit_amount,
                    'deposit_received', (select coalesce(sum(d.delta) filter (where d.entry = 'received'), 0) from public.deposit_ledger d
                                          where d.lease_id = l.id and d.kind = 'security'),
                    'pending', to_jsonb(l.pending_fields))
                  from public.leases l where l.room_id = r.id and l.status in ('active','notice') order by l.start_date desc limit 1),
        'meter', (select jsonb_build_object('reading', mr.reading, 'month', mr.period_month, 'source', mr.source)
                  from public.meters m join public.meter_readings_current mr on mr.meter_id = m.id
                  where m.room_id = r.id and m.kind = 'electric' and m.active
                  order by private.read_order(mr.period_month, mr.read_type) desc limit 1),
        'excel', (select jsonb_build_object('ref', e.ref, 'as_of', e.as_of) || e.data from public.recon_evidence e
                  where e.property_id = r.property_id and e.room_code = r.code and e.source = 'excel' order by e.as_of desc nulls last limit 1),
        'contracts', coalesce((select jsonb_agg(jsonb_build_object('ref', e.ref, 'as_of', e.as_of) || e.data order by e.as_of desc nulls last)
                  from public.recon_evidence e where e.property_id = r.property_id and e.room_code = r.code and e.source = 'contract'), '[]'::jsonb),
        'decisions', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'field', d.field, 'choice', d.choice, 'value', d.value,
                    'note', d.note, 'applied_at', d.applied_at, 'decided_at', d.decided_at) order by d.decided_at desc)
                  from public.recon_decisions d where d.property_id = r.property_id and d.room_code = r.code), '[]'::jsonb)
      ) as row
    from public.rooms r where r.property_id = p_property) x), '[]'::jsonb);
end $$;

-- Owner decision for one field of one room. Recording a decision changes nothing else.
create or replace function public.recon_decide(p_property uuid, p_room text, p_field text, p_choice text, p_value text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare did uuid;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = btrim(p_room)) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  insert into public.recon_decisions(property_id, room_code, field, choice, value, note)
  values (p_property, btrim(p_room), p_field, p_choice, nullif(btrim(p_value), ''), nullif(btrim(p_note), '')) returning id into did;
  perform private.audit(p_property, 'recon_decide', 'recon_decisions', did::text, null,
    jsonb_build_object('room', p_room, 'field', p_field, 'choice', p_choice, 'value', p_value));
  return did;
end $$;

-- Apply a decision to the active lease. Only simple facts are applied here; a different tenant or a
-- deposit payment is done on its own screen (move-out / new lease / deposit) so each has its own record.
create or replace function public.recon_apply(p_decision uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare d record; lid uuid;
begin
  select * into d from public.recon_decisions where id = p_decision for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if d.applied_at is not null then raise exception 'already applied' using errcode = 'P0001'; end if;
  if d.choice = 'later' then raise exception 'nothing to apply' using errcode = 'P0001'; end if;
  if d.field not in ('monthly_rent','start_date','end_date','occupants','deposit_amount') then
    raise exception 'this item is changed on its own screen' using errcode = 'P0001'; end if;
  select l.id into lid from public.leases l join public.rooms r on r.id = l.room_id
   where r.property_id = d.property_id and r.code = d.room_code and l.status in ('active','notice') order by l.start_date desc limit 1;
  if lid is null then raise exception 'no active lease in this room' using errcode = 'P0001'; end if;
  if d.choice <> 'hostflow' then
    if d.value is null and d.field <> 'end_date' then raise exception 'no value to apply' using errcode = 'P0001'; end if;
    if d.field = 'occupants' then
      perform public.update_lease_rules(lid, jsonb_build_object('occupants', d.value));
    else
      perform public.correct_lease_facts(lid, jsonb_build_object(d.field, coalesce(d.value, '')),
        'ตรวจทานข้อมูล: ' || d.choice || coalesce(' · ' || d.note, ''));
    end if;
  else
    -- keep what HostFlow has: just confirm it
    perform public.update_lease_rules(lid, jsonb_build_object('confirm', jsonb_build_array(d.field)));
  end if;
  update public.recon_decisions set applied_at = now() where id = d.id;
end $$;

-- ---------------------------------------------------------------------
-- 7. Excel import (monthly workbook): history + reconciliation evidence + optional opening meters
--    row data: {month, room, floor?, tenant_name?, rent?, water?, e_prev?, e_curr?, e_amount?, common?, total?, note?, file}
--    job.expected: {opening_meters: bool, opening_month: 'YYYY-MM-01', billing_from: 'YYYY-MM-01', recon: bool}
-- ---------------------------------------------------------------------
alter table public.import_jobs drop constraint if exists import_jobs_source_check;
alter table public.import_jobs add constraint import_jobs_source_check
  check (source in ('rooms','tenants','bookings','bills','excel_month'));

create or replace function private.excel_row_check(p_property uuid, d jsonb, p_seen text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k text; m date; n numeric; parts numeric; msg text[] := '{}';
begin
  begin m := (d->>'month')::date; exception when others then m := null; end;
  if m is null then return jsonb_build_object('action','error','message','ไม่รู้ว่าเป็นไฟล์ของเดือนไหน'); end if;
  k := btrim(coalesce(d->>'room','')) || '|' || to_char(m, 'YYYY-MM');
  if btrim(coalesce(d->>'room','')) = '' then return jsonb_build_object('action','error','message','ไม่มีเลขห้อง'); end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = btrim(d->>'room')) then
    return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง ' || (d->>'room') || ' ใน HostFlow'); end if;
  if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','ห้องเดียวกันเดือนเดียวกันซ้ำในไฟล์ที่เลือก'); end if;
  begin
    perform nullif(d->>'rent','')::numeric, nullif(d->>'water','')::numeric, nullif(d->>'e_prev','')::numeric,
            nullif(d->>'e_curr','')::numeric, nullif(d->>'e_amount','')::numeric, nullif(d->>'common','')::numeric, nullif(d->>'total','')::numeric;
  exception when others then return jsonb_build_object('action','error','key',k,'message','มีช่องที่ไม่ใช่ตัวเลข'); end;
  if nullif(d->>'e_curr','')::numeric < nullif(d->>'e_prev','')::numeric then
    msg := msg || 'เลขมิเตอร์ครั้งนี้น้อยกว่าครั้งก่อน'::text; end if;
  n := nullif(d->>'total','')::numeric;
  parts := coalesce(nullif(d->>'rent','')::numeric,0) + coalesce(nullif(d->>'water','')::numeric,0)
         + coalesce(nullif(d->>'e_amount','')::numeric,0) + coalesce(nullif(d->>'common','')::numeric,0);
  if n is not null and abs(n - parts) > 0.005 then msg := msg || ('ยอดรวมในไฟล์ ' || n || ' ไม่เท่ากับผลรวมรายการ ' || parts)::text; end if;
  if n is null and parts > 0 and coalesce(btrim(d->>'tenant_name'),'') = '' then msg := msg || 'มีค่าเช่าแต่ไม่มีชื่อผู้เช่าและไม่มียอดรวม'::text; end if;
  if exists (select 1 from public.legacy_bills where property_id = p_property and room_code = btrim(d->>'room') and period_month = m) then
    return jsonb_build_object('action','skip_duplicate','key',k,'message','มีประวัติบิลห้องนี้เดือนนี้แล้ว (นำเข้าไปก่อนหน้า)'); end if;
  return jsonb_build_object('action','create','key',k,'message', nullif(array_to_string(msg, ' · '), ''));
end $$;

-- Keep the Phase 2A checks as they are; route Excel rows to their own check.
alter function private.import_check(uuid, text, jsonb, text[]) rename to import_check_2a;
create or replace function private.import_check(p_property uuid, p_source text, d jsonb, p_seen text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_source = 'excel_month' then return private.excel_row_check(p_property, d, p_seen); end if;
  return private.import_check_2a(p_property, p_source, d, p_seen);
end $$;

-- Reconcile summary now also knows Excel totals, months and opening-meter plans.
create or replace function public.import_reconcile(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; s jsonb;
begin
  select * into j from public.import_jobs where id = p_job;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_build_object(
    'rows', count(*),
    'create', count(*) filter (where action = 'create'),
    'update', count(*) filter (where action = 'update'),
    'skip_duplicate', count(*) filter (where action = 'skip_duplicate'),
    'error', count(*) filter (where action = 'error'),
    'warnings', count(*) filter (where action = 'create' and message is not null),
    'file_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'excel_month' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end), 0),
    'create_total', coalesce(sum(case j.source when 'bills' then nullif(data->>'total','')::numeric
                                            when 'excel_month' then nullif(data->>'total','')::numeric
                                            when 'tenants' then nullif(data->>'monthly_rent','')::numeric
                                            when 'bookings' then nullif(data->>'gross_amount','')::numeric
                                            else nullif(data->>'monthly_rent','')::numeric end) filter (where action in ('create','update')), 0),
    'expected_rows', nullif(j.expected->>'rows','')::int,
    'expected_total', nullif(j.expected->>'total','')::numeric,
    'by_mode', case when j.source = 'rooms' then (select jsonb_object_agg(m, n) from (select coalesce(nullif(data->>'rental_mode',''),'monthly') m, count(*) n
                    from public.import_rows where job_id = j.id group by 1) x) end,
    'by_month', case when j.source = 'excel_month' then (select jsonb_object_agg(m, jsonb_build_object('rows', n, 'total', t)) from (
                    select left(data->>'month', 7) m, count(*) n, coalesce(sum(nullif(data->>'total','')::numeric), 0) t
                    from public.import_rows where job_id = j.id group by 1) x) end,
    'deposit_total', case when j.source = 'tenants' then coalesce(sum(nullif(data->>'deposit_amount','')::numeric), 0) end,
    'legacy_status', case when j.source = 'bills' then (select jsonb_object_agg(st, n) from (select coalesce(nullif(data->>'legacy_status',''),'-') st, count(*) n
                    from public.import_rows where job_id = j.id group by 1) x) end)
  into s from public.import_rows where job_id = j.id;
  s := s || jsonb_build_object(
    'rows_match', case when s->>'expected_rows' is null then null else (s->>'rows')::int = (s->>'expected_rows')::int end,
    'total_match', case when s->>'expected_total' is null then null else (s->>'file_total')::numeric = (s->>'expected_total')::numeric end);
  update public.import_jobs set summary = s where id = j.id;
  return s;
end $$;

-- Writes one Excel row: history (no names), evidence for the newest month, and the opening meter reading if asked.
create or replace function private.excel_row_commit(j record, r record)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d jsonb := r.data; m date := (d->>'month')::date; rm record; bid uuid; newest date; om date; mid uuid; v numeric; cur record;
begin
  select * into rm from public.rooms where property_id = j.property_id and code = btrim(d->>'room');
  insert into public.legacy_bills(property_id, room_code, period_month, rent, water, electric_prev, electric_curr, electric_amount,
                                  common_fee, total, occupied, legacy_note, import_job_id, file_name)
  values (j.property_id, rm.code, m, nullif(d->>'rent','')::numeric, nullif(d->>'water','')::numeric,
          nullif(d->>'e_prev','')::numeric, nullif(d->>'e_curr','')::numeric, nullif(d->>'e_amount','')::numeric,
          nullif(d->>'common','')::numeric, nullif(d->>'total','')::numeric,
          coalesce(btrim(d->>'tenant_name'), '') <> '' or nullif(d->>'total','') is not null,
          nullif(btrim(d->>'note'), ''), j.id, left(nullif(d->>'file',''), 200))
  returning id into bid;

  select max((x.data->>'month')::date) into newest from public.import_rows x where x.job_id = j.id and x.action = 'create';
  if m = newest and coalesce((j.expected->>'recon')::boolean, true) then
    delete from public.recon_evidence where property_id = j.property_id and room_code = rm.code and source = 'excel' and as_of <= m;
    insert into public.recon_evidence(property_id, room_code, source, ref, as_of, data, import_job_id)
    values (j.property_id, rm.code, 'excel', left(coalesce(nullif(d->>'file',''), j.file_name), 200), m,
            jsonb_strip_nulls(jsonb_build_object('tenant_name', nullif(btrim(d->>'tenant_name'), ''),
              'monthly_rent', nullif(d->>'rent','')::numeric, 'water', nullif(d->>'water','')::numeric,
              'common_fee', nullif(d->>'common','')::numeric, 'meter_prev', nullif(d->>'e_prev','')::numeric,
              'meter_curr', nullif(d->>'e_curr','')::numeric, 'total', nullif(d->>'total','')::numeric,
              'note', nullif(btrim(d->>'note'), ''))), j.id)
    on conflict (property_id, room_code, source, ref) do update set as_of = excluded.as_of, data = excluded.data, import_job_id = excluded.import_job_id;
  end if;

  if coalesce((j.expected->>'opening_meters')::boolean, false) and m = newest then
    om := date_trunc('month', coalesce(nullif(j.expected->>'opening_month','')::date, m))::date;
    v := nullif(d->>'e_curr','')::numeric;
    if v is not null then
      select id into mid from public.meters where room_id = rm.id and kind = 'electric' and active;
      if mid is null then insert into public.meters(property_id, room_id, kind) values (j.property_id, rm.id, 'electric') returning id into mid; end if;
      select * into cur from public.meter_readings_current where meter_id = mid and period_month = om and read_type = 'regular';
      if not found then
        insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, reason, source)
        values (j.property_id, mid, om, 'regular', v, 'ยกมาจาก Excel: ' || left(coalesce(nullif(d->>'file',''), j.file_name), 120), 'opening_import');
      end if;   -- a reading already in HostFlow for that month is kept as it is (shown as a difference)
    end if;
  end if;
  return bid;
end $$;

-- Phase 2A commit is kept for rooms / tenants / bookings / bills; Excel rows are written here.
alter function public.import_commit(uuid) rename to import_commit_2a;
revoke all on function public.import_commit_2a(uuid) from public, anon, authenticated;
create or replace function public.import_commit(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; r record; c jsonb; seen text[] := '{}'; tid uuid; n int := 0; bf date; res jsonb;
begin
  select * into j from public.import_jobs where id = p_job for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if j.source <> 'excel_month' then
    res := public.import_commit_2a(p_job);
    -- tenants from the old system: facts without proof stay "pending" until the owner confirms them
    if j.source = 'tenants' then
      update public.leases l set pending_fields = array_remove(array['start_date','deposit_amount','deposit_received','occupants'],
               case when nullif(r2.data->>'deposit_received','') is not null then 'deposit_received' end)
        from public.import_rows r2 where r2.job_id = j.id and r2.target_id = l.id;
    end if;
    return res;
  end if;
  if j.status <> 'preview' then raise exception 'this import is already finished' using errcode = 'P0001'; end if;
  for r in select * from public.import_rows where job_id = j.id order by row_no loop
    c := private.import_check(j.property_id, j.source, r.data, seen);
    if c->>'action' is distinct from r.action then
      raise exception 'data changed since preview (row %); make a new preview', r.row_no using errcode = 'P0001'; end if;
    if c->>'key' is not null and c->>'action' <> 'error' then seen := seen || (c->>'key'); end if;
    if r.action <> 'create' then continue; end if;
    tid := private.excel_row_commit(j, r);
    update public.import_rows set target_id = tid where id = r.id;
    n := n + 1;
  end loop;
  -- the first month HostFlow bills (only moves forward, never back)
  if nullif(j.expected->>'billing_from','') is not null then
    bf := date_trunc('month', (j.expected->>'billing_from')::date)::date;
    update public.properties set monthly_billing_from = bf
     where id = j.property_id and (monthly_billing_from is null or monthly_billing_from < bf);
  end if;
  update public.import_jobs set status = 'committed', committed_at = now() where id = j.id;
  perform private.audit(j.property_id, 'import_commit', 'import_jobs', j.id::text, null,
    jsonb_build_object('source', j.source, 'written', n, 'file', j.file_name));
  return jsonb_build_object('written', n);
end $$;

-- Excel rows carry tenant names: once committed, keep only room/month/amounts in import_rows.
create or replace function public.import_forget_names(p_job uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare j record;
begin
  select * into j from public.import_jobs where id = p_job;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.import_rows set data = data - 'tenant_name' - 'address' where job_id = j.id and j.status = 'committed';
end $$;

-- ---------------------------------------------------------------------
-- RLS / privileges
-- ---------------------------------------------------------------------
alter table public.lease_terms enable row level security;               alter table public.lease_terms force row level security;
alter table public.lease_files enable row level security;               alter table public.lease_files force row level security;
alter table public.deposit_deduction_presets enable row level security; alter table public.deposit_deduction_presets force row level security;
alter table public.legacy_bills enable row level security;              alter table public.legacy_bills force row level security;
alter table public.recon_evidence enable row level security;            alter table public.recon_evidence force row level security;
alter table public.recon_decisions enable row level security;           alter table public.recon_decisions force row level security;

create policy lt_read on public.lease_terms for select to authenticated using (private.can(property_id,'guests') or private.can(property_id,'finance_view'));
create policy lf_read on public.lease_files for select to authenticated using (private.can(property_id,'contracts'));
create policy ddp_read on public.deposit_deduction_presets for select to authenticated using (private.can(property_id,'finance_view'));
create policy ddp_write on public.deposit_deduction_presets for all to authenticated
  using (private.can(property_id,'settings')) with check (private.can(property_id,'settings'));
create policy lb_read on public.legacy_bills for select to authenticated using (private.is_owner(property_id));
create policy re_read on public.recon_evidence for select to authenticated using (private.is_owner(property_id));
create policy rd_read on public.recon_decisions for select to authenticated using (private.is_owner(property_id));

revoke insert, update, delete on public.lease_terms, public.lease_files, public.legacy_bills, public.recon_evidence, public.recon_decisions
  from authenticated, anon;
revoke all on public.lease_terms, public.lease_files, public.deposit_deduction_presets, public.legacy_bills,
  public.recon_evidence, public.recon_decisions from anon;

create trigger audit_lease_terms after insert or update or delete on public.lease_terms for each row execute function private.audit_row();
create trigger audit_ddp after insert or update or delete on public.deposit_deduction_presets for each row execute function private.audit_row();
create trigger audit_legacy_bills after insert or update or delete on public.legacy_bills for each row execute function private.audit_row();

revoke all on function private.lease_rules(uuid) from public, anon;
revoke all on function private.import_check_2a(uuid, text, jsonb, text[]) from public, anon;
revoke all on function private.excel_row_check(uuid, jsonb, text[]) from public, anon;
revoke all on function private.excel_row_commit(record, record) from public, anon;
revoke all on function private.lease_first_term() from public, anon;
do $$
declare f text;
begin
  foreach f in array array['public.lease_rules(uuid)','public.update_lease_rules(uuid, jsonb)','public.correct_lease_facts(uuid, jsonb, text)',
    'public.renew_lease(uuid, date, numeric, text)','public.attach_lease_file(uuid, uuid, text, text, text)','public.remove_lease_file(uuid, text)',
    'public.set_tenant_address(uuid, text)','public.lease_doc(uuid)','public.deposit_doc(uuid)','public.late_fee_suggestions(uuid)',
    'public.legacy_bill_set_status(uuid, text, text)','public.recon_add_evidence(uuid, text, text, text, date, jsonb)',
    'public.reconciliation(uuid)','public.recon_decide(uuid, text, text, text, text, text)','public.recon_apply(uuid)',
    'public.import_commit(uuid)','public.import_reconcile(uuid)','public.import_forget_names(uuid)','public.generate_bills(uuid, date)',
    'public.file_get(uuid)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ===== 20261223000013_confirmed_rules.sql =====
-- =====================================================================
-- HostFlow · Phase 2B.1 · rules the owner confirmed (2026-12-19)
--   * Storage rooms are never billed, never counted as vacant or as rent income.
--   * A room cannot become storage while it has a tenant or an upcoming stay.
--   * A monthly bill that charges water per person cannot be issued until the
--     number of occupants is known (nothing is guessed).
--   * rent_roll(): current rent per month, rentable / occupied / vacant / storage rooms.
-- The values themselves (due day 5, water 100 per person) are settings, not code:
-- they are saved per property in Settings.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Storage rooms
-- ---------------------------------------------------------------------
create or replace function private.room_mode_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.rental_mode = 'storage' and old.rental_mode is distinct from 'storage' then
    if exists (select 1 from public.leases where room_id = new.id and status in ('active','notice')) then
      raise exception 'this room has a tenant' using errcode = 'P0001'; end if;
    if exists (select 1 from public.room_occupancies where room_id = new.id and upper(period) > private.today_at(new.property_id)) then
      raise exception 'this room has an upcoming stay' using errcode = 'P0001'; end if;
    new.status := 'inactive';          -- a storage room is not offered for rent
  elsif old.rental_mode = 'storage' and new.rental_mode <> 'storage' and new.status = 'inactive' and old.status = 'inactive' then
    new.status := 'active';            -- back to a rentable room
  end if;
  return new;
end $$;
drop trigger if exists room_mode_guard on public.rooms;
create trigger room_mode_guard before update of rental_mode on public.rooms
  for each row execute function private.room_mode_guard();

-- Monthly bills skip leases in storage rooms (defensive: a storage room cannot get a lease).
create or replace function public.generate_bills(p_property uuid, p_month date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; l record; iid uuid; made int := 0; skipped int := 0; review int := 0; bf date;
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  select monthly_billing_from into bf from public.properties where id = p_property;
  if bf is not null and m0 < bf then
    raise exception 'months before % were billed in the old system; HostFlow does not bill them again', to_char(bf, 'YYYY-MM')
      using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  for l in select ls.* from public.leases ls join public.rooms r on r.id = ls.room_id
           where ls.property_id = p_property and ls.status in ('active','notice','ended')
             and ls.start_date < m1 and coalesce(ls.move_out_date, m1) > m0
             and r.rental_mode <> 'storage'
           order by ls.lease_no
  loop
    if exists (select 1 from public.invoices where lease_id = l.id and period_month = m0 and kind = 'monthly' and status <> 'void') then
      skipped := skipped + 1; continue;
    end if;
    insert into public.invoices(property_id, lease_id, kind, period_month)
    values (p_property, l.id, 'monthly', m0) returning id into iid;
    perform private.bill_lines_for(iid);
    made := made + 1;
    if (select needs_review from public.invoices where id = iid) is not null then review := review + 1; end if;
  end loop;
  perform private.audit(p_property, 'generate_bills', 'invoices', to_char(m0, 'YYYY-MM'), null,
    jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review));
  return jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review);
end $$;

-- ---------------------------------------------------------------------
-- 2. Water per person: no bill goes out with the water left off because the head count is unknown
-- ---------------------------------------------------------------------
create or replace function private.invoice_issue_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status = 'draft' and new.status = 'issued' and new.kind = 'monthly' and new.source = 'hostflow' and new.lease_id is not null
     and (private.lease_rules(new.lease_id)->>'water_mode') = 'per_person'
     and (private.lease_rules(new.lease_id)->>'occupants') is null then
    raise exception 'set the number of occupants first' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists invoice_issue_guard on public.invoices;
create trigger invoice_issue_guard before update of status on public.invoices
  for each row execute function private.invoice_issue_guard();

-- ---------------------------------------------------------------------
-- 3. Rent roll (numbers only): storage rooms are listed apart and never counted
-- ---------------------------------------------------------------------
create or replace function public.rent_roll(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare today date;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  today := private.today_at(p_property);
  return (
    with rentable as (
      select r.id, r.code from public.rooms r
      where r.property_id = p_property and r.rental_mode in ('monthly','flex') and r.status = 'active'),
    cur as (
      select distinct on (l.room_id) l.room_id, l.monthly_rent from public.leases l join rentable x on x.id = l.room_id
      where l.status in ('active','notice') order by l.room_id, l.start_date desc)
    select jsonb_build_object(
      'rentable', (select count(*) from rentable),
      'occupied', (select count(*) from cur),
      'vacant', (select count(*) from rentable) - (select count(*) from cur),
      'monthly_rent_total', (select coalesce(sum(monthly_rent), 0) from cur),
      'storage', coalesce((select jsonb_agg(code order by code) from public.rooms
                           where property_id = p_property and rental_mode = 'storage'), '[]'::jsonb),
      'as_of', today));
end $$;

revoke all on function private.room_mode_guard() from public, anon;
revoke all on function private.invoice_issue_guard() from public, anon;
revoke all on function public.rent_roll(uuid) from public, anon;
grant execute on function public.rent_roll(uuid) to authenticated;

-- ===== 20261224000014_uat_fixes.sql =====
-- =====================================================================
-- HostFlow · UAT round 1 fixes (2026-12-20)
--   1. TM.30: the TDAC / TM.6 number is optional on the check-in form, so a
--      daily guest without it is "ready", not "waiting for guest info"
--      (same rule as monthly tenants already had).
--   2. Deposit: a cleaning / damage charge can be taken from the deposit
--      without a bill. It is kept as other income (category deposit_charge),
--      and deposit_balances shows it as a deduction.
--   3. finance_month: cash received no longer mixes in lease deposits; deposits
--      in / out are shown on their own lines. A bill paid from the deposit is
--      not counted as cash again. Occupancy counts only rooms that take daily
--      stays.
--   4. Bill line wording for one person ("1 person", not "1 persons").
-- Nothing here changes stored money or bills.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TM.30 status: TDAC / TM.6 number not required
-- ---------------------------------------------------------------------
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or g.nationality is null then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA')
union all
select g.property_id, null::uuid, g.id, t.id, l.moved_in_at, (l.moved_in_at + interval '24 hours'),
       case
         when t.confirmed_at is not null then 'reported'
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null or g.nationality is null then 'waiting_info'
         else 'ready'
       end,
       l.id
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

-- ---------------------------------------------------------------------
-- 2. Deposit: charge (cleaning / damage) without a bill
--    p.charge = true  -> income category 'deposit_charge'
--    otherwise        -> 'deposit_forfeit' (unchanged behaviour)
-- ---------------------------------------------------------------------
create or replace function public.deposit_forfeit(p_lease uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; amt numeric; d date; did uuid; k text := coalesce(nullif(p->>'kind',''), 'security'); why text := nullif(btrim(p->>'note'), '');
        cat text := case when coalesce((p->>'charge')::boolean, false) then 'deposit_charge' else 'deposit_forfeit' end;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := coalesce(nullif(p->>'entry_date',''), private.today_at(l.property_id)::text)::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d > private.today_at(l.property_id) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  if (select coalesce(sum(delta), 0) from public.deposit_ledger where lease_id = l.id and kind = k) < amt then
    raise exception 'deposit balance cannot go below zero' using errcode = 'P0001'; end if;
  insert into public.deposit_ledger(property_id, lease_id, kind, entry, delta, entry_date, note)
  values (l.property_id, l.id, k, 'forfeit', -amt, d, why) returning id into did;
  insert into public.transactions(property_id, type, category, amount, occurred_on, note, idempotency_key)
  values (l.property_id, 'income', cat, amt, d, why, gen_random_uuid());
  perform private.audit(l.property_id, 'deposit_forfeit', 'deposit_ledger', did::text, null,
    jsonb_build_object('amount', amt, 'reason', why, 'category', cat));
  return did;
end $$;

-- forfeited / charged money is shown as a deduction (new column at the end)
create or replace view public.deposit_balances with (security_invoker = true) as
  select l.property_id, l.id as lease_id, d.kind, sum(d.delta)::numeric(12,2) as balance,
         sum(d.delta) filter (where d.entry = 'received')::numeric(12,2) as received,
         (-coalesce(sum(d.delta) filter (where d.entry = 'deduct'), 0))::numeric(12,2) as deducted,
         (-coalesce(sum(d.delta) filter (where d.entry = 'refund'), 0))::numeric(12,2) as refunded,
         (-coalesce(sum(d.delta) filter (where d.entry = 'forfeit'), 0))::numeric(12,2) as forfeited
  from public.leases l join public.deposit_ledger d on d.lease_id = l.id
  group by l.property_id, l.id, d.kind;

-- ---------------------------------------------------------------------
-- 3. Monthly money summary
-- ---------------------------------------------------------------------
create or replace function public.finance_month(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; days int; rooms int; res jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  -- only rooms that take daily stays can sell room-nights (monthly and storage rooms are left out)
  select count(*) into rooms from public.rooms
   where property_id = p_property and status = 'active' and rental_mode in ('daily','flex');

  with pay as (
    select p.kind, p.amount,
           (p.lease_id is not null and (p.kind = 'deposit'
              or exists (select 1 from public.deposit_ledger dl where dl.payment_id = p.id and dl.entry = 'refund'))) as is_deposit
      from public.payments p
     where p.property_id = p_property and p.voided_at is null and p.received_on >= m0 and p.received_on < m1
       and not p.deposit_offset   -- a bill paid from the deposit moves no cash
  ), exp as (
    select category, amount from public.transactions
     where property_id = p_property and voided_at is null and type = 'expense' and occurred_on >= m0 and occurred_on < m1
  ), stay as (
    select r.id, r.channel, r.status, r.check_in_date, r.check_out_date, coalesce(r.gross_amount, 0) gross, r.gross_amount is null as no_price,
           r.channel_fee fee, (r.check_out_date - r.check_in_date) as nights_total,
           (least(r.check_out_date, m1) - greatest(r.check_in_date, m0)) as nights_in
      from public.reservations r
     where r.property_id = p_property and r.status not in ('cancelled')
       and r.check_in_date < m1 and r.check_out_date > m0
  ), room_nights as (
    select coalesce(sum(least(rr.check_out_date, m1) - greatest(rr.check_in_date, m0)), 0) n
      from public.reservation_rooms rr join public.reservations r on r.id = rr.reservation_id
     where rr.property_id = p_property and rr.active and r.status in ('confirmed','checked_in','checked_out')
       and rr.check_in_date < m1 and rr.check_out_date > m0
  )
  select jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'cash', jsonb_build_object(
      -- rent, bills and bookings only (no deposits)
      'received', (select coalesce(sum(amount), 0) from pay where kind <> 'refund' and not is_deposit),
      'refunded', (select coalesce(sum(amount), 0) from pay where kind = 'refund' and not is_deposit),
      'deposits_in', (select coalesce(sum(amount), 0) from pay where kind <> 'refund' and is_deposit),
      'deposits_out', (select coalesce(sum(amount), 0) from pay where kind = 'refund' and is_deposit),
      'expenses', (select coalesce(sum(amount), 0) from exp),
      -- real cash movement, deposits included
      'net', (select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) from pay)
             - (select coalesce(sum(amount), 0) from exp)),
    'expenses_by_category', coalesce((select jsonb_object_agg(category, total) from
             (select category, sum(amount) total from exp group by category) x), '{}'::jsonb),
    'stays', jsonb_build_object(
      'bookings', (select count(*) from stay where status <> 'no_show'),
      'no_show', (select count(*) from stay where status = 'no_show'),
      'missing_price', (select count(*) from stay where no_price and status <> 'no_show'),
      'room_nights', (select n from room_nights),
      'available_room_nights', rooms * days,
      'occupancy_pct', case when rooms * days = 0 then 0 else round((select n from room_nights) * 100.0 / (rooms * days), 1) end,
      'gross', (select coalesce(round(sum(gross * nights_in / nights_total), 2), 0) from stay),
      'channel_fee', (select coalesce(round(sum(fee * nights_in / nights_total), 2), 0) from stay),
      'expected_net', (select coalesce(round(sum((gross - fee) * nights_in / nights_total), 2), 0) from stay),
      'by_channel', coalesce((select jsonb_object_agg(channel, n) from
             (select channel, count(*) n from stay where status <> 'no_show' group by channel) x), '{}'::jsonb))
  ) into res;
  return res;
end $$;


-- ---------------------------------------------------------------------
-- 4. Bill wording: "Water (1 person)" / "Water (2 people)".
--    Same as 0012 except that one description; amounts are unchanged and
--    bills already issued keep their text.
-- ---------------------------------------------------------------------
create or replace function private.bill_lines_for(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  i record; l record; ru jsonb; m0 date; m1 date; days int; from_d date; to_d date; used int; rent numeric; rate numeric;
  k text; mid uuid; c_id uuid; c_val numeric; c_type text; prev numeric; price numeric; base numeric; fee numeric;
  factor numeric := 1; partial boolean; wmode text; pmode text; warn text[] := '{}'; occ int; fees text;
begin
  select * into i from public.invoices where id = p_invoice;
  select * into l from public.leases where id = i.lease_id;
  ru := private.lease_rules(l.id);
  delete from public.invoice_lines where invoice_id = i.id;
  m0 := i.period_month; m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  from_d := greatest(m0, l.start_date);
  -- an active lease keeps being billed after its contract end date (month to month) until a move-out is recorded
  to_d := least(m1, coalesce(l.move_out_date, m1));
  used := greatest(0, to_d - from_d);
  partial := used < days;
  pmode := ru->>'prorate_mode';
  wmode := ru->>'water_mode';
  fees := ru->>'partial_month_fees';

  -- rent
  if partial and pmode = 'daily_rate' then
    rate := (ru->>'prorate_daily_rate')::numeric;
    if rate is null then
      warn := warn || 'ยังไม่ได้ตั้งค่าเช่ารายวันสำหรับเศษเดือน (คิดตามสัดส่วนวันแทน)'::text;
      pmode := 'days';
    else
      rent := least(l.monthly_rent, round(rate * used, 2));
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || ' วัน × ' || rate || ' · Rent ' || used || ' days', used, rate, rent);
    end if;
  end if;
  if not (partial and pmode = 'daily_rate') then
    if partial and pmode = 'days' then
      rent := round(l.monthly_rent * used / days, 2);
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || '/' || days || ' วัน · Rent', 1, rent, rent);
    else
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า · Rent', 1, l.monthly_rent, l.monthly_rent);
    end if;
  end if;

  -- metered electricity (and water when metered)
  foreach k in array array['electric','water'] loop
    if k = 'water' and wmode <> 'metered' then continue; end if;
    price := case k when 'electric' then (ru->>'electric_unit_price')::numeric else (ru->>'water_unit_price')::numeric end;
    select id into mid from public.meters where room_id = l.room_id and kind = k and active;
    c_id := null; c_val := null;
    c_type := case when l.move_out_date is not null and l.move_out_date < m1 then 'move_out' else 'regular' end;
    if mid is not null then
      select r.id, r.reading into c_id, c_val from public.meter_readings_current r
       where r.meter_id = mid and r.period_month = m0 and r.read_type = c_type;
    end if;
    if c_id is null then
      warn := warn || (case k when 'electric' then 'ไม่มีเลขมิเตอร์ไฟ' else 'ไม่มีเลขมิเตอร์น้ำ' end);
      continue;
    end if;
    prev := private.prev_reading(mid, m0, c_type);
    if prev is null then warn := warn || ('ไม่มีเลขมิเตอร์ก่อนหน้า (' || k || ')'); continue; end if;
    if price is null then warn := warn || ('ยังไม่ได้ตั้งราคาต่อหน่วย (' || k || ')'); continue; end if;
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount,
                                     meter_reading_id, prev_reading, curr_reading)
    values (i.property_id, i.id, case k when 'electric' then 2 else 3 end, k,
            case k when 'electric' then 'ค่าไฟฟ้า · Electricity' else 'ค่าน้ำ · Water' end,
            c_val - prev, price, round((c_val - prev) * price, 2), c_id, prev, c_val);
  end loop;

  -- part-month factor for fixed fees
  if partial then
    factor := case fees when 'full' then 1 when 'half' then 0.5 when 'days' then used::numeric / days else 0 end;
  end if;

  if wmode = 'flat' then
    base := (ru->>'water_flat')::numeric;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำเหมาจ่าย'::text;
    elsif round(base * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ (เหมาจ่าย) · Water (flat)' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              1, round(base * factor, 2), round(base * factor, 2));
    end if;
  elsif wmode = 'per_person' then
    base := (ru->>'water_per_person')::numeric; occ := (ru->>'occupants')::int;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำต่อคน'::text;
    elsif occ is null then warn := warn || 'ยังไม่ระบุจำนวนผู้พัก (ค่าน้ำต่อคน)'::text;
    elsif round(base * occ * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ ' || occ || ' คน · Water (' || occ || case when occ = 1 then ' person)' else ' people)' end || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              occ, round(base * factor, 2), round(base * occ * factor, 2));
    end if;
  end if;

  fee := (ru->>'common_fee')::numeric;
  if fee is not null and round(fee * factor, 2) > 0 then
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
    values (i.property_id, i.id, 4, 'common',
            'ค่าส่วนกลาง · Common fee' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
            1, round(fee * factor, 2), round(fee * factor, 2));
  end if;
  update public.invoices set needs_review = nullif(array_to_string(warn, ', '), '') where id = i.id;
end $$;

-- ===== 20261225000015_finance_range.sql =====
-- =====================================================================
-- HostFlow · Financial report for any date range (2026-12-20)
-- One read-only function. Nothing is stored and no money is changed.
--
-- public.finance_range(property, from, to, group)
--   group = 'day' | 'week' (Monday start) | 'month' | 'year'
--   Each period has two kinds of numbers that are never mixed:
--   CASH  (money that really moved, by the date it moved)
--     cash_airbnb    booking payments / payouts of Airbnb bookings
--     cash_direct    booking payments of direct / other bookings
--     cash_monthly   rent and bills paid by monthly tenants (bills paid from a deposit are left out: no cash moved)
--     cash_other     other income entered as cash (deposit charges / forfeits are left out: that money came in as a deposit)
--     refunds        money given back to guests / tenants (not deposits)
--     deposits_in    tenant deposits received   (not income)
--     deposits_out   tenant deposits given back (not income)
--     expenses       expenses
--     net            everything above, in minus out
--   EARNED / BILLED (not cash)
--     airbnb_gross, airbnb_fee  Airbnb bookings, split by the nights that fall in the period
--     direct_gross              direct / other bookings, by night
--     monthly_billed            bills issued to monthly tenants, by issue date
--     other_income              other income incl. cleaning / damage kept from deposits
-- =====================================================================

create or replace function public.finance_range(p_property uuid, p_from date, p_to date, p_group text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare res jsonb; step interval;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 3660 then
    raise exception 'invalid date range' using errcode = 'P0001'; end if;
  if p_group is null or p_group not in ('day','week','month','year') then
    raise exception 'invalid date range' using errcode = 'P0001'; end if;
  if p_group = 'day' and p_to - p_from > 366 then
    raise exception 'too many days: choose weekly or monthly' using errcode = 'P0001'; end if;
  step := ('1 ' || p_group)::interval;

  with b as (
    select greatest(g::date, p_from) as k
      from generate_series(date_trunc(p_group, p_from::timestamp), p_to::timestamp, step) g
  ), pay as (
    select greatest(date_trunc(p_group, p.received_on::timestamp)::date, p_from) as k, p.kind, p.amount,
           p.lease_id, p.reservation_id, r.channel,
           (p.lease_id is not null and (p.kind = 'deposit'
              or exists (select 1 from public.deposit_ledger dl where dl.payment_id = p.id and dl.entry = 'refund'))) as is_deposit
      from public.payments p
      left join public.reservations r on r.id = p.reservation_id
     where p.property_id = p_property and p.voided_at is null and not p.deposit_offset
       and p.received_on between p_from and p_to
  ), nights as (
    -- one row per booked night inside the range; price and fee spread evenly over the nights
    select greatest(date_trunc(p_group, n::timestamp)::date, p_from) as k, r.channel,
           r.gross_amount / (r.check_out_date - r.check_in_date) as gross,
           r.channel_fee / (r.check_out_date - r.check_in_date) as fee
      from public.reservations r
      cross join lateral generate_series(greatest(r.check_in_date, p_from)::timestamp,
                                         (least(r.check_out_date, p_to + 1) - 1)::timestamp, interval '1 day') n
     where r.property_id = p_property and r.status <> 'cancelled' and r.gross_amount is not null
       and r.check_in_date <= p_to and r.check_out_date > p_from
  ), items as (
    select k, 'cash_airbnb' m, amount a from pay where reservation_id is not null and kind <> 'refund' and channel = 'airbnb'
    union all select k, 'cash_direct', amount from pay where reservation_id is not null and kind <> 'refund' and channel <> 'airbnb'
    union all select k, 'cash_monthly', amount from pay where lease_id is not null and kind <> 'refund' and not is_deposit
    union all select k, 'refunds', amount from pay where kind = 'refund' and not is_deposit
    union all select k, 'deposits_in', amount from pay where kind <> 'refund' and is_deposit
    union all select k, 'deposits_out', amount from pay where kind = 'refund' and is_deposit
    union all
    select greatest(date_trunc(p_group, t.occurred_on::timestamp)::date, p_from),
           case when t.type = 'expense' then 'expenses' else 'other_income' end, t.amount
      from public.transactions t
     where t.property_id = p_property and t.voided_at is null and t.occurred_on between p_from and p_to
    union all
    select greatest(date_trunc(p_group, t.occurred_on::timestamp)::date, p_from), 'cash_other', t.amount
      from public.transactions t
     where t.property_id = p_property and t.voided_at is null and t.type = 'income'
       and t.category not in ('deposit_forfeit','deposit_charge') and t.occurred_on between p_from and p_to
    union all select k, 'airbnb_gross', gross from nights where channel = 'airbnb'
    union all select k, 'airbnb_fee', fee from nights where channel = 'airbnb'
    union all select k, 'direct_gross', gross - fee from nights where channel <> 'airbnb'
    union all
    select greatest(date_trunc(p_group, i.issue_date::timestamp)::date, p_from), 'monthly_billed', i.total
      from public.invoices i
     where i.property_id = p_property and i.lease_id is not null and i.status not in ('draft','void')
       and i.issue_date between p_from and p_to
  ), per as (
    select k, m, round(sum(a), 2) v from items group by k, m
  ), tot as (
    select m, round(sum(a), 2) v from items group by m
  ), row_json as (
    select b.k, coalesce((select jsonb_object_agg(per.m, per.v) from per where per.k = b.k), '{}'::jsonb) as v from b
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'group', p_group,
    'rows', coalesce((select jsonb_agg(jsonb_build_object('start', k) || v order by k) from row_json), '[]'::jsonb),
    'totals', coalesce((select jsonb_object_agg(m, v) from tot), '{}'::jsonb),
    'missing_price', (select count(*) from public.reservations r
                       where r.property_id = p_property and r.status not in ('cancelled','no_show') and r.gross_amount is null
                         and r.check_in_date <= p_to and r.check_out_date > p_from)
  ) into res;
  return res;
end $$;

revoke all on function public.finance_range(uuid, date, date, text) from public, anon;
grant execute on function public.finance_range(uuid, date, date, text) to authenticated;

-- ===== 20261226000016_meter_round.sql =====
-- =====================================================================
-- HostFlow · Smart Meter Reading (manual entry, photo evidence)
--   * a meter photo is kept (encrypted) per room and month as evidence
--   * meter replacement: last number of the old meter + start of the new one, units add up correctly
--   * abnormal-use check against the last 3 months (limits editable in settings)
--   * one call for the walk-round screen: rooms, last month, units, progress, bills of the month
--   * a changed reading refreshes that room's draft bill (never an issued one)
-- AI reading is NOT part of this step (owner chose manual entry). Nothing here calls an outside service.
-- =====================================================================

-- 1. Settings (each property edits its own; no code change needed)
alter table public.properties
  add column if not exists meter_read_day          int not null default 24 check (meter_read_day between 1 and 28),
  add column if not exists meter_high_factor       numeric(5,2) not null default 2 check (meter_high_factor > 1),
  add column if not exists meter_low_factor        numeric(5,2) not null default 0.3 check (meter_low_factor >= 0 and meter_low_factor < 1),
  add column if not exists meter_max_units         int not null default 2000 check (meter_max_units > 0),
  add column if not exists meter_photo_keep_months int not null default 24 check (meter_photo_keep_months between 1 and 120);

-- 2. Meter replacement on a reading (both set, or neither)
alter table public.meter_readings
  add column if not exists replaced_old_final numeric(12,2) check (replaced_old_final is null or replaced_old_final >= 0),
  add column if not exists replaced_new_start numeric(12,2) check (replaced_new_start is null or replaced_new_start >= 0);
alter table public.meter_readings drop constraint if exists meter_replace_pair;
alter table public.meter_readings add constraint meter_replace_pair
  check ((replaced_old_final is null) = (replaced_new_start is null)
         and (replaced_new_start is null or (reading >= replaced_new_start and length(btrim(coalesce(reason,''))) > 0)));

-- the "current numbers" view lists columns fixed when it was made: rebuild it so it shows the new ones too
create or replace view public.meter_readings_current with (security_invoker = true) as
  select r.* from public.meter_readings r
  where not exists (select 1 from public.meter_readings s where s.supersedes_id = r.id);

-- 3. Meter photos (evidence). Kept per meter + month, so a corrected number keeps its photos.
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check check (kind in ('slip','id_photo','contract','meter_photo'));

create table if not exists public.meter_photos (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null,
  meter_id      uuid not null,
  period_month  date not null check (extract(day from period_month) = 1),
  reading_id    uuid,
  file_id       uuid not null,
  taken_by      uuid default auth.uid(),
  taken_at      timestamptz not null default now(),
  foreign key (property_id, meter_id) references public.meters(property_id, id),
  foreign key (property_id, reading_id) references public.meter_readings(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id) on delete cascade
);
create index if not exists meter_photos_month on public.meter_photos (property_id, period_month);
alter table public.meter_photos enable row level security;
alter table public.meter_photos force row level security;
drop policy if exists meter_photos_read on public.meter_photos;
create policy meter_photos_read on public.meter_photos for select to authenticated using (private.is_member(property_id));
revoke all on public.meter_photos from anon;
grant select on public.meter_photos to authenticated;

create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    when 'meter_photo' then private.is_member(f.property_id)
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- 4. Units used by one reading (null when there is no earlier number)
create or replace function private.reading_units(p_reading uuid)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare r record; prev numeric;
begin
  select * into r from public.meter_readings where id = p_reading;
  if not found then return null; end if;
  prev := private.prev_reading(r.meter_id, r.period_month, r.read_type);
  if r.replaced_new_start is not null then
    return coalesce(r.replaced_old_final - prev, 0) + (r.reading - r.replaced_new_start);
  end if;
  if prev is null then return null; end if;
  return r.reading - prev;
end $$;

-- Average units of the 3 months before p_month (regular readings with a known start), null if none
create or replace function private.avg_units(p_meter uuid, p_month date)
returns numeric language sql stable security definer set search_path = '' as $$
  select round(avg(u), 2) from (
    select private.reading_units(r.id) u from public.meter_readings_current r
    where r.meter_id = p_meter and r.read_type = 'regular'
      and r.period_month >= (p_month - interval '3 months')::date and r.period_month < p_month) x
  where u is not null and u >= 0
$$;

-- 'lower' | 'zero' | 'high' | 'low' | null
create or replace function private.meter_flag(p_property uuid, p_units numeric, p_avg numeric, p_required boolean)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when p_units is null then null
    when p_units < 0 then 'lower'
    when p_units = 0 and p_required then 'zero'
    when p_avg is not null and p_avg > 0 and p_units > p_avg * pr.meter_high_factor then 'high'
    when p_avg is not null and p_avg > 0 and p_units > 0 and p_units < p_avg * pr.meter_low_factor then 'low'
    when p_avg is null and p_units > pr.meter_max_units then 'high'
    else null end
  from public.properties pr where pr.id = p_property
$$;

-- 4b. Bills: units come from private.reading_units (meter replacement aware); a lower number never makes a negative line
create or replace function private.bill_lines_for(p_invoice uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  i record; l record; ru jsonb; m0 date; m1 date; days int; from_d date; to_d date; used int; rent numeric; rate numeric;
  k text; mid uuid; c_id uuid; c_val numeric; c_type text; prev numeric; price numeric; base numeric; fee numeric;
  factor numeric := 1; units numeric; repl boolean; partial boolean; wmode text; pmode text; warn text[] := '{}'; occ int; fees text;
begin
  select * into i from public.invoices where id = p_invoice;
  select * into l from public.leases where id = i.lease_id;
  ru := private.lease_rules(l.id);
  delete from public.invoice_lines where invoice_id = i.id;
  m0 := i.period_month; m1 := (m0 + interval '1 month')::date; days := m1 - m0;
  from_d := greatest(m0, l.start_date);
  -- an active lease keeps being billed after its contract end date (month to month) until a move-out is recorded
  to_d := least(m1, coalesce(l.move_out_date, m1));
  used := greatest(0, to_d - from_d);
  partial := used < days;
  pmode := ru->>'prorate_mode';
  wmode := ru->>'water_mode';
  fees := ru->>'partial_month_fees';

  -- rent
  if partial and pmode = 'daily_rate' then
    rate := (ru->>'prorate_daily_rate')::numeric;
    if rate is null then
      warn := warn || 'ยังไม่ได้ตั้งค่าเช่ารายวันสำหรับเศษเดือน (คิดตามสัดส่วนวันแทน)'::text;
      pmode := 'days';
    else
      rent := least(l.monthly_rent, round(rate * used, 2));
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || ' วัน × ' || rate || ' · Rent ' || used || ' days', used, rate, rent);
    end if;
  end if;
  if not (partial and pmode = 'daily_rate') then
    if partial and pmode = 'days' then
      rent := round(l.monthly_rent * used / days, 2);
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า ' || used || '/' || days || ' วัน · Rent', 1, rent, rent);
    else
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 1, 'rent', 'ค่าเช่า · Rent', 1, l.monthly_rent, l.monthly_rent);
    end if;
  end if;

  -- metered electricity (and water when metered)
  foreach k in array array['electric','water'] loop
    if k = 'water' and wmode <> 'metered' then continue; end if;
    price := case k when 'electric' then (ru->>'electric_unit_price')::numeric else (ru->>'water_unit_price')::numeric end;
    select id into mid from public.meters where room_id = l.room_id and kind = k and active;
    c_id := null; c_val := null;
    c_type := case when l.move_out_date is not null and l.move_out_date < m1 then 'move_out' else 'regular' end;
    if mid is not null then
      select r.id, r.reading into c_id, c_val from public.meter_readings_current r
       where r.meter_id = mid and r.period_month = m0 and r.read_type = c_type;
    end if;
    if c_id is null then
      warn := warn || (case k when 'electric' then 'ไม่มีเลขมิเตอร์ไฟ' else 'ไม่มีเลขมิเตอร์น้ำ' end);
      continue;
    end if;
    prev := private.prev_reading(mid, m0, c_type);
    if prev is null then warn := warn || ('ไม่มีเลขมิเตอร์ก่อนหน้า (' || k || ')'); continue; end if;
    if price is null then warn := warn || ('ยังไม่ได้ตั้งราคาต่อหน่วย (' || k || ')'); continue; end if;
    -- meter replaced this month: units = (old meter last number - last month) + (new meter now - new meter start)
    units := private.reading_units(c_id);
    repl := exists (select 1 from public.meter_readings where id = c_id and replaced_new_start is not null);
    if units is null or units < 0 then
      warn := warn || (case k when 'electric' then 'เลขมิเตอร์ไฟน้อยกว่าเดือนก่อน (ตรวจเลข หรือบันทึกเปลี่ยนมิเตอร์)' else 'เลขมิเตอร์น้ำน้อยกว่าเดือนก่อน (ตรวจเลข หรือบันทึกเปลี่ยนมิเตอร์)' end);
      continue;
    end if;
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount,
                                     meter_reading_id, prev_reading, curr_reading)
    values (i.property_id, i.id, case k when 'electric' then 2 else 3 end, k,
            case k when 'electric' then 'ค่าไฟฟ้า · Electricity' else 'ค่าน้ำ · Water' end
              || case when repl then ' (เปลี่ยนมิเตอร์ · meter replaced)' else '' end,
            units, price, round(units * price, 2), c_id, prev, c_val);
  end loop;

  -- part-month factor for fixed fees
  if partial then
    factor := case fees when 'full' then 1 when 'half' then 0.5 when 'days' then used::numeric / days else 0 end;
  end if;

  if wmode = 'flat' then
    base := (ru->>'water_flat')::numeric;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำเหมาจ่าย'::text;
    elsif round(base * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ (เหมาจ่าย) · Water (flat)' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              1, round(base * factor, 2), round(base * factor, 2));
    end if;
  elsif wmode = 'per_person' then
    base := (ru->>'water_per_person')::numeric; occ := (ru->>'occupants')::int;
    if base is null then warn := warn || 'ยังไม่ได้ตั้งค่าน้ำต่อคน'::text;
    elsif occ is null then warn := warn || 'ยังไม่ระบุจำนวนผู้พัก (ค่าน้ำต่อคน)'::text;
    elsif round(base * occ * factor, 2) > 0 then
      insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
      values (i.property_id, i.id, 3, 'water',
              'ค่าน้ำ ' || occ || ' คน · Water (' || occ || case when occ = 1 then ' person)' else ' people)' end || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
              occ, round(base * factor, 2), round(base * occ * factor, 2));
    end if;
  end if;

  fee := (ru->>'common_fee')::numeric;
  if fee is not null and round(fee * factor, 2) > 0 then
    insert into public.invoice_lines(property_id, invoice_id, sort, kind, description, quantity, unit_price, amount)
    values (i.property_id, i.id, 4, 'common',
            'ค่าส่วนกลาง · Common fee' || case when factor < 1 then ' ×' || round(factor, 2) else '' end,
            1, round(fee * factor, 2), round(fee * factor, 2));
  end if;
  update public.invoices set needs_review = nullif(array_to_string(warn, ', '), '') where id = i.id;
end $$;

-- 5. Refresh the draft bill (if any) of whoever rents this room in that month. Issued bills are never touched.
create or replace function private.refresh_room_drafts(p_room uuid, p_month date)
returns void language plpgsql security definer set search_path = '' as $$
declare iid uuid;
begin
  for iid in select i.id from public.invoices i join public.leases l on l.id = i.lease_id
             where l.room_id = p_room and i.period_month = p_month and i.kind = 'monthly' and i.status = 'draft'
  loop perform private.bill_lines_for(iid); end loop;
end $$;

-- 6. Table entry (old screen) keeps working; a correction keeps the meter-replacement numbers of the row it replaces.
create or replace function public.record_meter_readings(p_property uuid, p_month date, p jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare e jsonb; m0 date := date_trunc('month', p_month)::date; mid uuid; v numeric; cur record; prev numeric; why text; n int := 0; k text; rid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  for e in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    k := e->>'kind';
    if k not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
    v := private.money_or_null(e->>'reading');
    if v is null then continue; end if;
    why := nullif(btrim(e->>'reason'), '');
    if not exists (select 1 from public.rooms where id = private.try_uuid(e->>'room_id') and property_id = p_property) then
      raise exception 'room not found' using errcode = 'P0002'; end if;
    select id into mid from public.meters where room_id = (e->>'room_id')::uuid and kind = k and active;
    if mid is null then
      insert into public.meters(property_id, room_id, kind) values (p_property, (e->>'room_id')::uuid, k) returning id into mid;
    end if;
    select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
    if found and cur.reading = v then continue; end if;
    prev := private.prev_reading(mid, m0, 'regular');
    if prev is not null and v < prev and why is null and not (found and cur.replaced_new_start is not null) then
      raise exception 'reading is lower than last month' using errcode = 'P0001'; end if;
    if found then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
      if cur.replaced_new_start is not null and v < cur.replaced_new_start then
        raise exception 'reading is lower than the new meter start' using errcode = 'P0001'; end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason,
                                        replaced_old_final, replaced_new_start)
      values (p_property, mid, m0, 'regular', v, cur.id, why, cur.replaced_old_final, cur.replaced_new_start) returning id into rid;
    else
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, reason)
      values (p_property, mid, m0, 'regular', v, why) returning id into rid;
    end if;
    perform private.refresh_room_drafts((e->>'room_id')::uuid, m0);
    n := n + 1;
  end loop;
  return n;
end $$;

-- 7. Walk-round save: one room, one meter. Optional photo (stored encrypted) and optional meter replacement
--    p_replace = {"old_final": <last number on the old meter>, "new_start": <first number on the new meter, usually 0>}
create or replace function public.save_meter_reading(p_property uuid, p_month date, p_room uuid, p_kind text,
  p_reading numeric, p_reason text, p_replace jsonb, p_photo_mime text, p_photo_b64 text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m0 date := date_trunc('month', p_month)::date; mid uuid; cur record; has_cur boolean; prev numeric; why text;
  old_f numeric; new_s numeric; rid uuid; fid uuid; keep int; changed boolean;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where id = p_room and property_id = p_property and rental_mode <> 'storage') then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if p_reading is null or p_reading < 0 or p_reading > 9999999 then raise exception 'please enter the meter number' using errcode = 'P0001'; end if;
  why := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');

  select id into mid from public.meters where room_id = p_room and kind = p_kind and active;
  if mid is null then
    insert into public.meters(property_id, room_id, kind) values (p_property, p_room, p_kind) returning id into mid;
  end if;
  select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
  has_cur := found;
  prev := private.prev_reading(mid, m0, 'regular');

  if p_replace is not null and jsonb_typeof(p_replace) = 'object' then
    old_f := private.money_or_null(p_replace->>'old_final');
    new_s := coalesce(private.money_or_null(p_replace->>'new_start'), 0);
    if old_f is null then raise exception 'enter the last number on the old meter' using errcode = 'P0001'; end if;
    if prev is not null and old_f < prev then raise exception 'old meter last number is lower than last month' using errcode = 'P0001'; end if;
    if p_reading < new_s then raise exception 'reading is lower than the new meter start' using errcode = 'P0001'; end if;
    why := coalesce(why, 'เปลี่ยนมิเตอร์ · meter replaced');
  elsif prev is not null and p_reading < prev and why is null then
    raise exception 'reading is lower than last month' using errcode = 'P0001';
  end if;

  changed := not has_cur or cur.reading <> p_reading
             or cur.replaced_old_final is distinct from old_f or cur.replaced_new_start is distinct from new_s;
  if changed then
    if has_cur then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
    end if;
    insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason,
                                      replaced_old_final, replaced_new_start)
    values (p_property, mid, m0, 'regular', p_reading, case when has_cur then cur.id end, why, old_f, new_s)
    returning id into rid;
    perform private.refresh_room_drafts(p_room, m0);
  else
    rid := cur.id;
  end if;

  if nullif(p_photo_b64, '') is not null then
    select meter_photo_keep_months into keep from public.properties where id = p_property;
    fid := private.store_file(p_property, 'meter_photo', p_photo_mime, p_photo_b64, (m0 + make_interval(months => keep + 1))::date);
    insert into public.meter_photos(property_id, meter_id, period_month, reading_id, file_id)
    values (p_property, mid, m0, rid, fid);
  end if;

  perform private.audit(p_property, 'save_meter_reading', 'meter_readings', rid::text,
    case when has_cur then jsonb_build_object('reading', cur.reading) end,
    jsonb_build_object('room_id', p_room, 'kind', p_kind, 'month', to_char(m0, 'YYYY-MM'), 'reading', p_reading,
                       'replaced', old_f is not null, 'photo', fid is not null, 'changed', changed));
  return jsonb_build_object('reading_id', rid, 'changed', changed, 'photo', fid is not null,
                            'units', private.reading_units(rid));
end $$;

-- 8. The walk-round: every rentable room of the month, what was read, units, warnings, progress, bills.
--    A room counts toward "done" when someone rents it in that month (vacant rooms are optional).
create or replace function public.meter_round(p_property uuid, p_month date, p_kind text default 'electric')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; fin boolean; pr record; rows jsonb;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  fin := private.can(p_property, 'finance_view');
  select * into pr from public.properties where id = p_property;
  with rm as (
    select r.id, r.code from public.rooms r
    where r.property_id = p_property and r.status = 'active' and r.rental_mode in ('monthly','flex')),
  ls as (
    select distinct on (l.room_id) l.room_id, l.id from public.leases l join rm on rm.id = l.room_id
    where l.status in ('active','notice','ended') and l.start_date < m1 and coalesce(l.move_out_date, m1) > m0
    order by l.room_id, l.start_date desc),
  base as (
    select rm.id room_id, rm.code, ls.id lease_id, mt.id meter_id,
           c.id reading_id, c.reading, c.read_at, c.replaced_old_final, c.replaced_new_start,
           case when mt.id is not null then private.prev_reading(mt.id, m0, 'regular') end prev,
           case when mt.id is not null then private.avg_units(mt.id, m0) end avg3,
           case when ls.id is not null then (private.lease_rules(ls.id)->>'electric_unit_price')::numeric else pr.electric_unit_price end price
    from rm left join ls on ls.room_id = rm.id
    left join public.meters mt on mt.room_id = rm.id and mt.kind = p_kind and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular'),
  calc as (
    select b.*, case when b.reading_id is not null then private.reading_units(b.reading_id) end units from base b)
  select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', c.room_id, 'code', c.code, 'required', c.lease_id is not null, 'meter_id', c.meter_id,
      'reading_id', c.reading_id, 'reading', c.reading, 'read_at', c.read_at, 'prev', c.prev, 'avg3', c.avg3,
      'replaced', case when c.replaced_new_start is not null then jsonb_build_object('old_final', c.replaced_old_final, 'new_start', c.replaced_new_start) end,
      'units', c.units,
      'flag', private.meter_flag(p_property, c.units, c.avg3, c.lease_id is not null),
      'price', case when fin then c.price end,
      'amount', case when fin and c.units is not null and c.units >= 0 and c.price is not null then round(c.units * c.price, 2) end,
      'photos', coalesce((select jsonb_agg(jsonb_build_object('file_id', ph.file_id, 'taken_at', ph.taken_at) order by ph.taken_at desc)
                          from public.meter_photos ph where ph.meter_id = c.meter_id and ph.period_month = m0), '[]'::jsonb)
    ) order by c.code), '[]'::jsonb) into rows from calc c;

  return jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'), 'kind', p_kind,
    'today', private.today_at(p_property),
    'read_day', pr.meter_read_day, 'bill_day', coalesce(pr.utility_notice_day, 25), 'due_day', pr.bill_due_day,
    'billing_from', to_char(pr.monthly_billing_from, 'YYYY-MM'),
    'high_factor', pr.meter_high_factor, 'low_factor', pr.meter_low_factor, 'max_units', pr.meter_max_units,
    'rooms', rows,
    'required', (select count(*) from jsonb_array_elements(rows) x where (x->>'required')::boolean),
    'done', (select count(*) from jsonb_array_elements(rows) x where (x->>'required')::boolean and x->>'reading_id' is not null),
    'bills', case when fin then (
      select jsonb_build_object('draft', count(*) filter (where status = 'draft'),
                                'issued', count(*) filter (where status not in ('draft','void')),
                                'needs_review', count(*) filter (where status = 'draft' and needs_review is not null))
      from public.invoices where property_id = p_property and kind = 'monthly' and period_month = m0) end);
end $$;


drop trigger if exists audit_meter_photos on public.meter_photos;
create trigger audit_meter_photos after insert or update or delete on public.meter_photos
  for each row execute function private.audit_row();

revoke all on function private.reading_units(uuid), private.avg_units(uuid, date), private.meter_flag(uuid, numeric, numeric, boolean),
  private.refresh_room_drafts(uuid, date), private.bill_lines_for(uuid) from public, anon, authenticated;
revoke all on function public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.meter_round(uuid, date, text), public.record_meter_readings(uuid, date, jsonb), public.file_get(uuid) from public, anon;
grant execute on function public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.meter_round(uuid, date, text), public.record_meter_readings(uuid, date, jsonb), public.file_get(uuid) to authenticated;

-- ===== 20261227000017_building_electric.sql =====
-- =====================================================================
-- HostFlow · Whole-building electricity
--   * every room can have a meter round (monthly, daily / Airbnb, storage), separate from billing
--   * a room says on its own whether it is read and whether it is billed (no room numbers in code)
--   * first number of a meter = opening number (no units, nothing invented)
--   * readings in the middle of a month (check readings) never touch bills
--   * electricity COST rate (what the business pays) kept apart from the rate charged to tenants
--   * the utility (PEA) bill: main meter units + amount = the actual cost; otherwise an estimate rate, always labelled
--   * expenses can name a room (cleaning, laundry...) for per-room profit
--   * reports: electricity overview of the building, and daily-room (Airbnb) cost and profit per room
-- =====================================================================

-- 1. Per-room switches (default: read every room; bill only monthly rooms with a lease, as before)
alter table public.rooms
  add column if not exists meter_enabled   boolean not null default true,
  add column if not exists billing_enabled boolean not null default true;

-- 2. Cost of electricity for the business (estimate, per unit). Actual cost comes from the utility bill.
alter table public.properties
  add column if not exists electric_cost_rate numeric(12,4) check (electric_cost_rate is null or electric_cost_rate >= 0);

-- 3. Utility bill from the electricity authority (main meter). One live bill per month.
create table if not exists public.utility_bills (
  id            uuid primary key default gen_random_uuid(),
  property_id   uuid not null references public.properties(id) on delete cascade,
  kind          text not null default 'electric' check (kind in ('electric','water')),
  period_month  date not null check (extract(day from period_month) = 1),
  period_from   date,
  period_to     date,
  units         numeric(12,2) check (units is null or units >= 0),
  amount        numeric(12,2) not null check (amount >= 0),
  main_reading  numeric(12,2) check (main_reading is null or main_reading >= 0),
  note          text,
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  voided_at     timestamptz,
  void_reason   text,
  check (period_to is null or period_from is null or period_to >= period_from),
  check (voided_at is null or length(btrim(coalesce(void_reason,''))) > 0),
  unique (property_id, id)
);
create unique index if not exists one_live_utility_bill on public.utility_bills (property_id, kind, period_month) where voided_at is null;
alter table public.utility_bills enable row level security;
alter table public.utility_bills force row level security;
drop policy if exists utility_bills_read on public.utility_bills;
create policy utility_bills_read on public.utility_bills for select to authenticated using (private.can(property_id, 'finance_view'));
revoke all on public.utility_bills from anon, authenticated;
grant select on public.utility_bills to authenticated;

-- 4. Check readings during the month (e.g. before / after a guest). Never used for bills.
create table if not exists public.meter_checks (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null,
  meter_id     uuid not null,
  read_on      date not null,
  reading      numeric(12,2) not null check (reading >= 0),
  note         text,
  file_id      uuid,
  created_by   uuid default auth.uid(),
  created_at   timestamptz not null default now(),
  foreign key (property_id, meter_id) references public.meters(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id) on delete set null
);
create index if not exists meter_checks_meter on public.meter_checks (meter_id, read_on);
alter table public.meter_checks enable row level security;
alter table public.meter_checks force row level security;
drop policy if exists meter_checks_read on public.meter_checks;
create policy meter_checks_read on public.meter_checks for select to authenticated using (private.is_member(property_id));
revoke all on public.meter_checks from anon, authenticated;
grant select on public.meter_checks to authenticated;

-- 5. Expenses may name a room (for per-room cost); null = whole building
alter table public.transactions add column if not exists room_id uuid;
alter table public.transactions drop constraint if exists transactions_room_fk;
alter table public.transactions add constraint transactions_room_fk foreign key (property_id, room_id) references public.rooms(property_id, id);

create or replace function public.record_expense(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare tid uuid; idem uuid; amt numeric; d date; cat text := p->>'category'; note text := nullif(trim(p->>'note'), ''); rid uuid;
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  idem := private.try_uuid(p->>'idempotency_key');
  if idem is null then raise exception 'missing idempotency key' using errcode = 'P0001'; end if;
  select id into tid from public.transactions where property_id = p_property and idempotency_key = idem;
  if found then return tid; end if;
  if cat is null or not (cat = any(private.expense_categories())) then raise exception 'invalid category' using errcode = 'P0001'; end if;
  if cat = 'other' and note is null then raise exception 'please describe the expense' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'occurred_on')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null then raise exception 'date_required' using errcode = 'P0001'; end if;
  if d > private.today_at(p_property) then raise exception 'payment date cannot be in the future' using errcode = 'P0001'; end if;
  if nullif(p->>'room_id', '') is not null then
    rid := private.try_uuid(p->>'room_id');
    if rid is null or not exists (select 1 from public.rooms where id = rid and property_id = p_property) then
      raise exception 'room not found' using errcode = 'P0002'; end if;
  end if;

  insert into public.transactions(property_id, type, category, amount, occurred_on, note, idempotency_key, room_id)
  values (p_property, 'expense', cat, amt, d, note, idem, rid) returning id into tid;
  perform private.audit(p_property, 'record', 'transactions', tid::text, null,
    jsonb_build_object('category', cat, 'amount', amt, 'occurred_on', d, 'room_id', rid));
  return tid;
end $$;

-- 6. Bills: a room switched off for billing never gets an automatic bill (storage was already skipped)
create or replace function public.generate_bills(p_property uuid, p_month date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; l record; iid uuid; made int := 0; skipped int := 0; review int := 0; bf date;
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  select monthly_billing_from into bf from public.properties where id = p_property;
  if bf is not null and m0 < bf then
    raise exception 'months before % were billed in the old system; HostFlow does not bill them again', to_char(bf, 'YYYY-MM')
      using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  for l in select ls.* from public.leases ls join public.rooms r on r.id = ls.room_id
           where ls.property_id = p_property and ls.status in ('active','notice','ended')
             and ls.start_date < m1 and coalesce(ls.move_out_date, m1) > m0
             and r.rental_mode in ('monthly','flex') and r.billing_enabled
           order by ls.lease_no
  loop
    if exists (select 1 from public.invoices where lease_id = l.id and period_month = m0 and kind = 'monthly' and status <> 'void') then
      skipped := skipped + 1; continue;
    end if;
    insert into public.invoices(property_id, lease_id, kind, period_month)
    values (p_property, l.id, 'monthly', m0) returning id into iid;
    perform private.bill_lines_for(iid);
    made := made + 1;
    if (select needs_review from public.invoices where id = iid) is not null then review := review + 1; end if;
  end loop;
  perform private.audit(p_property, 'generate_bills', 'invoices', to_char(m0, 'YYYY-MM'), null,
    jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review));
  return jsonb_build_object('created', made, 'skipped', skipped, 'needs_review', review);
end $$;

-- 7. Electricity cost per unit for one month: actual (utility bill amount / units) or the estimate rate, always labelled
create or replace function private.electric_rate(p_property uuid, p_month date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case
    when b.id is not null and coalesce(b.units, 0) > 0 then
      jsonb_build_object('rate', round(b.amount / b.units, 4), 'source', 'actual', 'bill_units', b.units, 'bill_amount', b.amount)
    when pr.electric_cost_rate is not null then
      jsonb_build_object('rate', pr.electric_cost_rate, 'source', 'estimate', 'bill_units', b.units, 'bill_amount', b.amount)
    else jsonb_build_object('rate', null, 'source', 'none', 'bill_units', b.units, 'bill_amount', b.amount) end
  from public.properties pr
  left join public.utility_bills b on b.property_id = pr.id and b.kind = 'electric'
       and b.period_month = date_trunc('month', p_month)::date and b.voided_at is null
  where pr.id = p_property
$$;

-- 8. Save / replace / void the utility bill of a month (finance staff). p: {month, period_from, period_to, units, amount, main_reading, note, reason}
create or replace function public.save_utility_bill(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare m0 date; old record; bid uuid; amt numeric; u numeric; mr numeric; pf date; pt date; why text := nullif(btrim(p->>'reason'), '');
begin
  if not private.can(p_property, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin
    m0 := date_trunc('month', (p->>'month')::date)::date;
    pf := nullif(p->>'period_from', '')::date; pt := nullif(p->>'period_to', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if m0 is null then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  amt := private.money_or_null(p->>'amount'); u := private.money_or_null(p->>'units'); mr := private.money_or_null(p->>'main_reading');
  if amt is null then raise exception 'invalid amount' using errcode = 'P0001'; end if;
  if pf is not null and pt is not null and pt < pf then raise exception 'invalid date range' using errcode = 'P0001'; end if;
  select * into old from public.utility_bills where property_id = p_property and kind = 'electric' and period_month = m0 and voided_at is null;
  if found then
    if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.utility_bills set voided_at = now(), void_reason = why where id = old.id;
  end if;
  insert into public.utility_bills(property_id, kind, period_month, period_from, period_to, units, amount, main_reading, note)
  values (p_property, 'electric', m0, pf, pt, u, amt, mr, nullif(btrim(left(coalesce(p->>'note',''), 300)), ''))
  returning id into bid;
  perform private.audit(p_property, 'save_utility_bill', 'utility_bills', bid::text,
    case when old.id is not null then jsonb_build_object('units', old.units, 'amount', old.amount) end,
    jsonb_build_object('month', to_char(m0, 'YYYY-MM'), 'units', u, 'amount', amt, 'reason', why));
  return bid;
end $$;

create or replace function public.void_utility_bill(p_bill uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare b record;
begin
  select * into b from public.utility_bills where id = p_bill;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(b.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if b.voided_at is not null then raise exception 'already voided' using errcode = 'P0001'; end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.utility_bills set voided_at = now(), void_reason = btrim(p_reason) where id = b.id;
  perform private.audit(b.property_id, 'void_utility_bill', 'utility_bills', b.id::text, null, jsonb_build_object('reason', p_reason));
end $$;

-- 9. Walk-round save: any room of the property (storage and daily rooms too)
create or replace function public.save_meter_reading(p_property uuid, p_month date, p_room uuid, p_kind text,
  p_reading numeric, p_reason text, p_replace jsonb, p_photo_mime text, p_photo_b64 text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m0 date := date_trunc('month', p_month)::date; mid uuid; cur record; has_cur boolean; prev numeric; why text;
  old_f numeric; new_s numeric; rid uuid; fid uuid; keep int; changed boolean;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > date_trunc('month', private.today_at(p_property))::date then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where id = p_room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if p_reading is null or p_reading < 0 or p_reading > 9999999 then raise exception 'please enter the meter number' using errcode = 'P0001'; end if;
  why := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');

  select id into mid from public.meters where room_id = p_room and kind = p_kind and active;
  if mid is null then
    insert into public.meters(property_id, room_id, kind) values (p_property, p_room, p_kind) returning id into mid;
  end if;
  select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
  has_cur := found;
  prev := private.prev_reading(mid, m0, 'regular');

  if p_replace is not null and jsonb_typeof(p_replace) = 'object' then
    old_f := private.money_or_null(p_replace->>'old_final');
    new_s := coalesce(private.money_or_null(p_replace->>'new_start'), 0);
    if old_f is null then raise exception 'enter the last number on the old meter' using errcode = 'P0001'; end if;
    if prev is not null and old_f < prev then raise exception 'old meter last number is lower than last month' using errcode = 'P0001'; end if;
    if p_reading < new_s then raise exception 'reading is lower than the new meter start' using errcode = 'P0001'; end if;
    why := coalesce(why, 'เปลี่ยนมิเตอร์ · meter replaced');
  elsif prev is not null and p_reading < prev and why is null then
    raise exception 'reading is lower than last month' using errcode = 'P0001';
  end if;

  changed := not has_cur or cur.reading <> p_reading
             or cur.replaced_old_final is distinct from old_f or cur.replaced_new_start is distinct from new_s;
  if changed then
    if has_cur then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
    end if;
    insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason,
                                      replaced_old_final, replaced_new_start)
    values (p_property, mid, m0, 'regular', p_reading, case when has_cur then cur.id end, why, old_f, new_s)
    returning id into rid;
    perform private.refresh_room_drafts(p_room, m0);
  else
    rid := cur.id;
  end if;

  if nullif(p_photo_b64, '') is not null then
    select meter_photo_keep_months into keep from public.properties where id = p_property;
    fid := private.store_file(p_property, 'meter_photo', p_photo_mime, p_photo_b64, (m0 + make_interval(months => keep + 1))::date);
    insert into public.meter_photos(property_id, meter_id, period_month, reading_id, file_id)
    values (p_property, mid, m0, rid, fid);
  end if;

  perform private.audit(p_property, 'save_meter_reading', 'meter_readings', rid::text,
    case when has_cur then jsonb_build_object('reading', cur.reading) end,
    jsonb_build_object('room_id', p_room, 'kind', p_kind, 'month', to_char(m0, 'YYYY-MM'), 'reading', p_reading,
                       'replaced', old_f is not null, 'photo', fid is not null, 'changed', changed, 'opening', prev is null));
  return jsonb_build_object('reading_id', rid, 'changed', changed, 'photo', fid is not null, 'opening', prev is null,
                            'units', private.reading_units(rid));
end $$;

-- 10. Check reading during the month (not for bills). Any staff member of the property.
create or replace function public.save_meter_check(p_property uuid, p_room uuid, p_read_on date, p_reading numeric, p_note text,
  p_photo_mime text, p_photo_b64 text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare mid uuid; fid uuid; cid uuid; keep int;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where id = p_room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if p_read_on is null or p_read_on > private.today_at(p_property) then raise exception 'date cannot be in the future' using errcode = 'P0001'; end if;
  if p_reading is null or p_reading < 0 or p_reading > 9999999 then raise exception 'please enter the meter number' using errcode = 'P0001'; end if;
  select id into mid from public.meters where room_id = p_room and kind = 'electric' and active;
  if mid is null then
    insert into public.meters(property_id, room_id, kind) values (p_property, p_room, 'electric') returning id into mid;
  end if;
  if nullif(p_photo_b64, '') is not null then
    select meter_photo_keep_months into keep from public.properties where id = p_property;
    fid := private.store_file(p_property, 'meter_photo', p_photo_mime, p_photo_b64,
                              (date_trunc('month', p_read_on)::date + make_interval(months => keep + 1))::date);
  end if;
  insert into public.meter_checks(property_id, meter_id, read_on, reading, note, file_id)
  values (p_property, mid, p_read_on, p_reading, nullif(btrim(left(coalesce(p_note, ''), 200)), ''), fid) returning id into cid;
  perform private.audit(p_property, 'save_meter_check', 'meter_checks', cid::text, null,
    jsonb_build_object('room_id', p_room, 'read_on', p_read_on, 'reading', p_reading, 'photo', fid is not null));
  return cid;
end $$;

-- 11. The walk-round for the WHOLE building. Reading status is separate from billing status.
--     state: needs_opening (never read: the first number becomes the opening number) | todo | opening | done
create or replace function public.meter_round(p_property uuid, p_month date, p_kind text default 'electric')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; fin boolean; pr record; rows jsonb;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  fin := private.can(p_property, 'finance_view');
  select * into pr from public.properties where id = p_property;
  with rm as (
    select r.id, r.code, r.rental_mode::text mode, r.status::text rstatus, r.billing_enabled from public.rooms r
    where r.property_id = p_property and r.meter_enabled),
  ls as (
    select distinct on (l.room_id) l.room_id, l.id from public.leases l join rm on rm.id = l.room_id
    where l.status in ('active','notice','ended') and l.start_date < m1 and coalesce(l.move_out_date, m1) > m0
    order by l.room_id, l.start_date desc),
  base as (
    select rm.id room_id, rm.code, rm.mode, rm.rstatus,
           (rm.billing_enabled and rm.mode in ('monthly','flex') and ls.id is not null) billable,
           ls.id lease_id, mt.id meter_id,
           c.id reading_id, c.reading, c.read_at, c.replaced_old_final, c.replaced_new_start,
           case when mt.id is not null then private.prev_reading(mt.id, m0, 'regular') end prev,
           case when mt.id is not null then private.avg_units(mt.id, m0) end avg3,
           case when ls.id is not null then (private.lease_rules(ls.id)->>'electric_unit_price')::numeric end price
    from rm left join ls on ls.room_id = rm.id
    left join public.meters mt on mt.room_id = rm.id and mt.kind = p_kind and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular'),
  calc as (
    select b.*, case when b.reading_id is not null then private.reading_units(b.reading_id) end units,
           case when b.reading_id is not null and b.prev is null and b.replaced_new_start is null then 'opening'
                when b.reading_id is not null then 'done'
                when b.prev is null then 'needs_opening'
                else 'todo' end state
    from base b)
  select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', c.room_id, 'code', c.code, 'mode', c.mode, 'room_status', c.rstatus, 'billable', c.billable,
      'required', true, 'state', c.state, 'meter_id', c.meter_id,
      'reading_id', c.reading_id, 'reading', c.reading, 'read_at', c.read_at, 'prev', c.prev, 'avg3', c.avg3,
      'replaced', case when c.replaced_new_start is not null then jsonb_build_object('old_final', c.replaced_old_final, 'new_start', c.replaced_new_start) end,
      'units', c.units,
      'flag', private.meter_flag(p_property, c.units, c.avg3, c.lease_id is not null),
      'price', case when fin and c.billable then c.price end,
      'amount', case when fin and c.billable and c.units is not null and c.units >= 0 and c.price is not null then round(c.units * c.price, 2) end,
      'photos', coalesce((select jsonb_agg(jsonb_build_object('file_id', ph.file_id, 'taken_at', ph.taken_at) order by ph.taken_at desc)
                          from public.meter_photos ph where ph.meter_id = c.meter_id and ph.period_month = m0), '[]'::jsonb),
      'checks', coalesce((select jsonb_agg(jsonb_build_object('read_on', mc.read_on, 'reading', mc.reading, 'note', mc.note, 'file_id', mc.file_id)
                                           order by mc.read_on desc, mc.created_at desc)
                          from public.meter_checks mc where mc.meter_id = c.meter_id and mc.read_on >= m0 and mc.read_on < m1), '[]'::jsonb)
    ) order by c.code), '[]'::jsonb) into rows from calc c;

  return jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'), 'kind', p_kind,
    'today', private.today_at(p_property),
    'read_day', pr.meter_read_day, 'bill_day', coalesce(pr.utility_notice_day, 25), 'due_day', pr.bill_due_day,
    'billing_from', to_char(pr.monthly_billing_from, 'YYYY-MM'),
    'high_factor', pr.meter_high_factor, 'low_factor', pr.meter_low_factor, 'max_units', pr.meter_max_units,
    'rooms', rows,
    'required', jsonb_array_length(rows),
    'done', (select count(*) from jsonb_array_elements(rows) x where x->>'reading_id' is not null),
    'needs_opening', (select count(*) from jsonb_array_elements(rows) x where x->>'state' = 'needs_opening'),
    'billing_required', (select count(*) from jsonb_array_elements(rows) x where (x->>'billable')::boolean),
    'billing_done', (select count(*) from jsonb_array_elements(rows) x where (x->>'billable')::boolean and x->>'reading_id' is not null),
    'bills', case when fin then (
      select jsonb_build_object('draft', count(*) filter (where status = 'draft'),
                                'issued', count(*) filter (where status not in ('draft','void')),
                                'needs_review', count(*) filter (where status = 'draft' and needs_review is not null))
      from public.invoices where property_id = p_property and kind = 'monthly' and period_month = m0) end);
end $$;

-- 12. Electricity overview of the building for one month (finance staff)
create or replace function public.electricity_overview(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; rt jsonb; rate numeric; groups jsonb; billed jsonb; sub numeric; bu numeric; ba numeric;
        mcost numeric; mu numeric; complete boolean;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  rt := private.electric_rate(p_property, m0);
  rate := (rt->>'rate')::numeric;
  bu := (rt->>'bill_units')::numeric; ba := (rt->>'bill_amount')::numeric;
  with rm as (
    select r.id, case when r.rental_mode in ('monthly','flex') then 'monthly' else r.rental_mode::text end grp
    from public.rooms r where r.property_id = p_property and r.meter_enabled),
  u as (
    select rm.grp, c.id reading_id, case when c.id is not null then private.reading_units(c.id) end units
    from rm left join public.meters mt on mt.room_id = rm.id and mt.kind = 'electric' and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular')
  select jsonb_object_agg(grp, jsonb_build_object(
           'rooms', n, 'with_units', k, 'units', s,
           'cost', case when rate is not null then round(s * rate, 2) end))
  into groups from (
    select grp, count(*) n, count(*) filter (where units is not null and units >= 0) k,
           coalesce(sum(units) filter (where units is not null and units >= 0), 0) s
    from u group by grp) g;
  groups := coalesce(groups, '{}'::jsonb);
  select coalesce(sum(units), 0), bool_and(units is not null and units >= 0) into sub, complete from (
    select case when c.id is not null then private.reading_units(c.id) end units
    from public.rooms r left join public.meters mt on mt.room_id = r.id and mt.kind = 'electric' and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular'
    where r.property_id = p_property and r.meter_enabled) x;
  select jsonb_build_object(
      'issued', coalesce(sum(il.amount) filter (where i.status not in ('draft','void')), 0),
      'draft', coalesce(sum(il.amount) filter (where i.status = 'draft'), 0),
      'units', coalesce(sum(il.quantity) filter (where i.status <> 'void'), 0))
    into billed
  from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
  where i.property_id = p_property and i.kind = 'monthly' and i.period_month = m0 and il.kind = 'electric' and i.status <> 'void';
  mu := coalesce((groups->'monthly'->>'units')::numeric, 0);
  mcost := case when rate is not null then round(mu * rate, 2) end;
  return jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'rate', rt,
    'groups', groups,
    'sub_units', sub, 'sub_complete', coalesce(complete, false),
    'main_units', bu, 'main_amount', ba,
    'unmetered_units', case when bu is not null then bu - sub end,
    'unmetered_cost', case when bu is not null and rate is not null then round((bu - sub) * rate, 2) end,
    'charged_rate', (select electric_unit_price from public.properties where id = p_property),
    'billed', billed,
    'monthly_margin', case when mcost is not null then round((billed->>'issued')::numeric + (billed->>'draft')::numeric - mcost, 2) end,
    'building_margin', case when ba is not null then round((billed->>'issued')::numeric + (billed->>'draft')::numeric - ba, 2) end);
end $$;

-- 13. Daily (Airbnb / direct) rooms: nights, occupancy, income, electricity, welcome set, room expenses, profit per month
create or replace function public.daily_room_report(p_property uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m_from date := date_trunc('month', p_from)::date; m_to date := date_trunc('month', p_to)::date; res jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_from is null or p_to is null or m_to < m_from or m_to > m_from + interval '36 months' then
    raise exception 'invalid date range' using errcode = 'P0001'; end if;
  with months as (
    select g::date m0, (g + interval '1 month')::date m1 from generate_series(m_from, m_to, interval '1 month') g),
  rooms as (
    select r.id, r.code from public.rooms r where r.property_id = p_property and r.rental_mode = 'daily'),
  stays as (   -- each room-stay with the share of its booking's money (by room-nights)
    select rr.room_id, rr.check_in_date ci, rr.check_out_date co, rv.channel::text channel, rv.gross_amount, rv.expected_net,
           (rr.check_out_date - rr.check_in_date)::numeric
             / nullif(sum(rr.check_out_date - rr.check_in_date) over (partition by rr.reservation_id), 0) share
    from public.reservation_rooms rr join public.reservations rv on rv.id = rr.reservation_id
    where rr.property_id = p_property and rr.active and rv.status not in ('cancelled','no_show')),
  cells as (
    select ro.id room_id, ro.code, mo.m0, mo.m1, (mo.m1 - mo.m0) days,
      coalesce((select sum(greatest(0, least(s.co, mo.m1) - greatest(s.ci, mo.m0))) from stays s where s.room_id = ro.id), 0) nights,
      (select coalesce(sum(case when s.gross_amount is not null then s.expected_net * s.share * greatest(0, least(s.co, mo.m1) - greatest(s.ci, mo.m0)) / (s.co - s.ci) end), 0)
         from stays s where s.room_id = ro.id) income,
      (select coalesce(sum(case when s.gross_amount is not null and s.channel = 'airbnb' then s.expected_net * s.share * greatest(0, least(s.co, mo.m1) - greatest(s.ci, mo.m0)) / (s.co - s.ci) end), 0)
         from stays s where s.room_id = ro.id) income_airbnb,
      (select count(*) from stays s where s.room_id = ro.id and s.gross_amount is null and s.ci < mo.m1 and s.co > mo.m0) missing_price,
      (select case when c.id is not null then private.reading_units(c.id) end
         from public.meters mt join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = mo.m0 and c.read_type = 'regular'
         where mt.room_id = ro.id and mt.kind = 'electric' and mt.active limit 1) units,
      private.electric_rate(p_property, mo.m0) rate,
      (select coalesce(sum(-sm.qty * coalesce(ii.avg_unit_cost, 0)), 0)
         from public.welcome_preparations wp join public.reservation_rooms rr on rr.id = wp.reservation_room_id
         join public.stock_movements sm on sm.preparation_id = wp.id and sm.type = 'consume'
         join public.inventory_items ii on ii.id = sm.item_id
         where rr.room_id = ro.id and wp.reversed_at is null and rr.check_in_date >= mo.m0 and rr.check_in_date < mo.m1) welcome,
      (select coalesce(jsonb_object_agg(category, amt), '{}'::jsonb) from (
         select t.category, sum(t.amount) amt from public.transactions t
         where t.property_id = p_property and t.room_id = ro.id and t.type = 'expense' and t.voided_at is null
           and t.occurred_on >= mo.m0 and t.occurred_on < mo.m1 group by t.category) e) expenses
    from rooms ro cross join months mo),
  rows as (
    select c.*, (c.rate->>'rate')::numeric rt,
      case when c.units is not null and c.units >= 0 and (c.rate->>'rate') is not null then round(c.units * (c.rate->>'rate')::numeric, 2) end elec,
      (select coalesce(sum(v::numeric), 0) from jsonb_each_text(c.expenses) x(k, v)) exp_total
    from cells c)
  select jsonb_build_object(
    'from', to_char(m_from, 'YYYY-MM'), 'to', to_char(m_to, 'YYYY-MM'),
    'rows', coalesce(jsonb_agg(jsonb_build_object(
       'room_id', room_id, 'code', code, 'month', to_char(m0, 'YYYY-MM'), 'days', days, 'nights', nights,
       'occupancy', round(nights::numeric / days, 4),
       'income', round(income, 2), 'income_airbnb', round(income_airbnb, 2), 'missing_price', missing_price,
       'units', units, 'rate', rt, 'rate_source', rate->>'source', 'electric', elec,
       'electric_per_night', case when elec is not null and nights > 0 then round(elec / nights, 2) end,
       'welcome', round(welcome, 2), 'expenses', expenses, 'expenses_total', exp_total,
       'profit', round(income - coalesce(elec, 0) - welcome - exp_total, 2),
       'profit_complete', elec is not null and missing_price = 0
     ) order by code, m0), '[]'::jsonb),
    'unassigned_expenses', (select coalesce(jsonb_object_agg(category, amt), '{}'::jsonb) from (
       select t.category, sum(t.amount) amt from public.transactions t
       where t.property_id = p_property and t.room_id is null and t.type = 'expense' and t.voided_at is null
         and t.category in ('cleaning','laundry','supplies') and t.occurred_on >= m_from and t.occurred_on < (m_to + interval '1 month')::date
       group by t.category) e))
  into res from rows;
  return res;
end $$;

drop trigger if exists audit_utility_bills on public.utility_bills;
create trigger audit_utility_bills after insert or update or delete on public.utility_bills
  for each row execute function private.audit_row();
drop trigger if exists audit_meter_checks on public.meter_checks;
create trigger audit_meter_checks after insert or update or delete on public.meter_checks
  for each row execute function private.audit_row();

revoke all on function private.electric_rate(uuid, date) from public, anon, authenticated;
revoke all on function public.save_utility_bill(uuid, jsonb), public.void_utility_bill(uuid, text),
  public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.save_meter_check(uuid, uuid, date, numeric, text, text, text),
  public.meter_round(uuid, date, text), public.electricity_overview(uuid, date), public.daily_room_report(uuid, date, date),
  public.record_expense(uuid, jsonb), public.generate_bills(uuid, date) from public, anon;
grant execute on function public.save_utility_bill(uuid, jsonb), public.void_utility_bill(uuid, text),
  public.save_meter_reading(uuid, date, uuid, text, numeric, text, jsonb, text, text),
  public.save_meter_check(uuid, uuid, date, numeric, text, text, text),
  public.meter_round(uuid, date, text), public.electricity_overview(uuid, date), public.daily_room_report(uuid, date, date),
  public.record_expense(uuid, jsonb), public.generate_bills(uuid, date) to authenticated;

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

-- ===== 20261231000021_promptpay.sql =====
-- =====================================================================
-- HostFlow · Phase B: PromptPay QR on bills
--   * the owner types the PromptPay number and the receiver name the bank shows,
--     scans a 1-baht test QR with their own bank app, then confirms; only then do tenants see a QR
--   * changing the number always removes the confirmation (no silent switch of where money goes)
--   * a QR is only a way to pay: showing or scanning it never marks a bill as paid
--   * the number may only be changed through these functions, and every change is in the audit log
-- =====================================================================

alter table public.properties
  add column if not exists promptpay_id           text check (promptpay_id ~ '^([0-9]{10}|[0-9]{13}|[0-9]{15})$'),
  add column if not exists promptpay_name         text check (char_length(promptpay_name) between 1 and 80),
  add column if not exists promptpay_confirmed_at timestamptz,
  add column if not exists promptpay_confirmed_by uuid;

-- Direct updates of these columns are refused; only set_promptpay / confirm_promptpay may change them.
create or replace function private.promptpay_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.promptpay_id, new.promptpay_name, new.promptpay_confirmed_at, new.promptpay_confirmed_by)
     is distinct from (old.promptpay_id, old.promptpay_name, old.promptpay_confirmed_at, old.promptpay_confirmed_by)
     and coalesce(current_setting('hostflow.promptpay', true), '') <> '1' then
    raise exception 'use the PromptPay settings to change this' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists promptpay_guard on public.properties;
create trigger promptpay_guard before update on public.properties for each row execute function private.promptpay_guard();

-- Save (or clear with null) the number and name. Owner, or an admin with the settings permission.
create or replace function public.set_promptpay(p_property uuid, p_id text, p_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare v text := regexp_replace(coalesce(p_id, ''), '[^0-9]', '', 'g'); n text := nullif(btrim(coalesce(p_name, '')), ''); old record;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  if v = '' then v := null; n := null;
  elsif v !~ '^([0-9]{10}|[0-9]{13}|[0-9]{15})$' then raise exception 'invalid promptpay' using errcode = 'P0001';
  elsif v ~ '^[0-9]{10}$' and v !~ '^0[689]' then raise exception 'invalid promptpay' using errcode = 'P0001';
  elsif n is null or char_length(n) > 80 then raise exception 'please enter the receiver name' using errcode = 'P0001';
  end if;
  select promptpay_id, promptpay_name into old from public.properties where id = p_property for update;
  perform set_config('hostflow.promptpay', '1', true);
  update public.properties set promptpay_id = v, promptpay_name = n,
    promptpay_confirmed_at = case when v is not distinct from old.promptpay_id and n is not distinct from old.promptpay_name then promptpay_confirmed_at end,
    promptpay_confirmed_by = case when v is not distinct from old.promptpay_id and n is not distinct from old.promptpay_name then promptpay_confirmed_by end
   where id = p_property;
  perform set_config('hostflow.promptpay', '', true);
  perform private.audit(p_property, 'promptpay_set', 'property', p_property::text,
    jsonb_build_object('id_end', right(old.promptpay_id, 4), 'name', old.promptpay_name),
    jsonb_build_object('id_end', right(v, 4), 'name', n));
end $$;

-- The owner confirms after scanning the test QR. p_id must match the saved number (so a change in between is caught).
create or replace function public.confirm_promptpay(p_property uuid, p_id text)
returns void language plpgsql security definer set search_path = '' as $$
declare cur text;
begin
  if not private.is_owner(p_property) then raise exception 'only the owner can confirm the PromptPay number' using errcode = '42501'; end if;
  select promptpay_id into cur from public.properties where id = p_property for update;
  if cur is null or cur <> regexp_replace(coalesce(p_id, ''), '[^0-9]', '', 'g') then
    raise exception 'the PromptPay number changed, check it again' using errcode = 'P0001'; end if;
  perform set_config('hostflow.promptpay', '1', true);
  update public.properties set promptpay_confirmed_at = now(), promptpay_confirmed_by = auth.uid() where id = p_property;
  perform set_config('hostflow.promptpay', '', true);
  perform private.audit(p_property, 'promptpay_confirm', 'property', p_property::text, null, jsonb_build_object('id_end', right(cur, 4)));
end $$;

revoke all on function public.set_promptpay(uuid, text, text) from public, anon;
revoke all on function public.confirm_promptpay(uuid, text) from public, anon;
grant execute on function public.set_promptpay(uuid, text, text) to authenticated;
grant execute on function public.confirm_promptpay(uuid, text) to authenticated;

-- Tenant bill link: add the PromptPay number and name, only when the owner has confirmed them.
create or replace function public.bill_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; v jsonb;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  update public.bill_links set opened_at = coalesce(opened_at, now()) where id = b.id;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', rm.code, 'pay_to', p.pay_to, 'note', p.bill_note,
    'promptpay', case when p.promptpay_confirmed_at is not null and p.promptpay_id is not null
                      then jsonb_build_object('id', p.promptpay_id, 'name', p.promptpay_name) end,
    'bills', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'number', i.invoice_no, 'period_month', i.period_month,
                'issue_date', i.issue_date, 'due_date', i.due_date, 'status', i.status, 'total', i.total, 'paid', i.paid,
                'balance', i.total - i.paid, 'lines', i.snapshot->'lines') order by i.period_month desc nulls last, i.issue_date desc)
              from public.invoices i where i.lease_id = b.lease_id and i.status in ('issued','partial','paid')
                and i.issue_date > private.today_at(b.property_id) - 370), '[]'::jsonb),
    'slips', coalesce((select jsonb_agg(jsonb_build_object('amount', s.amount, 'transfer_date', s.transfer_date, 'status', s.status,
                'reject_reason', s.reject_reason, 'submitted_at', s.submitted_at) order by s.submitted_at desc)
              from public.payment_slips s where s.lease_id = b.lease_id and s.submitted_at > now() - interval '120 days'), '[]'::jsonb))
    into v
    from public.leases l join public.properties p on p.id = l.property_id join public.rooms rm on rm.id = l.room_id
   where l.id = b.lease_id;
  return v;
end $$;

-- ===== 20270101000022_tm30_nationality.sql =====
-- =====================================================================
-- HostFlow · TM.30 by nationality, person by person (2026-12-21)
--   Rule: TM.30 is decided for each person from that person's own nationality,
--   never from the main booker. Same rule for Airbnb, direct bookings and
--   monthly tenants.
--     THA            -> no TM.30 item, no TM.30 alert
--     other ISO-3    -> TM.30 item with the 24-hour deadline (unchanged)
--     not known yet  -> NEW status 'need_nationality': listed separately so the
--                       owner confirms the nationality. It is not counted as a
--                       TM.30 report or as overdue, and HostFlow never guesses it.
--   Adds set_guest_nationality() so the owner can confirm many people at once.
-- Nothing here changes or deletes stored guests, bills or reports.
-- =====================================================================

create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA')
union all
select g.property_id, null::uuid, g.id, t.id, l.moved_in_at, (l.moved_in_at + interval '24 hours'),
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when d.passport_last4 is null or d.entry_date is null then 'waiting_info'
         else 'ready'
       end,
       l.id
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

-- Confirm the nationality of one or more people of this property (e.g. tick 10 tenants -> "Thai").
-- Needs 'guests' or 'tm30'. Every person must belong to the property. Audited per person.
create or replace function public.set_guest_nationality(p_property uuid, p_guests uuid[], p_nationality text)
returns int language plpgsql security definer set search_path = '' as $$
declare nat text := upper(btrim(coalesce(p_nationality, ''))); n int := 0; g record;
begin
  if not (private.can(p_property, 'guests') or private.can(p_property, 'tm30')) then
    raise exception 'forbidden' using errcode = '42501'; end if;
  if nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if p_guests is null or cardinality(p_guests) = 0 or cardinality(p_guests) > 200 then
    raise exception 'please choose at least one person' using errcode = 'P0001'; end if;
  if exists (select 1 from unnest(p_guests) x(id) where not exists
              (select 1 from public.guests gu where gu.id = x.id and gu.property_id = p_property)) then
    raise exception 'guest not found' using errcode = 'P0002'; end if;
  for g in select id, nationality from public.guests where property_id = p_property and id = any(p_guests) loop
    if g.nationality is distinct from nat then
      update public.guests set nationality = nat where id = g.id;
      perform private.audit(p_property, 'set_guest_nationality', 'guests', g.id::text,
        jsonb_build_object('nationality', g.nationality), jsonb_build_object('nationality', nat));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

revoke all on function public.set_guest_nationality(uuid, uuid[], text) from public, anon;
grant execute on function public.set_guest_nationality(uuid, uuid[], text) to authenticated;

-- ===== 20270102000023_phase_c.sql =====
-- =====================================================================
-- HostFlow · Phase C · daily building work + tenant page (2026-12-21)
--   * Repairs (photo, status, cost -> expense in category 'repair')
--   * Parcels (log, tenant sees "waiting", mark picked up)
--   * Announcements (shown on the tenant page while active)
--   * Tenant page: opened only with the tenant's private bill link (the token is the proof of who they are)
--   * Room door QR: a public code per room. It shows ONLY the property name and room number and lets
--     anyone report a repair (rate limited). No name, amount, contract or code is ever shown from it.
-- Costs: 0 baht (the owner prints the QR stickers).
-- Nothing here changes bills, money rules or existing data.
-- =====================================================================

-- 1. Private photo kind for repairs ------------------------------------
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check
  check (kind in ('slip','id_photo','contract','meter_photo','brand_image','repair_photo'));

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
                    when 'repair_photo' then private.is_member(f.property_id)
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  if f.kind <> 'brand_image' then
    perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  end if;
  return jsonb_build_object('mime', f.mime, 'kind', f.kind,
                            'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- 2. Tables ------------------------------------------------------------
create table public.maintenance_requests (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  room_id        uuid,
  lease_id       uuid,
  source         text not null check (source in ('staff','tenant','door')),
  title          text not null check (length(btrim(title)) between 1 and 120),
  detail         text check (detail is null or length(detail) <= 1000),
  status         text not null default 'new' check (status in ('new','in_progress','done','cancelled')),
  photo_file_id  uuid,
  cost           numeric(12,2) check (cost is null or cost > 0),
  expense_txn_id uuid,
  staff_note     text check (staff_note is null or length(staff_note) <= 500),
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  resolved_at    timestamptz,
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, photo_file_id) references public.secure_files(property_id, id)
);
create index on public.maintenance_requests (property_id, status, created_at desc);

create table public.parcels (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  room_id      uuid not null,
  lease_id     uuid,
  carrier      text check (carrier is null or length(carrier) <= 60),
  note         text check (note is null or length(note) <= 200),
  arrived_at   timestamptz not null default now(),
  picked_up_at timestamptz,
  created_by   uuid default auth.uid(),
  foreign key (property_id, room_id) references public.rooms(property_id, id),
  foreign key (property_id, lease_id) references public.leases(property_id, id)
);
create index on public.parcels (property_id, picked_up_at, arrived_at desc);

create table public.announcements (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  title       text not null check (length(btrim(title)) between 1 and 120),
  body        text not null check (length(btrim(body)) between 1 and 2000),
  starts_on   date not null,
  ends_on     date,
  published   boolean not null default true,
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  check (ends_on is null or ends_on >= starts_on)
);
create index on public.announcements (property_id, published, starts_on desc);

alter table public.rooms add column if not exists door_code text;
create unique index if not exists rooms_door_code_key on public.rooms (door_code) where door_code is not null;

-- RLS: read through policies, write only through the functions below
alter table public.maintenance_requests enable row level security;
alter table public.maintenance_requests force row level security;
alter table public.parcels enable row level security;
alter table public.parcels force row level security;
alter table public.announcements enable row level security;
alter table public.announcements force row level security;
create policy mr_read on public.maintenance_requests for select to authenticated using (private.is_member(property_id));
create policy parcels_read on public.parcels for select to authenticated using (private.is_member(property_id));
create policy ann_read on public.announcements for select to authenticated using (private.is_member(property_id));
revoke insert, update, delete on public.maintenance_requests, public.parcels, public.announcements from authenticated, anon;
revoke all on public.maintenance_requests, public.parcels, public.announcements from anon;
grant select on public.maintenance_requests, public.parcels, public.announcements to authenticated;

create trigger audit_maintenance_requests after insert or update or delete on public.maintenance_requests
  for each row execute function private.audit_row();
create trigger audit_parcels after insert or update or delete on public.parcels
  for each row execute function private.audit_row();
create trigger audit_announcements after insert or update or delete on public.announcements
  for each row execute function private.audit_row();

-- helper: the lease living in a room now (active / notice)
create or replace function private.current_lease(p_room uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select id from public.leases where room_id = p_room and status in ('active','notice') order by start_date desc limit 1
$$;

-- 3. Staff: repairs ------------------------------------------------------
-- p: {room_id?, title, detail?, photo_b64?, photo_mime?}
create or replace function public.repair_create(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rid uuid := private.try_uuid(nullif(p->>'room_id','')); fid uuid; mid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if rid is not null and not exists (select 1 from public.rooms where id = rid and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  fid := private.store_file(p_property, 'repair_photo', p->>'photo_mime', p->>'photo_b64', null);
  insert into public.maintenance_requests(property_id, room_id, lease_id, source, title, detail, photo_file_id)
  values (p_property, rid, case when rid is not null then private.current_lease(rid) end, 'staff',
          left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), fid)
  returning id into mid;
  return mid;
end $$;

-- p: {status?, staff_note?}
create or replace function public.repair_update(p_id uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare m record; st text := nullif(p->>'status','');
begin
  select * into m from public.maintenance_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(m.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if st is not null and st not in ('new','in_progress','done','cancelled') then raise exception 'invalid status' using errcode = 'P0001'; end if;
  update public.maintenance_requests set
    status = coalesce(st, status),
    staff_note = case when p ? 'staff_note' then nullif(left(btrim(p->>'staff_note'), 500), '') else staff_note end,
    resolved_at = case when coalesce(st, status) in ('done','cancelled') then coalesce(resolved_at, now()) else null end,
    updated_at = now()
  where id = m.id;
end $$;

-- Record the repair cost as an expense (category 'repair', same room). Once per request unless that expense was voided.
create or replace function public.repair_cost(p_id uuid, p_amount numeric, p_date date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare m record; tid uuid;
begin
  select * into m from public.maintenance_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(m.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if m.expense_txn_id is not null and exists (select 1 from public.transactions where id = m.expense_txn_id and voided_at is null) then
    raise exception 'repair cost already recorded' using errcode = 'P0001'; end if;
  tid := public.record_expense(m.property_id, jsonb_build_object('category', 'repair', 'amount', p_amount, 'occurred_on', p_date,
           'note', left('งานซ่อม: ' || m.title, 200), 'idempotency_key', gen_random_uuid(), 'room_id', m.room_id));
  update public.maintenance_requests set cost = p_amount, expense_txn_id = tid, updated_at = now() where id = m.id;
  return tid;
end $$;

-- 4. Staff: parcels ------------------------------------------------------
create or replace function public.parcel_add(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare rid uuid := private.try_uuid(p->>'room_id'); pid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if rid is null or not exists (select 1 from public.rooms where id = rid and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  insert into public.parcels(property_id, room_id, lease_id, carrier, note)
  values (p_property, rid, private.current_lease(rid), nullif(left(btrim(p->>'carrier'), 60), ''), nullif(left(btrim(p->>'note'), 200), ''))
  returning id into pid;
  return pid;
end $$;

create or replace function public.parcel_pickup(p_id uuid, p_undo boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare x record;
begin
  select * into x from public.parcels where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_member(x.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.parcels set picked_up_at = case when p_undo then null else coalesce(picked_up_at, now()) end where id = x.id;
end $$;

-- 5. Staff: announcements (settings permission) -------------------------
-- p: {id?, title, body, starts_on, ends_on?, published}
create or replace function public.announcement_save(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare aid uuid := private.try_uuid(nullif(p->>'id','')); s date; e date;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin s := coalesce(nullif(p->>'starts_on','')::date, private.today_at(p_property)); e := nullif(p->>'ends_on','')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if e is not null and e < s then raise exception 'end date is before start date' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p->>'title',''))) = 0 or length(btrim(coalesce(p->>'body',''))) = 0 then
    raise exception 'title and message are required' using errcode = 'P0001'; end if;
  if aid is null then
    insert into public.announcements(property_id, title, body, starts_on, ends_on, published)
    values (p_property, left(btrim(p->>'title'), 120), left(btrim(p->>'body'), 2000), s, e, coalesce((p->>'published')::boolean, true))
    returning id into aid;
  else
    update public.announcements set title = left(btrim(p->>'title'), 120), body = left(btrim(p->>'body'), 2000), starts_on = s, ends_on = e,
      published = coalesce((p->>'published')::boolean, published)
    where id = aid and property_id = p_property;
    if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  end if;
  return aid;
end $$;

-- 6. Door QR codes -------------------------------------------------------
-- Give every monthly room a door code (keeps existing ones). p_room + p_rotate: make a new code for one room
-- (the old sticker stops working at once).
create or replace function public.door_codes(p_property uuid, p_room uuid default null, p_rotate boolean default false)
returns int language plpgsql security definer set search_path = '' as $$
declare r record; n int := 0;
begin
  if not private.can(p_property, 'settings') then raise exception 'forbidden' using errcode = '42501'; end if;
  for r in select id, door_code from public.rooms where property_id = p_property
             and (p_room is null or id = p_room) and rental_mode in ('monthly','flex') and status <> 'inactive' loop
    if r.door_code is null or (p_rotate and p_room is not null) then
      update public.rooms set door_code = upper(encode(extensions.gen_random_bytes(6), 'hex')) where id = r.id;
      n := n + 1;
    end if;
  end loop;
  perform private.audit(p_property, 'door_codes', 'rooms', coalesce(p_room::text, 'all'), null, jsonb_build_object('changed', n, 'rotate', p_rotate));
  return n;
end $$;

-- Public (anon). Shows ONLY the property name and the room number.
create or replace function public.door_open(p_code text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  if coalesce(p_code, '') !~ '^[0-9A-F]{12}$' then return jsonb_build_object('ok', false); end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', r.code) into v
    from public.rooms r join public.properties p on p.id = r.property_id where r.door_code = p_code;
  return coalesce(v, jsonb_build_object('ok', false));
end $$;

-- Public (anon) repair report from the door QR. Not verified, so it is marked 'door' and rate limited.
-- p: {title, detail?}
create or replace function public.door_repair(p_code text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  if coalesce(p_code, '') !~ '^[0-9A-F]{12}$' then return jsonb_build_object('ok', false); end if;
  select * into r from public.rooms where door_code = p_code for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where room_id = r.id and source = 'door' and created_at > now() - interval '24 hours') >= 3
     or (select count(*) from public.maintenance_requests where property_id = r.property_id and source = 'door' and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'too many reports, please try later' using errcode = 'P0001'; end if;
  insert into public.maintenance_requests(property_id, room_id, source, title, detail, created_by)
  values (r.property_id, r.id, 'door', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), null);
  perform private.notify(r.property_id, 'settings', 'repair_reported', jsonb_build_object('room', r.code, 'source', 'door'));
  return jsonb_build_object('ok', true);
end $$;

-- 7. Tenant page (the private bill link token) ---------------------------
create or replace function public.portal_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; v jsonb; today date;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  today := private.today_at(b.property_id);
  select jsonb_build_object('ok', true,
    'contract', jsonb_build_object('start_date', l.start_date, 'end_date', l.end_date, 'move_out_date', l.move_out_date,
                  'monthly_rent', l.monthly_rent, 'deposit', l.deposit_amount, 'due_day', l.due_day, 'status', l.status),
    'announcements', coalesce((select jsonb_agg(jsonb_build_object('title', a.title, 'body', a.body, 'starts_on', a.starts_on) order by a.starts_on desc)
                  from public.announcements a where a.property_id = b.property_id and a.published
                    and a.starts_on <= today and (a.ends_on is null or a.ends_on >= today)), '[]'::jsonb),
    'parcels', coalesce((select jsonb_agg(jsonb_build_object('arrived_at', x.arrived_at, 'carrier', x.carrier) order by x.arrived_at desc)
                  from public.parcels x where x.room_id = l.room_id and x.picked_up_at is null
                    and (x.lease_id is null or x.lease_id = l.id) and x.arrived_at > now() - interval '60 days'), '[]'::jsonb),
    'repairs', coalesce((select jsonb_agg(jsonb_build_object('title', m.title, 'status', m.status, 'created_at', m.created_at) order by m.created_at desc)
                  from public.maintenance_requests m where m.lease_id = l.id and m.created_at > now() - interval '180 days'), '[]'::jsonb))
    into v from public.leases l where l.id = b.lease_id;
  return v;
end $$;

-- p: {title, detail?, photo_b64?, photo_mime?}
create or replace function public.portal_repair(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; l record; fid uuid;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now()
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  select * into l from public.leases where id = b.lease_id;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where lease_id = l.id and status in ('new','in_progress')) >= 5 then
    raise exception 'too many open repair requests' using errcode = 'P0001'; end if;
  fid := private.store_file(b.property_id, 'repair_photo', p->>'photo_mime', p->>'photo_b64', null);
  insert into public.maintenance_requests(property_id, room_id, lease_id, source, title, detail, photo_file_id, created_by)
  values (b.property_id, l.room_id, l.id, 'tenant', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), fid, null);
  perform private.notify(b.property_id, 'settings', 'repair_reported', jsonb_build_object('source', 'tenant'));
  return jsonb_build_object('ok', true);
end $$;

-- 8. Grants --------------------------------------------------------------
revoke all on function private.current_lease(uuid) from public, anon, authenticated;
revoke all on function public.repair_create(uuid, jsonb), public.repair_update(uuid, jsonb), public.repair_cost(uuid, numeric, date),
  public.parcel_add(uuid, jsonb), public.parcel_pickup(uuid, boolean), public.announcement_save(uuid, jsonb),
  public.door_codes(uuid, uuid, boolean), public.door_open(text), public.door_repair(text, jsonb),
  public.portal_open(text), public.portal_repair(text, jsonb) from public;
grant execute on function public.repair_create(uuid, jsonb), public.repair_update(uuid, jsonb), public.repair_cost(uuid, numeric, date),
  public.parcel_add(uuid, jsonb), public.parcel_pickup(uuid, boolean), public.announcement_save(uuid, jsonb),
  public.door_codes(uuid, uuid, boolean) to authenticated;
grant execute on function public.door_open(text), public.door_repair(text, jsonb), public.portal_open(text), public.portal_repair(text, jsonb)
  to anon, authenticated;

-- ===== 20270103000024_line.sql =====
-- =====================================================================
-- HostFlow · LINE: send bills and reminders to monthly tenants (2026-12-21)
--   * A tenant links their LINE from their own private bill page: they get a one-time code (30 min)
--     and send it to the property's LINE Official Account. The webhook (signature checked) claims it.
--   * Staff with finance_edit queue a bill / reminder; the server pushes it and records the result.
--   * Never twice the same kind for the same bill on the same day. Every send is logged.
--   * The app only really sends when it runs in production with LINE sending switched on;
--     otherwise each send is recorded as 'simulated' (no message leaves).
-- Costs: LINE OA free plan (300 pushed messages a month). Nothing here changes bills or money.
-- =====================================================================

create table public.line_contacts (
  id           uuid primary key default gen_random_uuid(),
  property_id  uuid not null references public.properties(id) on delete cascade,
  lease_id     uuid not null,
  line_user_id text not null check (line_user_id ~ '^U[0-9a-f]{32}$'),
  linked_at    timestamptz not null default now(),
  unlinked_at  timestamptz,
  unlink_reason text,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade
);
create unique index line_contacts_one_live on public.line_contacts (lease_id) where unlinked_at is null;
create index on public.line_contacts (line_user_id) where unlinked_at is null;

create table public.line_link_codes (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  lease_id    uuid not null,
  code_hash   bytea not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now(),
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade
);

create table public.line_messages (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  lease_id    uuid not null,
  invoice_id  uuid not null,
  kind        text not null check (kind in ('bill','reminder')),
  sent_on     date not null,
  status      text not null default 'pending' check (status in ('pending','sent','simulated','failed')),
  error       text check (error is null or length(error) <= 300),
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  finished_at timestamptz,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, invoice_id) references public.invoices(property_id, id)
);
-- the same bill never gets the same kind of message twice on one day (a failed try can be repeated)
create unique index line_messages_once_a_day on public.line_messages (invoice_id, kind, sent_on) where status <> 'failed';

alter table public.line_contacts enable row level security;   alter table public.line_contacts force row level security;
alter table public.line_link_codes enable row level security; alter table public.line_link_codes force row level security;
alter table public.line_messages enable row level security;   alter table public.line_messages force row level security;
create policy line_contacts_read on public.line_contacts for select to authenticated using (private.can(property_id, 'finance_view'));
create policy line_messages_read on public.line_messages for select to authenticated using (private.can(property_id, 'finance_view'));
revoke all on public.line_contacts, public.line_link_codes, public.line_messages from anon, authenticated;
grant select on public.line_contacts, public.line_messages to authenticated;

create trigger audit_line_contacts after insert or update or delete on public.line_contacts for each row execute function private.audit_row();

-- Tenant (anon, with their private bill token): get a one-time code to send to the LINE OA.
create or replace function public.line_link_code(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; code text;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  if (select count(*) from public.line_link_codes where lease_id = b.lease_id and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'too many codes, please try later' using errcode = 'P0001'; end if;
  code := 'HF-' || upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 8));
  insert into public.line_link_codes(property_id, lease_id, code_hash, expires_at)
  values (b.property_id, b.lease_id, private.token_hash(code), now() + interval '30 minutes');
  return jsonb_build_object('ok', true, 'code', code);
end $$;

-- Tenant (anon): is this lease linked to LINE?
create or replace function public.line_status(p_token text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'linked', exists (select 1 from public.line_contacts where lease_id = b.lease_id and unlinked_at is null));
end $$;

-- Webhook (server, after checking LINE's signature): claim a code for a LINE user. Returns the room only.
create or replace function public.line_link_claim(p_code text, p_user text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c record; room text;
begin
  if coalesce(p_code, '') !~ '^HF-[0-9A-F]{8}$' or coalesce(p_user, '') !~ '^U[0-9a-f]{32}$' then return jsonb_build_object('ok', false); end if;
  select * into c from public.line_link_codes where code_hash = private.token_hash(p_code) for update;
  if not found or c.used_at is not null or c.expires_at < now() then return jsonb_build_object('ok', false); end if;
  update public.line_link_codes set used_at = now() where id = c.id;
  update public.line_contacts set unlinked_at = now(), unlink_reason = 'relinked' where lease_id = c.lease_id and unlinked_at is null;
  insert into public.line_contacts(property_id, lease_id, line_user_id) values (c.property_id, c.lease_id, p_user);
  select r.code into room from public.leases l join public.rooms r on r.id = l.room_id where l.id = c.lease_id;
  perform private.notify(c.property_id, 'finance_view', 'line_linked', jsonb_build_object('room', room));
  return jsonb_build_object('ok', true, 'room', room);
end $$;

-- Webhook: the user blocked / removed the OA. Stop sending to them.
create or replace function public.line_unfollow(p_user text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_user, '') !~ '^U[0-9a-f]{32}$' then return; end if;
  update public.line_contacts set unlinked_at = now(), unlink_reason = 'unfollowed' where line_user_id = p_user and unlinked_at is null;
end $$;

-- Staff: unlink a tenant's LINE.
create or replace function public.line_unlink(p_lease uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.line_contacts set unlinked_at = now(), unlink_reason = 'staff' where lease_id = l.id and unlinked_at is null;
end $$;

-- Staff: reserve one send. Returns what the message needs, or why it can't be sent.
create or replace function public.line_queue(p_invoice uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare i record; c record; mid uuid; today date; bal numeric; room text;
begin
  if p_kind not in ('bill','reminder') then raise exception 'invalid kind' using errcode = 'P0001'; end if;
  select * into i from public.invoices where id = p_invoice;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.kind <> 'monthly' or i.lease_id is null or i.status not in ('issued','partial') then return jsonb_build_object('ok', false, 'why', 'not_open'); end if;
  bal := round(i.total - i.paid, 2);
  if bal <= 0 then return jsonb_build_object('ok', false, 'why', 'paid'); end if;
  select * into c from public.line_contacts where lease_id = i.lease_id and unlinked_at is null;
  if not found then return jsonb_build_object('ok', false, 'why', 'not_linked'); end if;
  today := private.today_at(i.property_id);
  begin
    insert into public.line_messages(property_id, lease_id, invoice_id, kind, sent_on) values (i.property_id, i.lease_id, i.id, p_kind, today)
    returning id into mid;
  exception when unique_violation then return jsonb_build_object('ok', false, 'why', 'already_today'); end;
  select r.code into room from public.leases l join public.rooms r on r.id = l.room_id where l.id = i.lease_id;
  return jsonb_build_object('ok', true, 'message_id', mid, 'to', c.line_user_id, 'lease_id', i.lease_id, 'room', room,
    'invoice_no', i.invoice_no, 'period_month', i.period_month, 'due_date', i.due_date, 'balance', bal,
    'property', (select name from public.properties where id = i.property_id));
end $$;

-- Staff: record how the send went.
create or replace function public.line_done(p_message uuid, p_status text, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare m record;
begin
  if p_status not in ('sent','simulated','failed') then raise exception 'invalid status' using errcode = 'P0001'; end if;
  select * into m from public.line_messages where id = p_message for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(m.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if m.status <> 'pending' then raise exception 'already finished' using errcode = 'P0001'; end if;
  update public.line_messages set status = p_status, error = left(p_error, 300), finished_at = now() where id = m.id;
  perform private.audit(m.property_id, 'line_' || m.kind, 'invoices', m.invoice_id::text, null, jsonb_build_object('status', p_status));
end $$;

revoke all on function public.line_link_code(text), public.line_status(text), public.line_link_claim(text, text), public.line_unfollow(text),
  public.line_unlink(uuid), public.line_queue(uuid, text), public.line_done(uuid, text, text) from public;
grant execute on function public.line_link_code(text), public.line_status(text), public.line_link_claim(text, text), public.line_unfollow(text) to anon, authenticated;
grant execute on function public.line_unlink(uuid), public.line_queue(uuid, text), public.line_done(uuid, text, text) to authenticated;

-- ===== 20270104000025_single_property.sql =====
-- Single-property mode: this installation serves Ban Rim Nam Apartment only.
-- The multi-property tables (organizations, properties, memberships) stay as they are for the SaaS later;
-- this migration only closes "create a new property" and adds a members-by-approval flow.
-- No existing row is changed or deleted.

-- 1. One-row settings table ----------------------------------------------------------------
create table if not exists public.app_settings (
  id               boolean primary key default true check (id),
  single_property  boolean not null default true,
  primary_property uuid references public.properties(id) on delete set null,
  updated_at       timestamptz not null default now()
);
alter table public.app_settings enable row level security;
alter table public.app_settings force row level security;
revoke all on public.app_settings from public, anon, authenticated;

-- The primary property is the oldest real (non-demo) property, or the oldest one in a demo-only database.
insert into public.app_settings(id, primary_property)
select true, coalesce(
  (select id from public.properties where not is_demo order by created_at limit 1),
  (select id from public.properties order by created_at limit 1))
on conflict (id) do nothing;

create or replace function private.primary_property()
returns uuid language sql stable security definer set search_path = '' as $$
  select primary_property from public.app_settings where id
$$;

-- 2. Creating a property: closed once one exists (checked in the database, not only by hiding a button) ----
create or replace function public.create_property(p_name text, p_province text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); org uuid; prop uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if coalesce((select single_property from public.app_settings where id), true)
     and exists (select 1 from public.properties) then
    raise exception 'single property: creating a new property is closed' using errcode = '42501';
  end if;
  if coalesce(btrim(p_name), '') = '' then raise exception 'property name is required' using errcode = '22023'; end if;
  if exists (select 1 from public.memberships where user_id = uid and role = 'owner') then
    raise exception 'this account already owns a property' using errcode = 'P0001';
  end if;
  insert into public.organizations(name) values (btrim(p_name)) returning id into org;
  insert into public.properties(organization_id, name, province, is_demo)
    values (org, btrim(p_name), nullif(btrim(p_province), ''), false) returning id into prop;
  insert into public.memberships(property_id, user_id, role) values (prop, uid, 'owner');
  insert into public.app_settings(id, primary_property) values (true, prop)
    on conflict (id) do update set primary_property = coalesce(public.app_settings.primary_property, excluded.primary_property);
  perform private.audit(prop, 'create_property', 'properties', prop::text, null, null);
  return prop;
end $$;

-- What a signed-in person without a property may do next: true only while the database has no property at all.
create or replace function public.can_create_property()
returns boolean language sql stable security definer set search_path = '' as $$
  select not (coalesce((select single_property from public.app_settings where id), true)
              and exists (select 1 from public.properties))
$$;

-- 3. Access requests: a new account asks to join; only the Owner approves -----------------------
create table if not exists public.access_requests (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  user_id     uuid not null unique references auth.users(id) on delete cascade,
  full_name   text not null check (length(btrim(full_name)) between 1 and 100),
  phone       text check (phone is null or length(phone) <= 30),
  wanted      text not null check (wanted in ('housekeeping','admin')),
  note        text check (note is null or length(note) <= 300),
  status      text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by  uuid,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);
alter table public.access_requests enable row level security;
alter table public.access_requests force row level security;
drop policy if exists access_requests_read on public.access_requests;
create policy access_requests_read on public.access_requests for select to authenticated
  using (user_id = auth.uid() or private.is_owner(property_id));
revoke all on public.access_requests from public, anon, authenticated;
grant select on public.access_requests to authenticated;

create or replace function public.request_access(p_full_name text, p_phone text, p_wanted text, p_note text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); prop uuid := private.primary_property(); rid uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if prop is null then raise exception 'no property yet' using errcode = 'P0002'; end if;
  if exists (select 1 from public.memberships where user_id = uid) then raise exception 'already a member' using errcode = 'P0001'; end if;
  if p_wanted not in ('housekeeping','admin') then raise exception 'invalid role' using errcode = '22023'; end if;
  if coalesce(btrim(p_full_name), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  insert into public.access_requests(property_id, user_id, full_name, phone, wanted, note)
  values (prop, uid, btrim(p_full_name), nullif(btrim(p_phone), ''), p_wanted, nullif(btrim(p_note), ''))
  on conflict (user_id) do update
    set full_name = excluded.full_name, phone = excluded.phone, wanted = excluded.wanted, note = excluded.note,
        status = 'pending', decided_by = null, decided_at = null, created_at = now()
    where public.access_requests.status <> 'approved'
  returning id into rid;
  if rid is null then raise exception 'already approved' using errcode = 'P0001'; end if;
  perform private.audit(prop, 'request_access', 'access_requests', rid::text, null, jsonb_build_object('wanted', p_wanted));
  return rid;
end $$;

-- Owner decides. Approving adds the person as Admin (with the chosen permission flags) or Staff/Housekeeping.
create or replace function public.decide_access_request(p_id uuid, p_approve boolean, p_role public.member_role, p_permissions jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.access_requests;
begin
  select * into r from public.access_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(r.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'pending' then raise exception 'already decided' using errcode = 'P0001'; end if;
  if p_approve then
    if p_role is null or p_role = 'owner' then raise exception 'choose Admin or Staff' using errcode = '22023'; end if;
    insert into public.memberships(property_id, user_id, role, permissions)
    values (r.property_id, r.user_id, p_role,
            case when p_role = 'admin' then private.clean_permissions(coalesce(p_permissions, '{}'::jsonb)) else '{}'::jsonb end)
    on conflict do nothing;
  end if;
  update public.access_requests set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform private.audit(r.property_id, case when p_approve then 'approve_access' else 'reject_access' end,
                        'access_requests', p_id::text, null, jsonb_build_object('role', p_role));
end $$;

-- 4. Branding on the sign-in page (before anyone signs in) ----------------------------------------
-- Only the primary property's name and its logo / English logo / cover picture. Nothing else is exposed.
create or replace function public.brand_info()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', p.name,
           'images', coalesce((select jsonb_agg(i.slot) from public.property_images i
                               where i.property_id = p.id and i.slot in ('logo','logo_en','cover')), '[]'::jsonb))
  from public.properties p where p.id = private.primary_property()
$$;

create or replace function public.brand_image(p_slot text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare f record;
begin
  if p_slot not in ('logo','logo_en','cover') then raise exception 'not found' using errcode = 'P0002'; end if;
  select s.id, s.mime, s.data_enc into f
  from public.property_images i join public.secure_files s on s.id = i.file_id
  where i.property_id = private.primary_property() and i.slot = p_slot and i.room_id is null
  limit 1;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', f.id, 'mime', f.mime,
                            'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

revoke all on function private.primary_property() from public, anon, authenticated;
revoke all on function public.can_create_property() from public, anon;
revoke all on function public.request_access(text, text, text, text) from public, anon;
revoke all on function public.decide_access_request(uuid, boolean, public.member_role, jsonb) from public, anon;
revoke all on function public.brand_info() from public;
revoke all on function public.brand_image(text) from public;
grant execute on function public.can_create_property() to authenticated;
grant execute on function public.request_access(text, text, text, text) to authenticated;
grant execute on function public.decide_access_request(uuid, boolean, public.member_role, jsonb) to authenticated;
grant execute on function public.brand_info() to anon, authenticated;
grant execute on function public.brand_image(text) to anon, authenticated;

-- ===== 20270105000026_tenant_accounts.sql =====
-- Tenant accounts: a monthly tenant signs in and sees only their own lease (bills, slips, receipts, repairs).
-- A tenant is NOT a team member: no row in memberships, so every table policy keeps them out.
-- They reach their own data only through the security-definer functions below, which resolve the lease from auth.uid().
-- The bill-link functions are split into a lease-based core so the link page and the account page share one code path.
-- No existing row is changed or deleted.

-- 1. Requests can now ask to be a tenant (with the room they live in) -------------------------------------
alter table public.access_requests drop constraint if exists access_requests_wanted_check;
alter table public.access_requests add constraint access_requests_wanted_check check (wanted in ('housekeeping','admin','tenant'));
alter table public.access_requests add column if not exists room_code text check (room_code is null or length(room_code) <= 20);
alter table public.access_requests add column if not exists lease_id uuid;

-- 2. The link between an account and a lease ---------------------------------------------------------------
create table if not exists public.tenant_accounts (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  property_id uuid not null,
  lease_id    uuid not null,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  revoked_at  timestamptz,
  revoked_by  uuid,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade
);
create index if not exists tenant_accounts_lease on public.tenant_accounts (lease_id);
alter table public.tenant_accounts enable row level security;
alter table public.tenant_accounts force row level security;
drop policy if exists tenant_accounts_read on public.tenant_accounts;
create policy tenant_accounts_read on public.tenant_accounts for select to authenticated
  using (user_id = auth.uid() or private.is_owner(property_id));
revoke all on public.tenant_accounts from public, anon, authenticated;
grant select on public.tenant_accounts to authenticated;

-- The signed-in tenant's lease, or null. Access ends when the owner revokes it.
create or replace function private.tenant_lease()
returns uuid language sql stable security definer set search_path = '' as $$
  select lease_id from public.tenant_accounts where user_id = auth.uid() and revoked_at is null
$$;

-- 3. Asking: same request_access, now also for tenants (room number helps the owner find the lease) ---------
drop function if exists public.request_access(text, text, text, text);
create or replace function public.request_access(p_full_name text, p_phone text, p_wanted text, p_note text, p_room text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); prop uuid := private.primary_property(); rid uuid;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if prop is null then raise exception 'no property yet' using errcode = 'P0002'; end if;
  if exists (select 1 from public.memberships where user_id = uid) then raise exception 'already a member' using errcode = 'P0001'; end if;
  if exists (select 1 from public.tenant_accounts where user_id = uid and revoked_at is null) then raise exception 'already a member' using errcode = 'P0001'; end if;
  if p_wanted not in ('housekeeping','admin','tenant') then raise exception 'invalid role' using errcode = '22023'; end if;
  if coalesce(btrim(p_full_name), '') = '' then raise exception 'name is required' using errcode = '22023'; end if;
  if p_wanted = 'tenant' and coalesce(btrim(p_room), '') = '' then raise exception 'room is required' using errcode = '22023'; end if;
  insert into public.access_requests(property_id, user_id, full_name, phone, wanted, note, room_code)
  values (prop, uid, btrim(p_full_name), nullif(btrim(p_phone), ''), p_wanted, nullif(btrim(p_note), ''),
          case when p_wanted = 'tenant' then left(btrim(p_room), 20) end)
  on conflict (user_id) do update
    set full_name = excluded.full_name, phone = excluded.phone, wanted = excluded.wanted, note = excluded.note,
        room_code = excluded.room_code, lease_id = null,
        status = 'pending', decided_by = null, decided_at = null, created_at = now()
    where public.access_requests.status <> 'approved'
       or not exists (select 1 from public.memberships m where m.user_id = uid)
      and not exists (select 1 from public.tenant_accounts t where t.user_id = uid and t.revoked_at is null)
  returning id into rid;
  if rid is null then raise exception 'already approved' using errcode = 'P0001'; end if;
  perform private.audit(prop, 'request_access', 'access_requests', rid::text, null, jsonb_build_object('wanted', p_wanted));
  return rid;
end $$;

-- Owner approves a tenant request by choosing the existing lease it belongs to (active or under notice).
create or replace function public.decide_tenant_request(p_id uuid, p_approve boolean, p_lease uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.access_requests; l record;
begin
  select * into r from public.access_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(r.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'pending' then raise exception 'already decided' using errcode = 'P0001'; end if;
  if r.wanted <> 'tenant' then raise exception 'not a tenant request' using errcode = '22023'; end if;
  if p_approve then
    select * into l from public.leases where id = p_lease and property_id = r.property_id and status in ('active','notice');
    if not found then raise exception 'choose the tenant''s current lease' using errcode = 'P0001'; end if;
    insert into public.tenant_accounts(user_id, property_id, lease_id, created_by)
    values (r.user_id, r.property_id, l.id, auth.uid())
    on conflict (user_id) do update set property_id = excluded.property_id, lease_id = excluded.lease_id,
      created_by = excluded.created_by, created_at = now(), revoked_at = null, revoked_by = null;
  end if;
  update public.access_requests set status = case when p_approve then 'approved' else 'rejected' end,
         lease_id = case when p_approve then p_lease end, decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform private.audit(r.property_id, case when p_approve then 'approve_tenant' else 'reject_access' end,
                        'access_requests', p_id::text, null, jsonb_build_object('lease_id', case when p_approve then p_lease end));
end $$;

-- The generic decide function must not turn a tenant request into a team member.
create or replace function public.decide_access_request(p_id uuid, p_approve boolean, p_role public.member_role, p_permissions jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r public.access_requests;
begin
  select * into r from public.access_requests where id = p_id for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(r.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if r.status <> 'pending' then raise exception 'already decided' using errcode = 'P0001'; end if;
  if r.wanted = 'tenant' and p_approve then raise exception 'not a tenant request' using errcode = '22023'; end if;
  if p_approve then
    if p_role is null or p_role = 'owner' then raise exception 'choose Admin or Staff' using errcode = '22023'; end if;
    insert into public.memberships(property_id, user_id, role, permissions)
    values (r.property_id, r.user_id, p_role,
            case when p_role = 'admin' then private.clean_permissions(coalesce(p_permissions, '{}'::jsonb)) else '{}'::jsonb end)
    on conflict do nothing;
  end if;
  update public.access_requests set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now() where id = p_id;
  perform private.audit(r.property_id, case when p_approve then 'approve_access' else 'reject_access' end,
                        'access_requests', p_id::text, null, jsonb_build_object('role', p_role));
end $$;

create or replace function public.revoke_tenant_account(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare t public.tenant_accounts;
begin
  select * into t from public.tenant_accounts where user_id = p_user for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(t.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  update public.tenant_accounts set revoked_at = coalesce(revoked_at, now()), revoked_by = auth.uid() where user_id = p_user;
  perform private.audit(t.property_id, 'revoke_tenant', 'tenant_accounts', p_user::text, null, jsonb_build_object('lease_id', t.lease_id));
end $$;

-- Owner's list: open leases with room and primary tenant name, to pick from when approving.
create or replace function public.tenant_lease_choices(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('lease_id', l.id, 'room', rm.code,
            'name', (select g.full_name from public.lease_occupants o join public.guests g on g.id = o.guest_id
                      where o.lease_id = l.id order by o.is_primary desc limit 1)) order by rm.code)
    from public.leases l join public.rooms rm on rm.id = l.room_id
   where l.property_id = p_property and l.status in ('active','notice')), '[]'::jsonb);
end $$;

-- 4. Lease-based cores (bodies unchanged from the link versions) -------------------------------------------
create or replace function private.bill_view(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; prop uuid;
begin
  select property_id into prop from public.leases where id = p_lease;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', rm.code, 'pay_to', p.pay_to, 'note', p.bill_note,
    'promptpay', case when p.promptpay_confirmed_at is not null and p.promptpay_id is not null
                      then jsonb_build_object('id', p.promptpay_id, 'name', p.promptpay_name) end,
    'bills', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'number', i.invoice_no, 'period_month', i.period_month,
                'issue_date', i.issue_date, 'due_date', i.due_date, 'status', i.status, 'total', i.total, 'paid', i.paid,
                'balance', i.total - i.paid, 'lines', i.snapshot->'lines') order by i.period_month desc nulls last, i.issue_date desc)
              from public.invoices i where i.lease_id = p_lease and i.status in ('issued','partial','paid')
                and i.issue_date > private.today_at(prop) - 370), '[]'::jsonb),
    'slips', coalesce((select jsonb_agg(jsonb_build_object('amount', s.amount, 'transfer_date', s.transfer_date, 'status', s.status,
                'reject_reason', s.reject_reason, 'submitted_at', s.submitted_at) order by s.submitted_at desc)
              from public.payment_slips s where s.lease_id = p_lease and s.submitted_at > now() - interval '120 days'), '[]'::jsonb))
    into v
    from public.leases l join public.properties p on p.id = l.property_id join public.rooms rm on rm.id = l.room_id
   where l.id = p_lease;
  return v;
end $$;

-- p: {invoice_id?, amount, transfer_date, note?, file_b64, file_mime}. The caller has locked the link / account row.
-- Fix: a slip without a chosen bill no longer fails on the unassigned bill record.
create or replace function private.slip_submit(p_lease uuid, p_link uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare prop uuid; amt numeric; d date; inv record; inv_id uuid; fid uuid; sha bytea; flags text[] := '{}'; sid uuid; today date;
begin
  select property_id into prop from public.leases where id = p_lease;
  today := private.today_at(prop);
  if (select count(*) from public.payment_slips where lease_id = p_lease and status = 'pending') >= 5 then
    raise exception 'too many slips waiting for review' using errcode = 'P0001'; end if;
  begin amt := (p->>'amount')::numeric; d := (p->>'transfer_date')::date;
  exception when others then raise exception 'invalid amount' using errcode = 'P0001'; end;
  perform private.check_money(amt);
  if d is null or d > today or d < today - 120 then raise exception 'invalid date' using errcode = 'P0001'; end if;
  if coalesce(p->>'file_b64', '') = '' then raise exception 'please attach the slip' using errcode = 'P0001'; end if;
  if p->>'invoice_id' is not null then
    select * into inv from public.invoices where id = private.try_uuid(p->>'invoice_id') and lease_id = p_lease and status in ('issued','partial');
    if not found then raise exception 'invoice not payable' using errcode = 'P0001'; end if;
    if amt <> inv.total - inv.paid then flags := flags || 'amount_mismatch'::text; end if;
    inv_id := inv.id;
  end if;
  begin sha := extensions.digest(decode(p->>'file_b64', 'base64'), 'sha256');
  exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if exists (select 1 from public.payment_slips where property_id = prop and file_sha256 = sha and status <> 'rejected') then
    raise exception 'this slip was already sent' using errcode = 'P0001'; end if;
  if exists (select 1 from public.payment_slips where lease_id = p_lease and amount = amt and transfer_date = d and status <> 'rejected') then
    flags := flags || 'duplicate_amount_date'::text; end if;
  fid := private.store_file(prop, 'slip', p->>'file_mime', p->>'file_b64', null);
  insert into public.payment_slips(property_id, lease_id, invoice_id, link_id, amount, transfer_date, note, file_id, file_sha256, flags)
  values (prop, p_lease, inv_id, p_link, amt, d, nullif(left(btrim(p->>'note'), 300), ''), fid, sha, flags)
  returning id into sid;
  perform private.notify(prop, 'finance_edit', 'slip_submitted', jsonb_build_object('slip_id', sid, 'amount', amt));
  return jsonb_build_object('ok', true, 'flags', flags);
end $$;

create or replace function private.portal_view(p_lease uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; today date; prop uuid;
begin
  select property_id into prop from public.leases where id = p_lease;
  today := private.today_at(prop);
  select jsonb_build_object('ok', true,
    'contract', jsonb_build_object('start_date', l.start_date, 'end_date', l.end_date, 'move_out_date', l.move_out_date,
                  'monthly_rent', l.monthly_rent, 'deposit', l.deposit_amount, 'due_day', l.due_day, 'status', l.status),
    'announcements', coalesce((select jsonb_agg(jsonb_build_object('title', a.title, 'body', a.body, 'starts_on', a.starts_on) order by a.starts_on desc)
                  from public.announcements a where a.property_id = prop and a.published
                    and a.starts_on <= today and (a.ends_on is null or a.ends_on >= today)), '[]'::jsonb),
    'parcels', coalesce((select jsonb_agg(jsonb_build_object('arrived_at', x.arrived_at, 'carrier', x.carrier) order by x.arrived_at desc)
                  from public.parcels x where x.room_id = l.room_id and x.picked_up_at is null
                    and (x.lease_id is null or x.lease_id = l.id) and x.arrived_at > now() - interval '60 days'), '[]'::jsonb),
    'repairs', coalesce((select jsonb_agg(jsonb_build_object('title', m.title, 'status', m.status, 'created_at', m.created_at) order by m.created_at desc)
                  from public.maintenance_requests m where m.lease_id = l.id and m.created_at > now() - interval '180 days'), '[]'::jsonb))
    into v from public.leases l where l.id = p_lease;
  return v;
end $$;

create or replace function private.portal_repair_for(p_lease uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l record; fid uuid;
begin
  select * into l from public.leases where id = p_lease;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where lease_id = l.id and status in ('new','in_progress')) >= 5 then
    raise exception 'too many open repair requests' using errcode = 'P0001'; end if;
  fid := private.store_file(l.property_id, 'repair_photo', p->>'photo_mime', p->>'photo_b64', null);
  insert into public.maintenance_requests(property_id, room_id, lease_id, source, title, detail, photo_file_id, created_by)
  values (l.property_id, l.room_id, l.id, 'tenant', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), fid, auth.uid());
  perform private.notify(l.property_id, 'settings', 'repair_reported', jsonb_build_object('source', 'tenant'));
  return jsonb_build_object('ok', true);
end $$;

-- 5. The link versions now call the cores (same answers as before) ------------------------------------------
create or replace function public.bill_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  update public.bill_links set opened_at = coalesce(opened_at, now()) where id = b.id;
  return private.bill_view(b.lease_id);
end $$;

create or replace function public.bill_submit_slip(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now()
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  return private.slip_submit(b.lease_id, b.id, p);
end $$;

create or replace function public.portal_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now();
  if not found then return jsonb_build_object('ok', false); end if;
  return private.portal_view(b.lease_id);
end $$;

-- created_by stays null for the link version, as before (the link has no account).
create or replace function public.portal_repair(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bill_links; l record; fid uuid;
begin
  select * into b from public.bill_links where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now()
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  select * into l from public.leases where id = b.lease_id;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where lease_id = l.id and status in ('new','in_progress')) >= 5 then
    raise exception 'too many open repair requests' using errcode = 'P0001'; end if;
  fid := private.store_file(b.property_id, 'repair_photo', p->>'photo_mime', p->>'photo_b64', null);
  insert into public.maintenance_requests(property_id, room_id, lease_id, source, title, detail, photo_file_id, created_by)
  values (b.property_id, l.room_id, l.id, 'tenant', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), fid, null);
  perform private.notify(b.property_id, 'settings', 'repair_reported', jsonb_build_object('source', 'tenant'));
  return jsonb_build_object('ok', true);
end $$;

-- 6. The account versions -------------------------------------------------------------------------------------
create or replace function public.tenant_home()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lid uuid := private.tenant_lease();
begin
  if lid is null then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'bill', private.bill_view(lid), 'portal', private.portal_view(lid),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'issued_at', r.issued_at,
                    'amount', p.amount, 'kind', p.kind) order by r.issued_at desc)
              from public.receipts r join public.payments p on p.id = r.payment_id
             where p.lease_id = lid and r.voided_at is null and p.voided_at is null
               and r.issued_at > now() - interval '400 days'), '[]'::jsonb));
end $$;

create or replace function public.tenant_submit_slip(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lid uuid;
begin
  select lease_id into lid from public.tenant_accounts where user_id = auth.uid() and revoked_at is null for update;
  if lid is null then return jsonb_build_object('ok', false); end if;
  return private.slip_submit(lid, null, p);
end $$;

create or replace function public.tenant_repair(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare lid uuid;
begin
  select lease_id into lid from public.tenant_accounts where user_id = auth.uid() and revoked_at is null for update;
  if lid is null then return jsonb_build_object('ok', false); end if;
  return private.portal_repair_for(lid, p);
end $$;

-- One receipt of the tenant's own lease (the frozen snapshot only).
create or replace function public.tenant_receipt(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'number', r.number, 'snapshot', r.snapshot, 'voided_at', r.voided_at, 'void_reason', r.void_reason)
    from public.receipts r join public.payments p on p.id = r.payment_id
   where r.id = p_id and p.lease_id = private.tenant_lease()
$$;

-- 7. Grants ------------------------------------------------------------------------------------------------
revoke all on function private.tenant_lease(), private.bill_view(uuid), private.slip_submit(uuid, uuid, jsonb),
  private.portal_view(uuid), private.portal_repair_for(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.request_access(text, text, text, text, text), public.decide_tenant_request(uuid, boolean, uuid),
  public.decide_access_request(uuid, boolean, public.member_role, jsonb), public.revoke_tenant_account(uuid),
  public.tenant_lease_choices(uuid), public.tenant_home(), public.tenant_submit_slip(jsonb), public.tenant_repair(jsonb),
  public.tenant_receipt(uuid) from public, anon;
grant execute on function public.request_access(text, text, text, text, text), public.decide_tenant_request(uuid, boolean, uuid),
  public.decide_access_request(uuid, boolean, public.member_role, jsonb), public.revoke_tenant_account(uuid),
  public.tenant_lease_choices(uuid), public.tenant_home(), public.tenant_submit_slip(jsonb), public.tenant_repair(jsonb),
  public.tenant_receipt(uuid) to authenticated;
revoke all on function public.bill_open(text), public.bill_submit_slip(text, jsonb), public.portal_open(text), public.portal_repair(text, jsonb) from public;
grant execute on function public.bill_open(text), public.bill_submit_slip(text, jsonb), public.portal_open(text), public.portal_repair(text, jsonb) to anon, authenticated;

-- ===== 20270106000027_guest_guide.sql =====
-- Guest guide: a short owner-written guide (how to find the room, Wi-Fi name, parking, nearby food...) shown on the
-- online check-in link next to the times and house rules. No codes: the link can be forwarded, so locker and door
-- codes stay out of it (the settings page says so).
alter table public.properties add column if not exists guest_guide_th text check (guest_guide_th is null or length(guest_guide_th) <= 4000);
alter table public.properties add column if not exists guest_guide_en text check (guest_guide_en is null or length(guest_guide_en) <= 4000);

create or replace function public.checkin_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; v jsonb; ci date; co date; room text;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions;
  if not found then return jsonb_build_object('ok', false); end if;
  update public.checkin_links set opened_at = coalesce(opened_at, now()) where id = l.id;
  if l.reservation_id is not null then
    select r.check_in_date, r.check_out_date, (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = r.id)
      into ci, co, room from public.reservations r where r.id = l.reservation_id;
  else
    select ls.start_date, coalesce(ls.move_out_date, ls.end_date), rm.code into ci, co, room
      from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id;
  end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'expected_guests', l.expected_guests,
           'kind', case when l.lease_id is null then 'daily' else 'monthly' end,
           'room', room, 'check_in', ci, 'check_out', co,
           'check_in_time', to_char(p.check_in_time, 'HH24:MI'), 'check_out_time', to_char(p.check_out_time, 'HH24:MI'),
           'house_rules_th', p.house_rules_th, 'house_rules_en', p.house_rules_en,
           'guide_th', p.guest_guide_th, 'guide_en', p.guest_guide_en,
           'already_sent', l.submissions)
    into v from public.properties p where p.id = l.property_id;
  return v;
end $$;

-- ===== 20270107000028_bill_cycle.sql =====
-- Billing cycle like the Excel workbook (approved by the owner 22 Dec 2569):
--   the bill for month M uses the meters read on day 24 of month M-1, is issued on day 25 of month M-1
--   and is due on day 5 of month M.
-- Before: the bill for month M was due on day 5 of month M+1, and the next month could not be opened early.
-- Existing readings and the Excel history already follow this convention, so no data changes.

-- The month whose bills are being prepared now: from 3 days before the meter-read day, it is next month.
create or replace function private.cycle_month(p_property uuid)
returns date language sql stable security definer set search_path = '' as $$
  select (date_trunc('month', t.d) + case when extract(day from t.d) >= greatest(1, coalesce(p.meter_read_day, 24) - 3)
                                         then interval '1 month' else interval '0' end)::date
  from public.properties p cross join lateral (select private.today_at(p.id) d) t
  where p.id = p_property
$$;
revoke all on function private.cycle_month(uuid) from public, anon, authenticated;

create or replace function public.cycle_month(p_property uuid)
returns date language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return private.cycle_month(p_property);
end $$;
revoke all on function public.cycle_month(uuid) from public, anon;
grant execute on function public.cycle_month(uuid) to authenticated;

create or replace function public.record_meter_readings(p_property uuid, p_month date, p jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare e jsonb; m0 date := date_trunc('month', p_month)::date; mid uuid; v numeric; cur record; prev numeric; why text; n int := 0; k text; rid uuid;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > private.cycle_month(p_property) then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  for e in select * from jsonb_array_elements(coalesce(p, '[]'::jsonb)) loop
    k := e->>'kind';
    if k not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
    v := private.money_or_null(e->>'reading');
    if v is null then continue; end if;
    why := nullif(btrim(e->>'reason'), '');
    if not exists (select 1 from public.rooms where id = private.try_uuid(e->>'room_id') and property_id = p_property) then
      raise exception 'room not found' using errcode = 'P0002'; end if;
    select id into mid from public.meters where room_id = (e->>'room_id')::uuid and kind = k and active;
    if mid is null then
      insert into public.meters(property_id, room_id, kind) values (p_property, (e->>'room_id')::uuid, k) returning id into mid;
    end if;
    select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
    if found and cur.reading = v then continue; end if;
    prev := private.prev_reading(mid, m0, 'regular');
    if prev is not null and v < prev and why is null and not (found and cur.replaced_new_start is not null) then
      raise exception 'reading is lower than last month' using errcode = 'P0001'; end if;
    if found then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
      if cur.replaced_new_start is not null and v < cur.replaced_new_start then
        raise exception 'reading is lower than the new meter start' using errcode = 'P0001'; end if;
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason,
                                        replaced_old_final, replaced_new_start)
      values (p_property, mid, m0, 'regular', v, cur.id, why, cur.replaced_old_final, cur.replaced_new_start) returning id into rid;
    else
      insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, reason)
      values (p_property, mid, m0, 'regular', v, why) returning id into rid;
    end if;
    perform private.refresh_room_drafts((e->>'room_id')::uuid, m0);
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.save_meter_reading(p_property uuid, p_month date, p_room uuid, p_kind text,
  p_reading numeric, p_reason text, p_replace jsonb, p_photo_mime text, p_photo_b64 text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  m0 date := date_trunc('month', p_month)::date; mid uuid; cur record; has_cur boolean; prev numeric; why text;
  old_f numeric; new_s numeric; rid uuid; fid uuid; keep int; changed boolean;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if m0 > private.cycle_month(p_property) then raise exception 'month cannot be in the future' using errcode = 'P0001'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where id = p_room and property_id = p_property) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  if p_reading is null or p_reading < 0 or p_reading > 9999999 then raise exception 'please enter the meter number' using errcode = 'P0001'; end if;
  why := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');

  select id into mid from public.meters where room_id = p_room and kind = p_kind and active;
  if mid is null then
    insert into public.meters(property_id, room_id, kind) values (p_property, p_room, p_kind) returning id into mid;
  end if;
  select * into cur from public.meter_readings_current where meter_id = mid and period_month = m0 and read_type = 'regular';
  has_cur := found;
  prev := private.prev_reading(mid, m0, 'regular');

  if p_replace is not null and jsonb_typeof(p_replace) = 'object' then
    old_f := private.money_or_null(p_replace->>'old_final');
    new_s := coalesce(private.money_or_null(p_replace->>'new_start'), 0);
    if old_f is null then raise exception 'enter the last number on the old meter' using errcode = 'P0001'; end if;
    if prev is not null and old_f < prev then raise exception 'old meter last number is lower than last month' using errcode = 'P0001'; end if;
    if p_reading < new_s then raise exception 'reading is lower than the new meter start' using errcode = 'P0001'; end if;
    why := coalesce(why, 'เปลี่ยนมิเตอร์ · meter replaced');
  elsif prev is not null and p_reading < prev and why is null then
    raise exception 'reading is lower than last month' using errcode = 'P0001';
  end if;

  changed := not has_cur or cur.reading <> p_reading
             or cur.replaced_old_final is distinct from old_f or cur.replaced_new_start is distinct from new_s;
  if changed then
    if has_cur then
      if why is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
      if exists (select 1 from public.invoice_lines il join public.invoices i on i.id = il.invoice_id
                 where il.meter_reading_id = cur.id and i.status not in ('draft','void')) then
        raise exception 'this reading is on an issued bill; void the bill first' using errcode = 'P0001'; end if;
    end if;
    insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, supersedes_id, reason,
                                      replaced_old_final, replaced_new_start)
    values (p_property, mid, m0, 'regular', p_reading, case when has_cur then cur.id end, why, old_f, new_s)
    returning id into rid;
    perform private.refresh_room_drafts(p_room, m0);
  else
    rid := cur.id;
  end if;

  if nullif(p_photo_b64, '') is not null then
    select meter_photo_keep_months into keep from public.properties where id = p_property;
    fid := private.store_file(p_property, 'meter_photo', p_photo_mime, p_photo_b64, (m0 + make_interval(months => keep + 1))::date);
    insert into public.meter_photos(property_id, meter_id, period_month, reading_id, file_id)
    values (p_property, mid, m0, rid, fid);
  end if;

  perform private.audit(p_property, 'save_meter_reading', 'meter_readings', rid::text,
    case when has_cur then jsonb_build_object('reading', cur.reading) end,
    jsonb_build_object('room_id', p_room, 'kind', p_kind, 'month', to_char(m0, 'YYYY-MM'), 'reading', p_reading,
                       'replaced', old_f is not null, 'photo', fid is not null, 'changed', changed, 'opening', prev is null));
  return jsonb_build_object('reading_id', rid, 'changed', changed, 'photo', fid is not null, 'opening', prev is null,
                            'units', private.reading_units(rid));
end $$;

create or replace function public.issue_invoice(p_invoice uuid, p_issue_date date default null, p_reason text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare i record; prop record; today date; d date; due date; num text; who text; room text; l record; r record; stay jsonb;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.status <> 'draft' then raise exception 'invoice already issued' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = i.id) or i.total <= 0 then
    raise exception 'bill has no amount' using errcode = 'P0001'; end if;
  select * into prop from public.properties where id = i.property_id;
  today := private.today_at(i.property_id);
  d := coalesce(p_issue_date, today);
  if d > today then raise exception 'issue date cannot be in the future' using errcode = 'P0001'; end if;
  if d < today and coalesce(btrim(p_reason), '') = '' then raise exception 'backdated document needs a reason' using errcode = 'P0001'; end if;
  if d < today - 400 then raise exception 'issue date is too far back' using errcode = 'P0001'; end if;

  if i.kind = 'monthly' then
    select * into l from public.leases where id = i.lease_id;
    due := i.period_month + (l.due_day - 1);  -- Excel cycle: the bill for month M is due on day N of month M
    who := private.lease_tenant_name(l.id);
    select code into room from public.rooms where id = l.room_id;
  elsif i.reservation_id is not null then
    select * into r from public.reservations where id = i.reservation_id;
    stay := jsonb_build_object('check_in', r.check_in_date, 'check_out', r.check_out_date);
    due := greatest(d, r.check_in_date);
    select g.full_name into who from public.reservation_guests rg join public.guests g on g.id = rg.guest_id
     where rg.reservation_id = r.id and rg.is_primary;
    select string_agg(rm.code, ', ' order by rm.code) into room from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id
     where rr.reservation_id = r.id;
  else
    due := d;
  end if;
  if i.lease_id is not null and i.kind <> 'monthly' then
    who := private.lease_tenant_name(i.lease_id);
    select rm.code into room from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = i.lease_id;
  end if;
  num := prop.invoice_prefix || extract(year from d)::int || '-' || lpad(private.next_doc_no(i.property_id, 'invoice', extract(year from d)::int)::text, 4, '0');

  update public.invoices set status = 'issued', invoice_no = num, issue_date = d, due_date = due,
         backdate_reason = case when d < today then btrim(p_reason) end, issued_at = now(), issued_by = auth.uid(),
         snapshot = jsonb_build_object(
           'number', num, 'issue_date', d, 'due_date', due, 'kind', i.kind, 'period_month', i.period_month,
           'property', jsonb_build_object('name', prop.name, 'legal_name', coalesce(prop.legal_name, prop.name), 'address', prop.address,
                                          'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name),
           'customer', who, 'room', room, 'pay_to', prop.pay_to, 'note', prop.bill_note,
           'stay', stay,
           'lines', (select jsonb_agg(jsonb_build_object('kind', kind, 'description', description, 'quantity', quantity,
                       'unit_price', unit_price, 'amount', amount, 'prev', prev_reading, 'curr', curr_reading) order by sort, description)
                     from public.invoice_lines where invoice_id = i.id),
           'total', i.total, 'currency', prop.currency, 'backdated', d < today)
   where id = i.id;
  perform private.audit(i.property_id, 'issue', 'invoices', i.id::text, null,
    jsonb_build_object('number', num, 'issue_date', d, 'total', i.total, 'backdate_reason', case when d < today then p_reason end));
  return num;
end $$;

create or replace function public.meter_round(p_property uuid, p_month date, p_kind text default 'electric')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', coalesce(p_month, private.cycle_month(p_property)))::date; m1 date; fin boolean; pr record; rows jsonb;
begin
  if not private.is_member(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('electric','water') then raise exception 'invalid meter' using errcode = 'P0001'; end if;
  m1 := (m0 + interval '1 month')::date;
  fin := private.can(p_property, 'finance_view');
  select * into pr from public.properties where id = p_property;
  with rm as (
    select r.id, r.code, r.rental_mode::text mode, r.status::text rstatus, r.billing_enabled from public.rooms r
    where r.property_id = p_property and r.meter_enabled),
  ls as (
    select distinct on (l.room_id) l.room_id, l.id from public.leases l join rm on rm.id = l.room_id
    where l.status in ('active','notice','ended') and l.start_date < m1 and coalesce(l.move_out_date, m1) > m0
    order by l.room_id, l.start_date desc),
  base as (
    select rm.id room_id, rm.code, rm.mode, rm.rstatus,
           (rm.billing_enabled and rm.mode in ('monthly','flex') and ls.id is not null) billable,
           ls.id lease_id, mt.id meter_id,
           c.id reading_id, c.reading, c.read_at, c.replaced_old_final, c.replaced_new_start,
           case when mt.id is not null then private.prev_reading(mt.id, m0, 'regular') end prev,
           case when mt.id is not null then private.avg_units(mt.id, m0) end avg3,
           case when ls.id is not null then (private.lease_rules(ls.id)->>'electric_unit_price')::numeric end price
    from rm left join ls on ls.room_id = rm.id
    left join public.meters mt on mt.room_id = rm.id and mt.kind = p_kind and mt.active
    left join public.meter_readings_current c on c.meter_id = mt.id and c.period_month = m0 and c.read_type = 'regular'),
  calc as (
    select b.*, case when b.reading_id is not null then private.reading_units(b.reading_id) end units,
           case when b.reading_id is not null and b.prev is null and b.replaced_new_start is null then 'opening'
                when b.reading_id is not null then 'done'
                when b.prev is null then 'needs_opening'
                else 'todo' end state
    from base b)
  select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', c.room_id, 'code', c.code, 'mode', c.mode, 'room_status', c.rstatus, 'billable', c.billable,
      'required', true, 'state', c.state, 'meter_id', c.meter_id,
      'reading_id', c.reading_id, 'reading', c.reading, 'read_at', c.read_at, 'prev', c.prev, 'avg3', c.avg3,
      'replaced', case when c.replaced_new_start is not null then jsonb_build_object('old_final', c.replaced_old_final, 'new_start', c.replaced_new_start) end,
      'units', c.units,
      'flag', private.meter_flag(p_property, c.units, c.avg3, c.lease_id is not null),
      'price', case when fin and c.billable then c.price end,
      'amount', case when fin and c.billable and c.units is not null and c.units >= 0 and c.price is not null then round(c.units * c.price, 2) end,
      'photos', coalesce((select jsonb_agg(jsonb_build_object('file_id', ph.file_id, 'taken_at', ph.taken_at) order by ph.taken_at desc)
                          from public.meter_photos ph where ph.meter_id = c.meter_id and ph.period_month = m0), '[]'::jsonb),
      'checks', coalesce((select jsonb_agg(jsonb_build_object('read_on', mc.read_on, 'reading', mc.reading, 'note', mc.note, 'file_id', mc.file_id)
                                           order by mc.read_on desc, mc.created_at desc)
                          from public.meter_checks mc where mc.meter_id = c.meter_id and mc.read_on >= m0 and mc.read_on < m1), '[]'::jsonb)
    ) order by c.code), '[]'::jsonb) into rows from calc c;

  return jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'), 'kind', p_kind, 'cycle_month', to_char(private.cycle_month(p_property), 'YYYY-MM'),
    'today', private.today_at(p_property),
    'read_day', pr.meter_read_day, 'bill_day', coalesce(pr.utility_notice_day, 25), 'due_day', pr.bill_due_day,
    'billing_from', to_char(pr.monthly_billing_from, 'YYYY-MM'),
    'high_factor', pr.meter_high_factor, 'low_factor', pr.meter_low_factor, 'max_units', pr.meter_max_units,
    'rooms', rows,
    'required', jsonb_array_length(rows),
    'done', (select count(*) from jsonb_array_elements(rows) x where x->>'reading_id' is not null),
    'needs_opening', (select count(*) from jsonb_array_elements(rows) x where x->>'state' = 'needs_opening'),
    'billing_required', (select count(*) from jsonb_array_elements(rows) x where (x->>'billable')::boolean),
    'billing_done', (select count(*) from jsonb_array_elements(rows) x where (x->>'billable')::boolean and x->>'reading_id' is not null),
    'bills', case when fin then (
      select jsonb_build_object('draft', count(*) filter (where status = 'draft'),
                                'issued', count(*) filter (where status not in ('draft','void')),
                                'needs_review', count(*) filter (where status = 'draft' and needs_review is not null))
      from public.invoices where property_id = p_property and kind = 'monthly' and period_month = m0) end);
end $$;

-- ===== 20270108000029_review_items.sql =====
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

-- ===== 20270109000030_room_documents.sql =====
-- สัญญาและเอกสาร: every rental contract found, kept per room, with the original file (Word or PDF)
-- and a PDF copy for viewing on the web. Nothing is re-typed or re-created: the original file is kept as is.
-- Groups: current tenant / previous tenant / waiting for review. "Expired" is worked out from the end date.

-- 1. Files: Word originals for contracts, and a restricted kind that only the owner can open
alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check
  check (kind in ('slip','id_photo','contract','meter_photo','brand_image','repair_photo','restricted_doc'));
alter table public.secure_files drop constraint if exists secure_files_mime_check;
alter table public.secure_files add constraint secure_files_mime_check
  check (mime in ('image/jpeg','image/png','image/webp','application/pdf') or (kind in ('contract','restricted_doc') and mime in
         ('application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document')));
alter table public.secure_files drop constraint if exists secure_files_size_bytes_check;
alter table public.secure_files add constraint secure_files_size_bytes_check
  check (size_bytes >= 1 and size_bytes <= case when kind in ('contract','restricted_doc') then 10485760 else 3145728 end);

create or replace function private.store_file(p_property uuid, p_kind text, p_mime text, p_b64 text, p_purge date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare raw bytea; fid uuid;
begin
  if p_b64 is null or p_b64 = '' then return null; end if;
  begin raw := decode(p_b64, 'base64'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  if length(raw) > (case when p_kind in ('contract','restricted_doc') then 10485760 else 3145728 end) then raise exception 'file is too large' using errcode = 'P0001'; end if;
  if not (p_mime in ('image/jpeg','image/png','image/webp','application/pdf')
          or (p_kind in ('contract','restricted_doc') and p_mime in ('application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document'))) then
    raise exception 'invalid file' using errcode = 'P0001'; end if;
  insert into public.secure_files(property_id, kind, mime, size_bytes, sha256, data_enc, purge_after)
  values (p_property, p_kind, p_mime, length(raw), extensions.digest(raw, 'sha256'),
          extensions.pgp_sym_encrypt_bytea(raw, private.data_key()), p_purge)
  returning id into fid;
  return fid;
end $$;

create or replace function public.file_get(p_file uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare f record; ok boolean;
begin
  select * into f from public.secure_files where id = p_file;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  ok := case f.kind when 'slip' then private.can(f.property_id, 'finance_view')
                    when 'contract' then private.can(f.property_id, 'contracts')
                    when 'restricted_doc' then private.is_owner(f.property_id)
                    when 'meter_photo' then private.is_member(f.property_id)
                    when 'brand_image' then private.is_member(f.property_id)
                    when 'repair_photo' then private.is_member(f.property_id)
                    else private.can(f.property_id, 'tm30') end;
  if not ok then raise exception 'forbidden' using errcode = '42501'; end if;
  if f.kind <> 'brand_image' then
    perform private.audit(f.property_id, 'read_file', 'secure_files', f.id::text, null, jsonb_build_object('kind', f.kind));
  end if;
  return jsonb_build_object('mime', f.mime, 'kind', f.kind,
                            'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- 2. Documents per room
create table public.room_documents (
  id               uuid primary key default gen_random_uuid(),
  property_id      uuid not null references public.properties(id) on delete cascade,
  room_code        text not null,
  lease_id         uuid,
  category         text not null check (category in ('current','previous','review')),
  restricted       boolean not null default false,          -- owner only (e.g. a passport number inside)
  title            text not null check (length(btrim(title)) between 1 and 200),
  tenant_name      text check (length(tenant_name) <= 200),
  period_from      date,
  period_to        date,
  monthly_rent     numeric(12,2) check (monthly_rent is null or monthly_rent >= 0),
  deposit_amount   numeric(12,2) check (deposit_amount is null or deposit_amount >= 0),
  original_file_id uuid not null,
  original_name    text check (length(original_name) <= 200),
  pdf_file_id      uuid,
  note             text check (length(note) <= 1000),
  created_by       uuid default auth.uid(),
  created_at       timestamptz not null default now(),
  removed_at       timestamptz,
  removed_reason   text,
  foreign key (property_id, lease_id) references public.leases(property_id, id),
  foreign key (property_id, original_file_id) references public.secure_files(property_id, id),
  foreign key (property_id, pdf_file_id) references public.secure_files(property_id, id),
  check (period_to is null or period_from is null or period_to >= period_from),
  check (removed_at is null or length(btrim(coalesce(removed_reason, ''))) > 0)
);
create index on public.room_documents (property_id, room_code);

alter table public.room_documents enable row level security;
alter table public.room_documents force row level security;
create policy rdoc_read on public.room_documents for select to authenticated
  using (private.can(property_id, 'contracts') and ((category <> 'review' and not restricted) or private.is_owner(property_id)));
revoke all on public.room_documents from anon, authenticated;
grant select on public.room_documents to authenticated;
create trigger audit_room_documents after insert or update or delete on public.room_documents
  for each row execute function private.audit_row();

-- 3. Add a document (from the room page). p: {room, category, title, tenant_name, period_from, period_to,
--    monthly_rent, deposit_amount, lease_id, note, original: {mime, b64, name}, pdf: {mime, b64}}
create or replace function public.room_document_add(p_property uuid, p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare room text := btrim(coalesce(p->>'room', '')); cat text := coalesce(nullif(p->>'category', ''), 'current');
        restr boolean := coalesce((p->>'restricted')::boolean, false); k text; ofid uuid; pfid uuid; did uuid; lid uuid;
        omime text := p->'original'->>'mime';
begin
  if not private.can(p_property, 'contracts') then raise exception 'forbidden' using errcode = '42501'; end if;
  if (cat = 'review' or restr) and not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if cat not in ('current','previous','review') then raise exception 'invalid' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = room) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  lid := private.try_uuid(p->>'lease_id');
  if lid is not null and not exists (select 1 from public.leases l join public.rooms r on r.id = l.room_id
                                     where l.id = lid and l.property_id = p_property and r.code = room) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  k := case when cat = 'review' or restr then 'restricted_doc' else 'contract' end;
  ofid := private.store_file(p_property, k, omime, p->'original'->>'b64', null);
  if ofid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if omime = 'application/pdf' then pfid := ofid;
  elsif p->'pdf' is not null and p->'pdf'->>'b64' is not null then
    if p->'pdf'->>'mime' <> 'application/pdf' then raise exception 'invalid file' using errcode = 'P0001'; end if;
    pfid := private.store_file(p_property, k, 'application/pdf', p->'pdf'->>'b64', null);
  end if;
  insert into public.room_documents(property_id, room_code, lease_id, category, restricted, title, tenant_name, period_from, period_to,
      monthly_rent, deposit_amount, original_file_id, original_name, pdf_file_id, note)
  values (p_property, room, lid, cat, restr,
      coalesce(nullif(btrim(p->>'title'), ''), 'สัญญาเช่า'), nullif(btrim(p->>'tenant_name'), ''),
      nullif(p->>'period_from', '')::date, nullif(p->>'period_to', '')::date,
      private.money_or_null(p->>'monthly_rent'), private.money_or_null(p->>'deposit_amount'),
      ofid, left(nullif(btrim(p->'original'->>'name'), ''), 200), pfid, nullif(btrim(p->>'note'), ''))
  returning id into did;
  return did;
end $$;
revoke all on function public.room_document_add(uuid, jsonb) from public, anon;
grant execute on function public.room_document_add(uuid, jsonb) to authenticated;

-- 4. Owner moves a document between groups (e.g. review -> previous). Never deletes; hiding needs a reason.
create or replace function public.room_document_set(p_doc uuid, p_category text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare d record;
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_category = 'hidden' then
    if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.room_documents set removed_at = now(), removed_reason = btrim(p_reason) where id = d.id and removed_at is null;
  elsif p_category in ('current','previous','review') then
    update public.room_documents set category = p_category, removed_at = null, removed_reason = null where id = d.id;
  else raise exception 'invalid' using errcode = 'P0001'; end if;
end $$;
revoke all on function public.room_document_set(uuid, text, text) from public, anon;
grant execute on function public.room_document_set(uuid, text, text) to authenticated;

-- ===== 20270110000031_login_accounts.sql =====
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

-- ===== 20270111000032_final_improvement.sql =====
-- Final Improvement (Dec 2026): screen settings per account, full document management (edit, move, replace, trash,
-- restore, history), owner can rename a login, and the tenant portal is off unless the Owner turns it on.
-- Nothing is deleted: a "deleted" document goes to the trash (removed_at) and every change is in the audit log.

-- 1. Screen settings follow the account (theme, colour, text size), not only the device.
alter table public.profiles add column if not exists ui_prefs jsonb not null default '{}'::jsonb;

create or replace function public.set_my_ui_prefs(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid(); cur jsonb; k text; v text;
begin
  if uid is null then raise exception 'not signed in' using errcode = '42501'; end if;
  select coalesce(ui_prefs, '{}'::jsonb) into cur from public.profiles where id = uid;
  if not found then insert into public.profiles(id) values (uid) on conflict do nothing; cur := '{}'::jsonb; end if;
  for k, v in select key, value #>> '{}' from jsonb_each(coalesce(p, '{}'::jsonb)) loop
    if k = 'theme' and v in ('auto','light','dark') then cur := cur || jsonb_build_object(k, v);
    elsif k = 'accent' and v in ('blue','emerald','champagne','sky','amber','violet','rose') then cur := cur || jsonb_build_object(k, v);
    elsif k = 'fs' and v in ('sm','md','lg','xl','xxl') then cur := cur || jsonb_build_object(k, v);
    elsif k = 'view' and v in ('cards','table') then cur := cur || jsonb_build_object(k, v);
    end if;
  end loop;
  update public.profiles set ui_prefs = cur where id = uid;
  return cur;
end $$;
revoke all on function public.set_my_ui_prefs(jsonb) from public, anon;
grant execute on function public.set_my_ui_prefs(jsonb) to authenticated;

-- 2. Documents: more groups, edit everything, move to another room, replace the file, trash and restore.
alter table public.room_documents drop constraint if exists room_documents_category_check;
alter table public.room_documents add constraint room_documents_category_check
  check (category in ('current','previous','ended','review','duplicate'));
alter table public.room_documents add column if not exists updated_at timestamptz;
alter table public.room_documents add column if not exists replaced_file_ids uuid[] not null default '{}';

create or replace function private.doc_can_edit(d public.room_documents)
returns boolean language sql stable security definer set search_path = '' as $$
  select private.can(d.property_id, 'contracts') and ((d.category not in ('review','duplicate') and not d.restricted) or private.is_owner(d.property_id))
$$;

-- p: any of {title, tenant_name, period_from, period_to, monthly_rent, deposit_amount, note, room, lease_id, category, restricted}
create or replace function public.room_document_update(p_doc uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.room_documents; room text; lid uuid; cat text; restr boolean;
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.doc_can_edit(d) then raise exception 'forbidden' using errcode = '42501'; end if;
  room := coalesce(nullif(btrim(p->>'room'), ''), d.room_code);
  if not exists (select 1 from public.rooms where property_id = d.property_id and code = room) then
    raise exception 'room not found' using errcode = 'P0002'; end if;
  lid := case when p ? 'lease_id' then private.try_uuid(p->>'lease_id') when room <> d.room_code then null else d.lease_id end;
  if lid is not null and not exists (select 1 from public.leases l join public.rooms r on r.id = l.room_id
                                     where l.id = lid and l.property_id = d.property_id and r.code = room) then
    raise exception 'not found' using errcode = 'P0002'; end if;
  cat := coalesce(nullif(p->>'category', ''), d.category);
  if cat not in ('current','previous','ended','review','duplicate') then raise exception 'invalid' using errcode = 'P0001'; end if;
  restr := coalesce((p->>'restricted')::boolean, d.restricted);
  if (cat in ('review','duplicate') or restr) and not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p ? 'title' and length(btrim(coalesce(p->>'title', ''))) not between 1 and 200 then raise exception 'invalid' using errcode = 'P0001'; end if;
  update public.room_documents set
    room_code = room, lease_id = lid, category = cat, restricted = restr,
    title = case when p ? 'title' then btrim(p->>'title') else title end,
    tenant_name = case when p ? 'tenant_name' then nullif(btrim(p->>'tenant_name'), '') else tenant_name end,
    period_from = case when p ? 'period_from' then nullif(p->>'period_from', '')::date else period_from end,
    period_to = case when p ? 'period_to' then nullif(p->>'period_to', '')::date else period_to end,
    monthly_rent = case when p ? 'monthly_rent' then private.money_or_null(p->>'monthly_rent') else monthly_rent end,
    deposit_amount = case when p ? 'deposit_amount' then private.money_or_null(p->>'deposit_amount') else deposit_amount end,
    note = case when p ? 'note' then nullif(btrim(p->>'note'), '') else note end,
    updated_at = now()
  where id = d.id;
end $$;

-- New file instead of the old one. The old files are kept (listed in replaced_file_ids) and the audit log shows the change.
create or replace function public.room_document_replace(p_doc uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.room_documents; k text; ofid uuid; pfid uuid; omime text := p->'original'->>'mime';
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.doc_can_edit(d) then raise exception 'forbidden' using errcode = '42501'; end if;
  k := case when d.category in ('review','duplicate') or d.restricted then 'restricted_doc' else 'contract' end;
  ofid := private.store_file(d.property_id, k, omime, p->'original'->>'b64', null);
  if ofid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if omime = 'application/pdf' then pfid := ofid;
  elsif p->'pdf'->>'b64' is not null then
    if p->'pdf'->>'mime' <> 'application/pdf' then raise exception 'invalid file' using errcode = 'P0001'; end if;
    pfid := private.store_file(d.property_id, k, 'application/pdf', p->'pdf'->>'b64', null);
  end if;
  update public.room_documents set
    replaced_file_ids = replaced_file_ids || array_remove(array[d.original_file_id, d.pdf_file_id], null),
    original_file_id = ofid, pdf_file_id = pfid,
    original_name = left(coalesce(nullif(btrim(p->'original'->>'name'), ''), original_name), 200), updated_at = now()
  where id = d.id;
end $$;

create or replace function public.room_document_trash(p_doc uuid, p_reason text, p_restore boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare d public.room_documents;
begin
  select * into d from public.room_documents where id = p_doc for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.doc_can_edit(d) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_restore then
    update public.room_documents set removed_at = null, removed_reason = null, updated_at = now() where id = d.id;
  else
    if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.room_documents set removed_at = now(), removed_reason = left(btrim(p_reason), 300), updated_at = now() where id = d.id;
  end if;
end $$;

-- Change history of one document, newest first (Owner only; reads the audit log).
create or replace function public.room_document_history(p_doc uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pid uuid;
begin
  select property_id into pid from public.room_documents where id = p_doc;
  if pid is null then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(pid) then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'at', a.created_at, 'action', a.action,
      'by', coalesce(la.display_name, pr.full_name, 'ระบบ'),
      'changed', (select coalesce(jsonb_agg(k.key), '[]'::jsonb) from jsonb_each(coalesce(a.after, '{}'::jsonb)) k
                  where k.key not in ('updated_at') and (a.before is null or a.before->k.key is distinct from k.value)))
      order by a.created_at desc)
    from public.audit_logs a left join public.login_accounts la on la.user_id = a.actor_id left join public.profiles pr on pr.id = a.actor_id
    where a.entity = 'room_documents' and a.entity_id = p_doc::text), '[]'::jsonb);
end $$;

revoke all on function public.room_document_update(uuid, jsonb) from public, anon;
revoke all on function public.room_document_replace(uuid, jsonb) from public, anon;
revoke all on function public.room_document_trash(uuid, text, boolean) from public, anon;
revoke all on function public.room_document_history(uuid) from public, anon;
grant execute on function public.room_document_update(uuid, jsonb) to authenticated;
grant execute on function public.room_document_replace(uuid, jsonb) to authenticated;
grant execute on function public.room_document_trash(uuid, text, boolean) to authenticated;
grant execute on function public.room_document_history(uuid) to authenticated;

-- Documents in the trash stay readable for the Owner only (to restore them).
drop policy if exists rdoc_read on public.room_documents;
create policy rdoc_read on public.room_documents for select to authenticated
  using (private.can(property_id, 'contracts')
         and ((category not in ('review','duplicate') and not restricted and removed_at is null) or private.is_owner(property_id)));

-- 3. Owner renames a login (username and/or display name). Sessions stay; the next sign-in uses the new name.
create or replace function public.team_update_login(p_property uuid, p_user uuid, p_username text, p_display_name text)
returns void language plpgsql security definer set search_path = '' as $$
declare u text := lower(btrim(coalesce(p_username, ''))); a record; em text;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into a from public.login_accounts where user_id = p_user and property_id = p_property for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if u = '' then u := a.username; end if;
  if u !~ '^[a-z0-9][a-z0-9._-]{2,29}$' then raise exception 'invalid username' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p_display_name, a.display_name))) not between 1 and 60 then raise exception 'invalid' using errcode = 'P0001'; end if;
  em := private.login_email(u);
  if u <> lower(a.username) and (exists (select 1 from public.login_accounts where lower(username) = u)
                                 or exists (select 1 from auth.users where lower(email) = em)) then
    raise exception 'username taken' using errcode = '23505'; end if;
  update auth.users set email = em, updated_at = now(),
         raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('username', u, 'display_name', btrim(coalesce(p_display_name, a.display_name)))
   where id = p_user;
  update auth.identities set identity_data = identity_data || jsonb_build_object('email', em), updated_at = now()
   where user_id = p_user and provider = 'email';
  update public.login_accounts set username = u, display_name = btrim(coalesce(p_display_name, a.display_name)), updated_at = now() where user_id = p_user;
  perform private.audit(p_property, 'update_login', 'login_accounts', p_user::text,
                        jsonb_build_object('username', a.username, 'display_name', a.display_name),
                        jsonb_build_object('username', u, 'display_name', btrim(coalesce(p_display_name, a.display_name))));
end $$;
revoke all on function public.team_update_login(uuid, uuid, text, text) from public, anon;
grant execute on function public.team_update_login(uuid, uuid, text, text) to authenticated;

-- 4. Tenant self-service (portal, repair requests from tenants) is off for this single property unless turned on.
alter table public.app_settings add column if not exists tenant_portal_enabled boolean not null default false;
create or replace function public.tenant_portal_open()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select tenant_portal_enabled or not single_property from public.app_settings where id), true)
$$;
revoke all on function public.tenant_portal_open() from public;
grant execute on function public.tenant_portal_open() to anon, authenticated;

-- ===== 20270112000033_backup_restore.sql =====
-- Owner-only backup file made inside the app, and a safe restore from it.
-- The restore never overwrites or deletes anything: it only puts back rows that are missing now
-- (rooms, meters, tenants, leases, occupants, meter readings). Bills and payments are compared only,
-- because re-adding money rows could change totals; those go through the full backup with the developer.

create or replace function public.backup_snapshot(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare pid uuid := p_property;
begin
  if not private.is_owner(pid) then raise exception 'forbidden' using errcode = '42501'; end if;
  return jsonb_build_object(
    'format', 'hostflow-backup-1',
    'property_id', pid,
    'property_name', (select name from public.properties where id = pid),
    'made_at', now(),
    'tables', jsonb_build_object(
      'room_types',      coalesce((select jsonb_agg(to_jsonb(x)) from public.room_types x where x.property_id = pid), '[]'),
      'rooms',           coalesce((select jsonb_agg(to_jsonb(x)) from public.rooms x where x.property_id = pid), '[]'),
      'meters',          coalesce((select jsonb_agg(to_jsonb(x)) from public.meters x where x.property_id = pid), '[]'),
      'guests',          coalesce((select jsonb_agg(to_jsonb(x) - 'address_enc') from public.guests x where x.property_id = pid), '[]'),
      'leases',          coalesce((select jsonb_agg(to_jsonb(x)) from public.leases x where x.property_id = pid), '[]'),
      'lease_occupants', coalesce((select jsonb_agg(to_jsonb(x)) from public.lease_occupants x where x.property_id = pid), '[]'),
      'meter_readings',  coalesce((select jsonb_agg(to_jsonb(x)) from public.meter_readings x where x.property_id = pid), '[]'),
      'invoices',        coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'invoice_no', x.invoice_no, 'total', x.total, 'paid', x.paid, 'status', x.status))
                                   from public.invoices x where x.property_id = pid), '[]'),
      'payments',        coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'amount', x.amount, 'received_on', x.received_on))
                                   from public.payments x where x.property_id = pid), '[]')
    ));
end $$;

-- p_apply = false: check only. p_apply = true: add the missing rows (all or nothing).
create or replace function public.backup_restore(p_property uuid, p jsonb, p_apply boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pid uuid := p_property; t jsonb := p->'tables'; res jsonb := '{}'; n int; f int; miss int; tbl text;
begin
  if not private.is_owner(pid) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p->>'format' is distinct from 'hostflow-backup-1' then raise exception 'not a HostFlow backup file' using errcode = 'P0001'; end if;
  if (p->>'property_id')::uuid is distinct from pid then raise exception 'backup is from another property' using errcode = 'P0001'; end if;

  foreach tbl in array array['room_types','rooms','meters','guests','leases','lease_occupants','meter_readings','invoices','payments'] loop
    f := jsonb_array_length(coalesce(t->tbl, '[]'));
    execute format('select count(*) from jsonb_array_elements(coalesce($1, ''[]'')) e
                    where (e->>''id'')::uuid not in (select id from public.%I where property_id = $2)', tbl)
      into miss using t->tbl, pid;
    n := 0;
    if p_apply and miss > 0 and tbl not in ('invoices','payments') then
      execute format('insert into public.%1$I select r.* from jsonb_populate_recordset(null::public.%1$I, $1) r
                      where r.property_id = $2 and not exists (select 1 from public.%1$I x where x.id = r.id)
                      on conflict do nothing', tbl)
        using t->tbl, pid;
      get diagnostics n = row_count;
    end if;
    res := res || jsonb_build_object(tbl, jsonb_build_object('in_file', f, 'missing', miss, 'added', n,
                                                            'restorable', tbl not in ('invoices','payments')));
  end loop;
  if p_apply then
    perform private.audit(pid, 'backup_restore', 'properties', pid::text, null,
                          jsonb_build_object('made_at', p->>'made_at', 'result', res));
  end if;
  return res;
end $$;

revoke all on function public.backup_snapshot(uuid) from public, anon;
revoke all on function public.backup_restore(uuid, jsonb, boolean) from public, anon;
grant execute on function public.backup_snapshot(uuid) to authenticated;
grant execute on function public.backup_restore(uuid, jsonb, boolean) to authenticated;

-- ===== 20270112000034_tenant_guard.sql =====
-- Tenant self-service guard in the database: tenant and door-QR functions answer 'closed' while the tenant portal is off.
-- Only the first lines of each function change; the rest is the existing body.

CREATE OR REPLACE FUNCTION public.door_open(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v jsonb;
begin
  -- Tenant self-service is off unless the Owner turns it on (checked in the database too, not only on the page).
  if not public.tenant_portal_open() then return jsonb_build_object('ok', false, 'error', 'closed'); end if;
  if coalesce(p_code, '') !~ '^[0-9A-F]{12}$' then return jsonb_build_object('ok', false); end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'room', r.code) into v
    from public.rooms r join public.properties p on p.id = r.property_id where r.door_code = p_code;
  return coalesce(v, jsonb_build_object('ok', false));
end $function$
;

CREATE OR REPLACE FUNCTION public.door_repair(p_code text, p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare r record;
begin
  -- Tenant self-service is off unless the Owner turns it on (checked in the database too, not only on the page).
  if not public.tenant_portal_open() then return jsonb_build_object('ok', false, 'error', 'closed'); end if;
  if coalesce(p_code, '') !~ '^[0-9A-F]{12}$' then return jsonb_build_object('ok', false); end if;
  select * into r from public.rooms where door_code = p_code for update;
  if not found then return jsonb_build_object('ok', false); end if;
  if length(btrim(coalesce(p->>'title',''))) = 0 then raise exception 'please describe the problem' using errcode = 'P0001'; end if;
  if (select count(*) from public.maintenance_requests where room_id = r.id and source = 'door' and created_at > now() - interval '24 hours') >= 3
     or (select count(*) from public.maintenance_requests where property_id = r.property_id and source = 'door' and created_at > now() - interval '1 hour') >= 20 then
    raise exception 'too many reports, please try later' using errcode = 'P0001'; end if;
  insert into public.maintenance_requests(property_id, room_id, source, title, detail, created_by)
  values (r.property_id, r.id, 'door', left(btrim(p->>'title'), 120), nullif(left(btrim(p->>'detail'), 1000), ''), null);
  perform private.notify(r.property_id, 'settings', 'repair_reported', jsonb_build_object('room', r.code, 'source', 'door'));
  return jsonb_build_object('ok', true);
end $function$
;

CREATE OR REPLACE FUNCTION public.tenant_home()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare lid uuid := private.tenant_lease();
begin
  -- Tenant self-service is off unless the Owner turns it on (checked in the database too, not only on the page).
  if not public.tenant_portal_open() then return jsonb_build_object('ok', false, 'error', 'closed'); end if;
  if lid is null then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'bill', private.bill_view(lid), 'portal', private.portal_view(lid),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'number', r.number, 'issued_at', r.issued_at,
                    'amount', p.amount, 'kind', p.kind) order by r.issued_at desc)
              from public.receipts r join public.payments p on p.id = r.payment_id
             where p.lease_id = lid and r.voided_at is null and p.voided_at is null
               and r.issued_at > now() - interval '400 days'), '[]'::jsonb));
end $function$
;

CREATE OR REPLACE FUNCTION public.tenant_repair(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare lid uuid;
begin
  -- Tenant self-service is off unless the Owner turns it on (checked in the database too, not only on the page).
  if not public.tenant_portal_open() then return jsonb_build_object('ok', false, 'error', 'closed'); end if;
  select lease_id into lid from public.tenant_accounts where user_id = auth.uid() and revoked_at is null for update;
  if lid is null then return jsonb_build_object('ok', false); end if;
  return private.portal_repair_for(lid, p);
end $function$
;

CREATE OR REPLACE FUNCTION public.tenant_submit_slip(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare lid uuid;
begin
  -- Tenant self-service is off unless the Owner turns it on (checked in the database too, not only on the page).
  if not public.tenant_portal_open() then return jsonb_build_object('ok', false, 'error', 'closed'); end if;
  select lease_id into lid from public.tenant_accounts where user_id = auth.uid() and revoked_at is null for update;
  if lid is null then return jsonb_build_object('ok', false); end if;
  return private.slip_submit(lid, null, p);
end $function$
;

-- ===== 20270112000035_free_password.sql =====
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

-- ===== 20270112000036_future_bill_date.sql =====
-- HostFlow · Bills may carry a date up to 31 days ahead (owner's choice, 2026-12-22). Earlier dates still need a reason; nothing else changes.
create or replace function public.issue_invoice(p_invoice uuid, p_issue_date date default null, p_reason text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare i record; prop record; today date; d date; due date; num text; who text; room text; l record; r record; stay jsonb;
begin
  select * into i from public.invoices where id = p_invoice for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(i.property_id, 'finance_edit') then raise exception 'forbidden' using errcode = '42501'; end if;
  if i.status <> 'draft' then raise exception 'invoice already issued' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = i.id) or i.total <= 0 then
    raise exception 'bill has no amount' using errcode = 'P0001'; end if;
  select * into prop from public.properties where id = i.property_id;
  today := private.today_at(i.property_id);
  d := coalesce(p_issue_date, today);
  if d > today + 31 then raise exception 'issue date is too far ahead' using errcode = 'P0001'; end if;
  if d < today and coalesce(btrim(p_reason), '') = '' then raise exception 'backdated document needs a reason' using errcode = 'P0001'; end if;
  if d < today - 400 then raise exception 'issue date is too far back' using errcode = 'P0001'; end if;

  if i.kind = 'monthly' then
    select * into l from public.leases where id = i.lease_id;
    due := i.period_month + (l.due_day - 1);  -- Excel cycle: the bill for month M is due on day N of month M
    who := private.lease_tenant_name(l.id);
    select code into room from public.rooms where id = l.room_id;
  elsif i.reservation_id is not null then
    select * into r from public.reservations where id = i.reservation_id;
    stay := jsonb_build_object('check_in', r.check_in_date, 'check_out', r.check_out_date);
    due := greatest(d, r.check_in_date);
    select g.full_name into who from public.reservation_guests rg join public.guests g on g.id = rg.guest_id
     where rg.reservation_id = r.id and rg.is_primary;
    select string_agg(rm.code, ', ' order by rm.code) into room from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id
     where rr.reservation_id = r.id;
  else
    due := d;
  end if;
  if i.lease_id is not null and i.kind <> 'monthly' then
    who := private.lease_tenant_name(i.lease_id);
    select rm.code into room from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = i.lease_id;
  end if;
  num := prop.invoice_prefix || extract(year from d)::int || '-' || lpad(private.next_doc_no(i.property_id, 'invoice', extract(year from d)::int)::text, 4, '0');

  update public.invoices set status = 'issued', invoice_no = num, issue_date = d, due_date = due,
         backdate_reason = case when d < today then btrim(p_reason) end, issued_at = now(), issued_by = auth.uid(),
         snapshot = jsonb_build_object(
           'number', num, 'issue_date', d, 'due_date', due, 'kind', i.kind, 'period_month', i.period_month,
           'property', jsonb_build_object('name', prop.name, 'legal_name', coalesce(prop.legal_name, prop.name), 'address', prop.address,
                                          'phone', prop.phone, 'tax_id', prop.tax_id, 'payee', prop.receipt_payee_name),
           'customer', who, 'room', room, 'pay_to', prop.pay_to, 'note', prop.bill_note,
           'stay', stay,
           'lines', (select jsonb_agg(jsonb_build_object('kind', kind, 'description', description, 'quantity', quantity,
                       'unit_price', unit_price, 'amount', amount, 'prev', prev_reading, 'curr', curr_reading) order by sort, description)
                     from public.invoice_lines where invoice_id = i.id),
           'total', i.total, 'currency', prop.currency, 'backdated', d < today)
   where id = i.id;
  perform private.audit(i.property_id, 'issue', 'invoices', i.id::text, null,
    jsonb_build_object('number', num, 'issue_date', d, 'total', i.total, 'backdate_reason', case when d < today then p_reason end));
  return num;
end $$;

-- ===== 20270112000037_legacy_tenant_name.sql =====
-- HostFlow · Old bills from Excel: keep the tenant name and address written in that month's file (2026-12-22, asked by the owner)
--   so a month's old bills can be printed in the Excel "ใบแจ้งค่าเช่าห้องพัก" layout.
--   Owner-only like the rest of legacy_bills (policy lb_read). Never income, never money owed, never billed again.
alter table public.legacy_bills add column if not exists tenant_name text check (tenant_name is null or length(tenant_name) <= 200);
alter table public.legacy_bills add column if not exists tenant_address text check (tenant_address is null or length(tenant_address) <= 500);

-- Excel check: a month already imported is still skipped (amounts never change), but the preview says the name will be filled in.
create or replace function private.excel_row_check(p_property uuid, d jsonb, p_seen text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k text; m date; n numeric; parts numeric; msg text[] := '{}';
begin
  begin m := (d->>'month')::date; exception when others then m := null; end;
  if m is null then return jsonb_build_object('action','error','message','ไม่รู้ว่าเป็นไฟล์ของเดือนไหน'); end if;
  k := btrim(coalesce(d->>'room','')) || '|' || to_char(m, 'YYYY-MM');
  if btrim(coalesce(d->>'room','')) = '' then return jsonb_build_object('action','error','message','ไม่มีเลขห้อง'); end if;
  if not exists (select 1 from public.rooms where property_id = p_property and code = btrim(d->>'room')) then
    return jsonb_build_object('action','error','key',k,'message','ไม่พบห้อง ' || (d->>'room') || ' ใน HostFlow'); end if;
  if k = any(p_seen) then return jsonb_build_object('action','error','key',k,'message','ห้องเดียวกันเดือนเดียวกันซ้ำในไฟล์ที่เลือก'); end if;
  begin
    perform nullif(d->>'rent','')::numeric, nullif(d->>'water','')::numeric, nullif(d->>'e_prev','')::numeric,
            nullif(d->>'e_curr','')::numeric, nullif(d->>'e_amount','')::numeric, nullif(d->>'common','')::numeric, nullif(d->>'total','')::numeric;
  exception when others then return jsonb_build_object('action','error','key',k,'message','มีช่องที่ไม่ใช่ตัวเลข'); end;
  if nullif(d->>'e_curr','')::numeric < nullif(d->>'e_prev','')::numeric then
    msg := msg || 'เลขมิเตอร์ครั้งนี้น้อยกว่าครั้งก่อน'::text; end if;
  n := nullif(d->>'total','')::numeric;
  parts := coalesce(nullif(d->>'rent','')::numeric,0) + coalesce(nullif(d->>'water','')::numeric,0)
         + coalesce(nullif(d->>'e_amount','')::numeric,0) + coalesce(nullif(d->>'common','')::numeric,0);
  if n is not null and abs(n - parts) > 0.005 then msg := msg || ('ยอดรวมในไฟล์ ' || n || ' ไม่เท่ากับผลรวมรายการ ' || parts)::text; end if;
  if n is null and parts > 0 and coalesce(btrim(d->>'tenant_name'),'') = '' then msg := msg || 'มีค่าเช่าแต่ไม่มีชื่อผู้เช่าและไม่มียอดรวม'::text; end if;
  if exists (select 1 from public.legacy_bills where property_id = p_property and room_code = btrim(d->>'room') and period_month = m) then
    return jsonb_build_object('action','skip_duplicate','key',k,'message',
      case when coalesce(btrim(d->>'tenant_name'),'') <> '' and exists (select 1 from public.legacy_bills where property_id = p_property and room_code = btrim(d->>'room')
                and period_month = m and (tenant_name is null or (tenant_address is null and coalesce(btrim(d->>'address'),'') <> '')))
           then 'มีประวัติบิลห้องนี้เดือนนี้แล้ว · จะเติมชื่อและที่อยู่ผู้เช่าให้ (ยอดเงินไม่เปลี่ยน)'
           else 'มีประวัติบิลห้องนี้เดือนนี้แล้ว (นำเข้าไปก่อนหน้า)' end); end if;
  return jsonb_build_object('action','create','key',k,'message', nullif(array_to_string(msg, ' · '), ''));
end $$;


-- Excel write: the old-bill copy now keeps the name and address from that month's file.
create or replace function private.excel_row_commit(j record, r record)
returns uuid language plpgsql security definer set search_path = '' as $$
declare d jsonb := r.data; m date := (d->>'month')::date; rm record; bid uuid; newest date; om date; mid uuid; v numeric; cur record;
begin
  select * into rm from public.rooms where property_id = j.property_id and code = btrim(d->>'room');
  insert into public.legacy_bills(property_id, room_code, period_month, rent, water, electric_prev, electric_curr, electric_amount,
                                  common_fee, total, occupied, legacy_note, import_job_id, file_name, tenant_name, tenant_address)
  values (j.property_id, rm.code, m, nullif(d->>'rent','')::numeric, nullif(d->>'water','')::numeric,
          nullif(d->>'e_prev','')::numeric, nullif(d->>'e_curr','')::numeric, nullif(d->>'e_amount','')::numeric,
          nullif(d->>'common','')::numeric, nullif(d->>'total','')::numeric,
          coalesce(btrim(d->>'tenant_name'), '') <> '' or nullif(d->>'total','') is not null,
          nullif(btrim(d->>'note'), ''), j.id, left(nullif(d->>'file',''), 200),
          left(nullif(btrim(d->>'tenant_name'), ''), 200), left(nullif(btrim(d->>'address'), ''), 500))
  returning id into bid;

  select max((x.data->>'month')::date) into newest from public.import_rows x where x.job_id = j.id and x.action = 'create';
  if m = newest and coalesce((j.expected->>'recon')::boolean, true) then
    delete from public.recon_evidence where property_id = j.property_id and room_code = rm.code and source = 'excel' and as_of <= m;
    insert into public.recon_evidence(property_id, room_code, source, ref, as_of, data, import_job_id)
    values (j.property_id, rm.code, 'excel', left(coalesce(nullif(d->>'file',''), j.file_name), 200), m,
            jsonb_strip_nulls(jsonb_build_object('tenant_name', nullif(btrim(d->>'tenant_name'), ''),
              'monthly_rent', nullif(d->>'rent','')::numeric, 'water', nullif(d->>'water','')::numeric,
              'common_fee', nullif(d->>'common','')::numeric, 'meter_prev', nullif(d->>'e_prev','')::numeric,
              'meter_curr', nullif(d->>'e_curr','')::numeric, 'total', nullif(d->>'total','')::numeric,
              'note', nullif(btrim(d->>'note'), ''))), j.id)
    on conflict (property_id, room_code, source, ref) do update set as_of = excluded.as_of, data = excluded.data, import_job_id = excluded.import_job_id;
  end if;

  if coalesce((j.expected->>'opening_meters')::boolean, false) and m = newest then
    om := date_trunc('month', coalesce(nullif(j.expected->>'opening_month','')::date, m))::date;
    v := nullif(d->>'e_curr','')::numeric;
    if v is not null then
      select id into mid from public.meters where room_id = rm.id and kind = 'electric' and active;
      if mid is null then insert into public.meters(property_id, room_id, kind) values (j.property_id, rm.id, 'electric') returning id into mid; end if;
      select * into cur from public.meter_readings_current where meter_id = mid and period_month = om and read_type = 'regular';
      if not found then
        insert into public.meter_readings(property_id, meter_id, period_month, read_type, reading, reason, source)
        values (j.property_id, mid, om, 'regular', v, 'ยกมาจาก Excel: ' || left(coalesce(nullif(d->>'file',''), j.file_name), 120), 'opening_import');
      end if;   -- a reading already in HostFlow for that month is kept as it is (shown as a difference)
    end if;
  end if;
  return bid;
end $$;


-- Excel import: rows already imported only get the missing name/address filled in; amounts stay as they were.
create or replace function public.import_commit(p_job uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j record; r record; c jsonb; seen text[] := '{}'; tid uuid; n int := 0; f int := 0; bf date; res jsonb;
begin
  select * into j from public.import_jobs where id = p_job for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(j.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if j.source <> 'excel_month' then
    res := public.import_commit_2a(p_job);
    -- tenants from the old system: facts without proof stay "pending" until the owner confirms them
    if j.source = 'tenants' then
      update public.leases l set pending_fields = array_remove(array['start_date','deposit_amount','deposit_received','occupants'],
               case when nullif(r2.data->>'deposit_received','') is not null then 'deposit_received' end)
        from public.import_rows r2 where r2.job_id = j.id and r2.target_id = l.id;
    end if;
    return res;
  end if;
  if j.status <> 'preview' then raise exception 'this import is already finished' using errcode = 'P0001'; end if;
  for r in select * from public.import_rows where job_id = j.id order by row_no loop
    c := private.import_check(j.property_id, j.source, r.data, seen);
    if c->>'action' is distinct from r.action then
      raise exception 'data changed since preview (row %); make a new preview', r.row_no using errcode = 'P0001'; end if;
    if c->>'key' is not null and c->>'action' <> 'error' then seen := seen || (c->>'key'); end if;
    if r.action = 'skip_duplicate' and coalesce(btrim(r.data->>'tenant_name'),'') <> '' then
      update public.legacy_bills set tenant_name = coalesce(tenant_name, left(btrim(r.data->>'tenant_name'), 200)),
             tenant_address = coalesce(tenant_address, left(nullif(btrim(r.data->>'address'), ''), 500))
       where property_id = j.property_id and room_code = btrim(r.data->>'room') and period_month = (r.data->>'month')::date
         and (tenant_name is null or (tenant_address is null and coalesce(btrim(r.data->>'address'),'') <> ''));
      if found then f := f + 1; end if;
    end if;
    if r.action <> 'create' then continue; end if;
    tid := private.excel_row_commit(j, r);
    update public.import_rows set target_id = tid where id = r.id;
    n := n + 1;
  end loop;
  -- the first month HostFlow bills (only moves forward, never back)
  if nullif(j.expected->>'billing_from','') is not null then
    bf := date_trunc('month', (j.expected->>'billing_from')::date)::date;
    update public.properties set monthly_billing_from = bf
     where id = j.property_id and (monthly_billing_from is null or monthly_billing_from < bf);
  end if;
  update public.import_jobs set status = 'committed', committed_at = now() where id = j.id;
  perform private.audit(j.property_id, 'import_commit', 'import_jobs', j.id::text, null,
    jsonb_build_object('source', j.source, 'written', n, 'names_filled', f, 'file', j.file_name));
  return jsonb_build_object('written', n, 'names_filled', f);
end $$;


-- ===== 20270113000038_back_bills.sql =====
-- HostFlow · Back bills (บิลย้อนหลัง) managed from the monthly bills page (2026-12-23, asked by the owner)
--
-- Months before monthly_billing_from were billed in the old Excel system. Their rows stay in legacy_bills (the Excel copy,
-- with that month's tenant, amounts and meter numbers) and now get a full, owner-only life cycle:
--   * correct a wrong row, with a reason, every change kept in legacy_bill_edits (before / after)
--   * create a back bill for a room that never had one that month (starts as a draft; issuing stamps the REAL date)
--   * record a payment only with evidence; the amount can never pass the bill total (no double receipt); a receipt per payment
-- Still NEVER counted as income or money owed by itself: nothing here touches invoices, payments or the reports.
-- The billing month (period_month) and the real document date (doc_date / issued_at) are kept apart:
--   Excel rows keep the date their sheet carried (25th of the month before); a back bill made now is dated today.

alter table public.legacy_bills
  add column if not exists origin     text not null default 'excel' check (origin in ('excel','manual')),
  add column if not exists bill_state text not null default 'excel' check (bill_state in ('excel','draft','issued')),
  add column if not exists doc_no     text,
  add column if not exists doc_date   date,          -- real date the back bill was issued (null for Excel rows: their sheet date applies)
  add column if not exists issued_at  timestamptz,
  add column if not exists created_by uuid,
  add column if not exists paid       numeric(12,2) not null default 0 check (paid >= 0),
  add column if not exists edited_at  timestamptz;
alter table public.legacy_bills drop constraint if exists legacy_paid_le_total;
alter table public.legacy_bills add constraint legacy_paid_le_total check (paid <= coalesce(total, 0));
create unique index if not exists legacy_doc_no on public.legacy_bills (property_id, doc_no) where doc_no is not null;

create table if not exists public.legacy_bill_edits (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  bill_id     uuid not null references public.legacy_bills(id) on delete cascade,
  reason      text not null check (length(btrim(reason)) between 1 and 500),
  before      jsonb,
  after       jsonb not null,
  changed_by  uuid default auth.uid(),
  changed_at  timestamptz not null default now()
);
create index if not exists legacy_bill_edits_bill on public.legacy_bill_edits (bill_id, changed_at);

create table if not exists public.legacy_payments (
  id          uuid primary key default gen_random_uuid(),
  property_id uuid not null references public.properties(id) on delete cascade,
  bill_id     uuid not null references public.legacy_bills(id) on delete restrict,
  amount      numeric(12,2) not null check (amount > 0),
  paid_on     date not null,
  method      text not null default 'transfer' check (method in ('transfer','cash','promptpay','other')),
  evidence    text not null check (length(btrim(evidence)) between 3 and 500),
  receipt_no  text not null,
  recorded_by uuid default auth.uid(),
  recorded_at timestamptz not null default now(),
  void_reason text,
  voided_at   timestamptz,
  voided_by   uuid,
  unique (property_id, receipt_no),
  check (voided_at is null or length(btrim(coalesce(void_reason, ''))) > 0)
);
create index if not exists legacy_payments_bill on public.legacy_payments (bill_id);

alter table public.legacy_bill_edits enable row level security; alter table public.legacy_bill_edits force row level security;
alter table public.legacy_payments  enable row level security; alter table public.legacy_payments  force row level security;
drop policy if exists lbe_read on public.legacy_bill_edits;
drop policy if exists lp_read on public.legacy_payments;
create policy lbe_read on public.legacy_bill_edits for select to authenticated using (private.is_owner(property_id));
create policy lp_read  on public.legacy_payments  for select to authenticated using (private.is_owner(property_id));
revoke all on public.legacy_bill_edits, public.legacy_payments from anon;
revoke insert, update, delete on public.legacy_bill_edits, public.legacy_payments from authenticated;
grant select on public.legacy_bill_edits, public.legacy_payments to authenticated;
drop trigger if exists audit_legacy_payments on public.legacy_payments;
create trigger audit_legacy_payments after insert or update or delete on public.legacy_payments for each row execute function private.audit_row();

-- Amounts from a form: '' means "not in the bill" (null), never 0. Negative numbers are refused.
create or replace function private.legacy_num(p jsonb, k text)
returns numeric language plpgsql immutable set search_path = '' as $$
declare v numeric;
begin
  if not (p ? k) or btrim(coalesce(p->>k, '')) = '' then return null; end if;
  v := round((p->>k)::numeric, 2);
  if v < 0 then raise exception 'amounts cannot be negative' using errcode = 'P0001'; end if;
  return v;
exception when invalid_text_representation then raise exception 'please enter numbers only' using errcode = 'P0001';
end $$;

create or replace function private.legacy_sum(r public.legacy_bills)
returns numeric language sql immutable set search_path = '' as $$
  select coalesce(r.rent,0) + coalesce(r.water,0) + coalesce(r.electric_amount,0) + coalesce(r.common_fee,0)
$$;

-- Correct an Excel row or a back bill. Every change needs a reason and is kept (before / after).
-- A bill with a recorded payment cannot change its amounts (void the payment first), so a receipt never disagrees with its bill.
create or replace function public.legacy_bill_update(p_bill uuid, p jsonb, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.legacy_bills; n public.legacy_bills; tot numeric;
begin
  select * into b from public.legacy_bills where id = p_bill for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(b.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'please say why this is changed' using errcode = 'P0001'; end if;
  if b.paid > 0 then raise exception 'this bill has a recorded payment; cancel the payment before changing the amounts' using errcode = 'P0001'; end if;
  n := b;
  if p ? 'tenant_name'    then n.tenant_name    := nullif(btrim(left(p->>'tenant_name', 200)), ''); end if;
  if p ? 'tenant_address' then n.tenant_address := nullif(btrim(left(p->>'tenant_address', 500)), ''); end if;
  if p ? 'rent'           then n.rent           := private.legacy_num(p, 'rent'); end if;
  if p ? 'water'          then n.water          := private.legacy_num(p, 'water'); end if;
  if p ? 'electric_prev'  then n.electric_prev  := private.legacy_num(p, 'electric_prev'); end if;
  if p ? 'electric_curr'  then n.electric_curr  := private.legacy_num(p, 'electric_curr'); end if;
  if p ? 'electric_amount' then n.electric_amount := private.legacy_num(p, 'electric_amount'); end if;
  if p ? 'common_fee'     then n.common_fee     := private.legacy_num(p, 'common_fee'); end if;
  if n.electric_curr is not null and n.electric_prev is not null and n.electric_curr < n.electric_prev then
    raise exception 'the meter number this month is lower than last month' using errcode = 'P0001'; end if;
  tot := private.legacy_sum(n);
  n.total := case when n.rent is null and n.water is null and n.electric_amount is null and n.common_fee is null then null else tot end;
  update public.legacy_bills set tenant_name = n.tenant_name, tenant_address = n.tenant_address, rent = n.rent, water = n.water,
    electric_prev = n.electric_prev, electric_curr = n.electric_curr, electric_amount = n.electric_amount, common_fee = n.common_fee,
    total = n.total, occupied = n.total is not null or n.tenant_name is not null, edited_at = now()
   where id = b.id;
  insert into public.legacy_bill_edits(property_id, bill_id, reason, before, after)
  values (b.property_id, b.id, btrim(p_reason),
    jsonb_build_object('tenant_name', b.tenant_name, 'tenant_address', b.tenant_address, 'rent', b.rent, 'water', b.water, 'electric_prev', b.electric_prev,
      'electric_curr', b.electric_curr, 'electric_amount', b.electric_amount, 'common_fee', b.common_fee, 'total', b.total),
    jsonb_build_object('tenant_name', n.tenant_name, 'tenant_address', n.tenant_address, 'rent', n.rent, 'water', n.water, 'electric_prev', n.electric_prev,
      'electric_curr', n.electric_curr, 'electric_amount', n.electric_amount, 'common_fee', n.common_fee, 'total', n.total));
end $$;

-- A back bill for a room that has no bill that month (no Excel row and no bill from the system). Starts as a draft.
-- Only months before the system's first billing month (later months use the normal bill flow) and never a future month.
create or replace function public.legacy_bill_create(p_property uuid, p_room text, p_month date, p jsonb, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare bf date; m date := date_trunc('month', p_month)::date; rid uuid; new_id uuid; tot numeric;
  r public.legacy_bills;
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'please say why this back bill is made' using errcode = 'P0001'; end if;
  select monthly_billing_from into bf from public.properties where id = p_property;
  if m > date_trunc('month', (now() at time zone 'Asia/Bangkok')::date) then raise exception 'cannot make a bill for a future month' using errcode = 'P0001'; end if;
  if bf is not null and m >= bf then raise exception 'from this month on, make bills with the normal monthly bills' using errcode = 'P0001'; end if;
  select x.id into rid from public.rooms x where x.property_id = p_property and x.code = btrim(p_room);
  if rid is null then raise exception 'room not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.legacy_bills where property_id = p_property and room_code = btrim(p_room) and period_month = m) then
    raise exception 'this room already has a bill for this month' using errcode = '23505'; end if;
  if exists (select 1 from public.invoices i join public.leases l on l.id = i.lease_id
              where i.property_id = p_property and l.room_id = rid and i.kind = 'monthly' and i.period_month = m and i.status <> 'void') then
    raise exception 'this room already has a bill for this month' using errcode = '23505'; end if;
  r.rent := private.legacy_num(p, 'rent'); r.water := private.legacy_num(p, 'water'); r.electric_amount := private.legacy_num(p, 'electric_amount');
  r.common_fee := private.legacy_num(p, 'common_fee');
  r.electric_prev := private.legacy_num(p, 'electric_prev'); r.electric_curr := private.legacy_num(p, 'electric_curr');
  if r.electric_curr is not null and r.electric_prev is not null and r.electric_curr < r.electric_prev then
    raise exception 'the meter number this month is lower than last month' using errcode = 'P0001'; end if;
  tot := private.legacy_sum(r);
  if tot <= 0 then raise exception 'please enter at least one amount' using errcode = 'P0001'; end if;
  insert into public.legacy_bills(property_id, room_code, period_month, rent, water, electric_prev, electric_curr, electric_amount, common_fee,
      total, occupied, tenant_name, tenant_address, legacy_note, origin, bill_state, created_by)
  values (p_property, btrim(p_room), m, r.rent, r.water, r.electric_prev, r.electric_curr, r.electric_amount, r.common_fee,
      tot, true, nullif(btrim(left(p->>'tenant_name', 200)), ''), nullif(btrim(left(p->>'tenant_address', 500)), ''), btrim(left(p_reason, 500)),
      'manual', 'draft', auth.uid())
  returning legacy_bills.id into new_id;
  return new_id;
end $$;

-- Issue a back bill draft: gets a number and TODAY's date (never a made-up earlier date).
create or replace function public.legacy_bill_issue(p_bill uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare b public.legacy_bills; no text;
begin
  select * into b from public.legacy_bills where id = p_bill for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(b.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if b.bill_state <> 'draft' then raise exception 'this bill is not a draft' using errcode = 'P0001'; end if;
  if coalesce(b.total, 0) <= 0 then raise exception 'the bill has no amount' using errcode = 'P0001'; end if;
  no := 'BK' || to_char(b.period_month, 'YYYYMM') || '-' || b.room_code;
  update public.legacy_bills set bill_state = 'issued', doc_no = no, doc_date = (now() at time zone 'Asia/Bangkok')::date, issued_at = now()
   where id = b.id;
  return no;
end $$;

-- Delete a back bill draft made by mistake (never an Excel row, never an issued one).
create or replace function public.legacy_bill_discard(p_bill uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare b public.legacy_bills;
begin
  select * into b from public.legacy_bills where id = p_bill for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(b.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if b.origin <> 'manual' or b.bill_state <> 'draft' then raise exception 'only a back bill draft can be deleted' using errcode = 'P0001'; end if;
  delete from public.legacy_bill_edits where bill_id = b.id;
  delete from public.legacy_bills where id = b.id;
end $$;

-- Record money received for an old bill, with evidence. Never more than what is left on the bill, and the same
-- payment (amount + date + evidence) cannot be recorded twice. Paid in full -> the bill is confirmed paid.
create or replace function public.legacy_payment_record(p_bill uuid, p_amount numeric, p_paid_on date, p_method text, p_evidence text)
returns text language plpgsql security definer set search_path = '' as $$
declare b public.legacy_bills; left_ numeric; n int; no text; today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  select * into b from public.legacy_bills where id = p_bill for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(b.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if b.bill_state = 'draft' then raise exception 'issue the back bill before recording money' using errcode = 'P0001'; end if;
  if b.status = 'ignored' then raise exception 'this row is marked not used' using errcode = 'P0001'; end if;
  if coalesce(b.total, 0) <= 0 then raise exception 'the bill has no amount' using errcode = 'P0001'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'please enter the amount received' using errcode = 'P0001'; end if;
  if p_paid_on is null or p_paid_on > today then raise exception 'the payment date cannot be in the future' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p_evidence, ''))) < 3 then raise exception 'please say what the evidence is (e.g. bank statement line)' using errcode = 'P0001'; end if;
  left_ := b.total - b.paid;
  if round(p_amount, 2) > left_ then raise exception 'more than what is left on this bill (%)', left_ using errcode = 'P0001'; end if;
  if exists (select 1 from public.legacy_payments where bill_id = b.id and voided_at is null and amount = round(p_amount, 2)
              and paid_on = p_paid_on and lower(btrim(evidence)) = lower(btrim(p_evidence))) then
    raise exception 'this payment is already recorded' using errcode = '23505'; end if;
  select count(*) + 1 into n from public.legacy_payments where bill_id = b.id;
  no := 'RB' || to_char(b.period_month, 'YYYYMM') || '-' || b.room_code || '-' || n;
  insert into public.legacy_payments(property_id, bill_id, amount, paid_on, method, evidence, receipt_no)
  values (b.property_id, b.id, round(p_amount, 2), p_paid_on, coalesce(nullif(p_method, ''), 'transfer'), btrim(p_evidence), no);
  update public.legacy_bills set paid = paid + round(p_amount, 2),
    status = case when paid + round(p_amount, 2) >= total then 'confirmed_paid' else status end,
    status_note = case when paid + round(p_amount, 2) >= total then 'รับเงินครบ ' || no else status_note end,
    status_by = auth.uid(), status_at = now()
   where id = b.id;
  return no;
end $$;

create or replace function public.legacy_payment_void(p_payment uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare x public.legacy_payments;
begin
  select * into x from public.legacy_payments where id = p_payment for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(x.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if x.voided_at is not null then raise exception 'already cancelled' using errcode = 'P0001'; end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'please say why' using errcode = 'P0001'; end if;
  perform 1 from public.legacy_bills where id = x.bill_id for update;
  update public.legacy_payments set voided_at = now(), voided_by = auth.uid(), void_reason = btrim(p_reason) where id = x.id;
  update public.legacy_bills set paid = paid - x.amount,
    status = case when status = 'confirmed_paid' then 'unverified' else status end,
    status_note = case when status = 'confirmed_paid' then 'ยกเลิกใบเสร็จ ' || x.receipt_no else status_note end
   where id = x.bill_id;
end $$;

revoke all on function private.legacy_num(jsonb, text) from public, anon;
revoke all on function private.legacy_sum(public.legacy_bills) from public, anon;
do $$
declare f text;
begin
  foreach f in array array['public.legacy_bill_update(uuid, jsonb, text)','public.legacy_bill_create(uuid, text, date, jsonb, text)',
    'public.legacy_bill_issue(uuid)','public.legacy_bill_discard(uuid)',
    'public.legacy_payment_record(uuid, numeric, date, text, text)','public.legacy_payment_void(uuid, text)']
  loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ===== 20270114000039_occupancy_rule.sql =====
-- HostFlow · One way to count occupied rooms (2026-12-23, asked by the owner)
-- The dashboard counted a room as empty once its contract end date passed, while the room board (and reality) still had the
-- tenant living there waiting to renew (rooms 307 and 309: 21/23 vs 23/23). Occupied monthly rooms now come from the same rule
-- as the room board: an active or notice lease that has started and whose tenant has not moved out. Expired-but-living leases
-- are counted separately as "waiting to renew", never as empty. Nothing else changes; no data is modified.

create or replace function public.building_overview(p_property uuid, p_month date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare m0 date := date_trunc('month', p_month)::date; m1 date; today date; days int; res jsonb; fm jsonb;
begin
  if not private.can(p_property, 'finance_view') then raise exception 'forbidden' using errcode = '42501'; end if;
  m1 := (m0 + interval '1 month')::date; days := m1 - m0; today := private.today_at(p_property);
  fm := public.finance_month(p_property, m0);
  select jsonb_build_object(
    'month', to_char(m0, 'YYYY-MM'),
    'rooms', jsonb_build_object(
      'total', (select count(*) from public.rooms where property_id = p_property and rental_mode <> 'storage' and status <> 'inactive'),
      'daily', (select count(*) from public.rooms where property_id = p_property and rental_mode in ('daily','flex') and status <> 'inactive'),
      'monthly', (select count(*) from public.rooms where property_id = p_property and rental_mode = 'monthly' and status <> 'inactive'),
      'occupied_today', (select count(distinct x.room_id) from (
          select room_id from public.room_occupancies where property_id = p_property and reservation_room_id is not null and period @> today
          union select room_id from public.leases where property_id = p_property and status in ('active','notice')
            and start_date <= today and (move_out_date is null or move_out_date > today)) x),
      -- a tenant still living in the room counts even when the contract end date has passed (waiting to renew)
      'monthly_occupied', (select count(distinct room_id) from public.leases where property_id = p_property and status in ('active','notice')
            and start_date <= today and (move_out_date is null or move_out_date > today)),
      'daily_occupied', (select count(distinct room_id) from public.room_occupancies where property_id = p_property and reservation_room_id is not null and period @> today)),
    'income', jsonb_build_object(
      'monthly', (select coalesce(sum(total), 0) from public.invoices where property_id = p_property and kind = 'monthly'
                  and status not in ('draft','void') and period_month = m0),
      'daily', (fm->'stays'->>'gross')::numeric,
      'daily_channel_fee', (fm->'stays'->>'channel_fee')::numeric,
      'other', (select coalesce(sum(amount), 0) from public.transactions where property_id = p_property and type = 'income'
                and voided_at is null and occurred_on >= m0 and occurred_on < m1)),
    'expenses', (fm->'cash'->>'expenses')::numeric,
    'expenses_by_category', fm->'expenses_by_category',
    'cash_in', jsonb_build_object(
      'monthly', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and lease_id is not null
                  and kind = 'payment' and not deposit_offset and voided_at is null and received_on >= m0 and received_on < m1),
      'daily', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and reservation_id is not null
                  and kind in ('payment','deposit','channel_payout') and voided_at is null and received_on >= m0 and received_on < m1),
      'deposits_received', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property and lease_id is not null
                  and kind = 'deposit' and voided_at is null and received_on >= m0 and received_on < m1),
      'refunds', (select coalesce(sum(amount), 0) from public.payments where property_id = p_property
                  and kind = 'refund' and voided_at is null and received_on >= m0 and received_on < m1)),
    'receivable', jsonb_build_object(
      'monthly', (select coalesce(sum(total - paid), 0) from public.invoices where property_id = p_property and kind <> 'daily' and status in ('issued','partial')),
      'monthly_overdue', (select coalesce(sum(total - paid), 0) from public.invoices where property_id = p_property and kind <> 'daily'
                          and status in ('issued','partial') and due_date < today),
      'overdue_bills', (select count(*) from public.invoices where property_id = p_property and kind <> 'daily' and status in ('issued','partial') and due_date < today),
      'daily', (select coalesce(sum(b.outstanding), 0) from public.reservation_balances b join public.reservations r on r.id = b.reservation_id
                where b.property_id = p_property and r.status in ('checked_in','checked_out') and b.outstanding > 0)),
    'unconfirmed_import', jsonb_build_object(
      'bills', (select count(*) from public.invoices where property_id = p_property and source = 'import' and status = 'draft'),
      'total', (select coalesce(sum(total), 0) from public.invoices where property_id = p_property and source = 'import' and status = 'draft')),
    'drafts', (select count(*) from public.invoices where property_id = p_property and source = 'hostflow' and status = 'draft'),
    'deposits_held', (select coalesce(sum(delta), 0) from public.deposit_ledger where property_id = p_property),
    'todo', jsonb_build_object(
      'slips', (select count(*) from public.payment_slips where property_id = p_property and status = 'pending'),
      'checkins', (select count(*) from public.checkin_submissions where property_id = p_property and status = 'submitted'),
      'tm30_overdue', (select count(*) from public.tm30_status where property_id = p_property and status = 'overdue'),
      'leases_ending', (select count(*) from public.leases where property_id = p_property and status in ('active','notice')
                        and coalesce(move_out_date, end_date) between today and today + 30),
      'leases_expired', (select count(*) from public.leases where property_id = p_property and status in ('active','notice')
                        and move_out_date is null and end_date < today)),
    'occupancy_pct', fm->'stays'->'occupancy_pct'
  ) into res;
  return res;
end $$;

-- ===== 20270114000040_guest_assistant.sql =====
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

-- ===== 20270115000041_bill_message.sql =====
-- HostFlow · The owner can edit the text that tells a tenant about a bill (asked by the owner, 2026-12-25).
-- null = use the app's standard text. Words in {braces} are filled in from the bill when the text is shown; nothing is sent by the system.
-- Row access and the audit trail are those of public.properties (members read, "settings" permission writes).
alter table public.properties
  add column if not exists bill_msg_th         text check (bill_msg_th is null or length(bill_msg_th) <= 2000),
  add column if not exists bill_msg_overdue_th text check (bill_msg_overdue_th is null or length(bill_msg_overdue_th) <= 2000),
  add column if not exists bill_msg_en         text check (bill_msg_en is null or length(bill_msg_en) <= 2000),
  add column if not exists bill_msg_overdue_en text check (bill_msg_overdue_en is null or length(bill_msg_overdue_en) <= 2000);

-- ===== 20270116000042_tm30_phase1.sql =====
-- =====================================================================
-- HostFlow · TM30 Manager, Phase 1 (approved by the owner 2026-12-28)
--   1. Passport photos are really deleted when their delete date comes (daily job, was never scheduled)
--   2. "Ready to report" checks every detail the TM.30 form needs, and says which ones are missing
--   3. A person counts as reported only with an evidence file, not only a reference number
--   4. Approving a check-in again updates the same people instead of adding them twice
--   5. The passport's issuing country is what the passport says, never copied from the nationality
-- Additive: no stored guest, booking, lease, bill or report is changed or deleted by running this file.
-- The delete date of passport photos already kept moves from 90 to 60 days after they were sent (owner, 2026-12-29):
-- encrypted backups live 30 days longer, so a photo is gone everywhere within the 90 days promised to guests.
-- (From then on the daily job deletes passport photos whose delete date has come.)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. New columns
-- ---------------------------------------------------------------------
-- some passports have no last name (e.g. many from Myanmar): say so instead of leaving the detail "missing"
alter table public.guests add column if not exists no_last_name boolean not null default false;
alter table public.checkin_submission_guests add column if not exists issuing_country char(3)
  check (issuing_country is null or issuing_country ~ '^[A-Z]{3}$');

-- The append-only audit log keeps who changed a guest and when, but no longer a copy of the birth date.
create or replace function private.audit_row()
returns trigger language plpgsql security definer set search_path = '' as $$
declare b jsonb; a jsonb; pid uuid;
begin
  b := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) - 'pin_enc' - 'passport_no_enc' - 'birth_date' end;
  a := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) - 'pin_enc' - 'passport_no_enc' - 'birth_date' end;
  pid := coalesce((a ->> 'property_id')::uuid, (b ->> 'property_id')::uuid);
  perform private.audit(pid, lower(tg_op), tg_table_name, coalesce(a ->> 'id', b ->> 'id'), b, a);
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------------
-- 1. Passport / ID photos: delete when the delete date comes
-- ---------------------------------------------------------------------
create or replace function private.purge_id_photos(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int; today date := private.today_at(p_property);
begin
  update public.checkin_submission_guests set doc_file_id = null
   where doc_file_id in (select id from public.secure_files
                          where property_id = p_property and kind = 'id_photo' and purge_after <= today);
  delete from public.secure_files where property_id = p_property and kind = 'id_photo' and purge_after <= today;
  get diagnostics n = row_count;
  if n > 0 then
    perform private.audit(p_property, 'purge_id_photos', 'secure_files', null, null, jsonb_build_object('deleted', n));
  end if;
  return n;
end $$;

-- photos already kept: same 60 days as new ones (the date only ever moves earlier)
update public.secure_files set purge_after = (created_at at time zone 'Asia/Bangkok')::date + 60
 where kind = 'id_photo' and purge_after > (created_at at time zone 'Asia/Bangkok')::date + 60;

-- every property (called by the daily job; nobody signed in can call it)
create or replace function private.purge_id_photos_all()
returns int language sql security definer set search_path = '' as $$
  select coalesce(sum(private.purge_id_photos(p.id)), 0)::int from public.properties p
$$;

-- the Owner can also delete due photos by hand
create or replace function public.purge_id_photos(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  return private.purge_id_photos(p_property);
end $$;

-- What the TM.30 page shows: photos kept, next delete date, photos past their date, and whether the daily job is on.
create or replace function public.id_photo_status(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r record; job boolean := false; today date;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  today := private.today_at(p_property);
  select count(*) as total, count(*) filter (where purge_after < today) as overdue, min(purge_after) as next_on
    into r from public.secure_files where property_id = p_property and kind = 'id_photo';
  if to_regclass('cron.job') is not null then
    execute $q$select exists (select 1 from cron.job where jobname = 'hostflow-purge-id-photos' and active)$q$ into job;
  end if;
  return jsonb_build_object('total', r.total, 'overdue', r.overdue, 'next_on', r.next_on, 'auto', job);
end $$;

-- Daily at 03:30 Bangkok time (20:30 UTC), inside the database: no extra service, key or cost.
-- Where pg_cron does not exist (plain PostgreSQL used by the tests and the restore drill) it is skipped,
-- and id_photo_status().auto stays false so the TM.30 page says so.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron with schema pg_catalog;
      perform cron.schedule('hostflow-purge-id-photos', '30 20 * * *', 'select private.purge_id_photos_all()');
    exception when others then
      raise warning 'HostFlow: automatic photo deletion is NOT scheduled: %', sqlerrm;
    end;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. Which details are still missing for one person
-- ---------------------------------------------------------------------
create or replace function private.tm30_missing(p_first text, p_last text, p_no_last boolean, p_gender text, p_birth date,
                                               p_nationality text, p_passport_last4 text, p_entry date)
returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[
    case when coalesce(btrim(p_first), '') = '' then 'first_name' end,
    case when coalesce(btrim(p_last), '') = '' and not coalesce(p_no_last, false) then 'last_name' end,
    case when p_gender is null then 'gender' end,
    case when p_birth is null then 'birth_date' end,
    case when p_nationality is null then 'nationality' end,
    case when p_passport_last4 is null then 'passport_no' end,
    case when p_entry is null then 'entry_date' end], null)
$$;

-- "overdue" still comes first (the deadline matters most); the new column "missing" says what to fill in.
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when cardinality(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)) > 0 then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id,
       private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date) as missing
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA')
union all
select g.property_id, null::uuid, g.id, t.id, l.moved_in_at, (l.moved_in_at + interval '24 hours'),
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when cardinality(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)) > 0 then 'waiting_info'
         else 'ready'
       end,
       l.id,
       private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

create or replace function public.tm30_people(p_property uuid, p_from date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x) from (
    select jsonb_build_object(
      'kind', case when s.lease_id is null then 'daily' else 'monthly' end,
      'stay_id', coalesce(s.reservation_id, s.lease_id), 'guest_id', s.guest_id,
      'full_name', g.full_name, 'first_name', g.first_name, 'middle_name', g.middle_name, 'last_name', g.last_name,
      'no_last_name', g.no_last_name, 'missing', to_jsonb(s.missing),
      'gender', g.gender, 'birth_date', g.birth_date, 'nationality', g.nationality,
      'room', case when s.lease_id is null then (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = s.reservation_id)
                   else (select rm.code from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = s.lease_id) end,
      'check_in', coalesce(r.check_in_date, l.start_date), 'check_out', coalesce(r.check_out_date, l.move_out_date, l.end_date),
      'arrived_at', s.actual_check_in_at, 'due_at', s.due_at, 'status', s.status,
      'passport_last4', d.passport_last4, 'issuing_country', d.issuing_country, 'visa_type', d.visa_type,
      'entry_date', d.entry_date, 'point_of_entry', d.point_of_entry, 'arrival_card_no', d.arrival_card_no,
      'stay_permitted_until', d.stay_permitted_until,
      'reference_no', t.reference_no, 'reported_at', t.reported_at, 'evidence_path', t.evidence_path, 'confirmed_at', t.confirmed_at) x,
      (s.status = 'reported') o1, s.due_at o2, g.full_name o3
    from public.tm30_status s
    join public.guests g on g.id = s.guest_id
    left join public.reservations r on r.id = s.reservation_id
    left join public.leases l on l.id = s.lease_id
    left join public.guest_documents d on d.guest_id = s.guest_id and d.doc_type = 'passport'
    left join public.tm30_reports t on t.id = s.report_id
    where s.property_id = p_property
      and (coalesce(r.check_out_date, l.move_out_date, l.end_date, 'infinity'::date) >= p_from or (t.confirmed_at is null and (r.status = 'checked_in' or l.id is not null)))
    order by o1, o2 nulls last, o3) q), '[]'::jsonb);
end $$;

-- the first name is no longer filled with the whole name when it is unknown: the page shows it as missing
create or replace function public.tm30_export_rows(p_property uuid, p_guests uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare res jsonb;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select jsonb_agg(jsonb_build_object('guest_id', g.id, 'first_name', g.first_name, 'middle_name', g.middle_name,
           'last_name', g.last_name, 'no_last_name', g.no_last_name, 'full_name', g.full_name,
           'missing', to_jsonb(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)), 'gender', g.gender, 'passport_no', private.dec(d.passport_no_enc), 'nationality', g.nationality,
           'birth_date', g.birth_date, 'stay_until', s.co, 'phone', g.phone) order by g.full_name)
    into res
    from public.guests g
    join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
    join lateral (select max(coalesce(r.check_out_date, l.move_out_date, l.end_date)) co from public.tm30_status t
                  left join public.reservations r on r.id = t.reservation_id left join public.leases l on l.id = t.lease_id
                  where t.guest_id = g.id) s on true
   where g.property_id = p_property and g.id = any(p_guests);
  perform private.audit(p_property, 'tm30_export', 'guest_documents', null, null, jsonb_build_object('people', coalesce(array_length(p_guests, 1), 0)));
  return coalesce(res, '[]'::jsonb);
end $$;

-- Staff can now also fix the name, gender and birth date here (same permission as the passport: 'tm30').
create or replace function public.save_tm30_info(p_reservation uuid, p_guest uuid, p jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare r record; g record; d record; nat text; pass text; country text; entry date; until date; prop uuid;
        fn text; mn text; ln text; gen text; bd date; nolast boolean; today date;
begin
  -- p_reservation may be a booking id or (Phase 2A) a monthly lease id
  select property_id into prop from public.reservations where id = p_reservation;
  if prop is null then select property_id into prop from public.leases where id = p_reservation; end if;
  if prop is null then raise exception 'booking not found' using errcode = 'P0002'; end if;
  if not private.can(prop, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  select gu.* into g from public.guests gu
   where gu.id = p_guest and gu.property_id = prop
     and (exists (select 1 from public.reservation_guests rg where rg.reservation_id = p_reservation and rg.guest_id = gu.id)
       or exists (select 1 from public.lease_occupants lo where lo.lease_id = p_reservation and lo.guest_id = gu.id));
  if not found then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  select prop as property_id into r;
  today := private.today_at(prop);

  nat := upper(nullif(trim(p->>'nationality'), ''));
  country := upper(nullif(trim(p->>'issuing_country'), ''));
  pass := upper(regexp_replace(coalesce(p->>'passport_no', ''), '\s', '', 'g'));
  if nat is not null and nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if country is not null and country !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
  if pass <> '' and pass !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
  begin
    entry := nullif(p->>'entry_date', '')::date;
    until := nullif(p->>'stay_permitted_until', '')::date;
    bd := nullif(p->>'birth_date', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  if entry is not null and entry > today then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
  if entry is not null and until is not null and until < entry then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;

  -- name, gender, birth date: only the keys that were sent are changed
  if p ? 'first_name' or p ? 'last_name' or p ? 'gender' or p ? 'birth_date' then
    fn  := case when p ? 'first_name'  then nullif(btrim(p->>'first_name'), '')  else g.first_name end;
    mn  := case when p ? 'middle_name' then nullif(btrim(p->>'middle_name'), '') else g.middle_name end;
    ln  := case when p ? 'last_name'   then nullif(btrim(p->>'last_name'), '')   else g.last_name end;
    gen := case when p ? 'gender'      then nullif(p->>'gender', '')             else g.gender end;
    bd  := case when p ? 'birth_date'  then bd else g.birth_date end;
    nolast := ln is null and coalesce(p->>'no_last_name' in ('1','true','on'), false);
    if length(fn) > 80 or length(mn) > 80 or length(ln) > 80 then raise exception 'name is too long' using errcode = 'P0001'; end if;
    if gen is not null and gen not in ('M','F','X') then raise exception 'gender is required' using errcode = 'P0001'; end if;
    if bd is not null and (bd > today or bd < date '1900-01-01') then raise exception 'invalid date' using errcode = 'P0001'; end if;
    update public.guests set first_name = fn, middle_name = mn, last_name = ln, no_last_name = nolast, gender = gen, birth_date = bd,
           full_name = case when fn is not null and (ln is not null or nolast)
                            then concat_ws(' ', fn, mn, ln) else full_name end
     where id = g.id;
  end if;

  if nat is distinct from g.nationality and nat is not null then
    update public.guests set nationality = nat where id = g.id;
  end if;

  select * into d from public.guest_documents where guest_id = g.id and doc_type = 'passport';
  if pass = '' and d.passport_no_enc is null then
    -- no passport yet: store the other details, passport can follow later
    insert into public.guest_documents(property_id, guest_id, issuing_country, visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set issuing_country = excluded.issuing_country, visa_type = excluded.visa_type,
      entry_date = excluded.entry_date, point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  else
    insert into public.guest_documents(property_id, guest_id, passport_no_enc, passport_last4, issuing_country, visa_type,
                                       entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (g.property_id, g.id, case when pass <> '' then private.enc(pass) end, case when pass <> '' then right(pass, 4) end,
            country, nullif(trim(p->>'visa_type'), ''), entry, nullif(trim(p->>'point_of_entry'), ''),
            nullif(upper(trim(p->>'arrival_card_no')), ''), until, now())
    on conflict (guest_id, doc_type) do update set
      passport_no_enc = coalesce(excluded.passport_no_enc, public.guest_documents.passport_no_enc),
      passport_last4 = coalesce(excluded.passport_last4, public.guest_documents.passport_last4),
      issuing_country = excluded.issuing_country, visa_type = excluded.visa_type, entry_date = excluded.entry_date,
      point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
      stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
  end if;
  perform private.audit(g.property_id, 'save_tm30_info', 'guest_documents', g.id::text, null,
    jsonb_build_object('passport_changed', pass <> '', 'nationality', nat));
end $$;

-- ---------------------------------------------------------------------
-- 3. "Reported" needs an evidence file that is really in the private storage
-- ---------------------------------------------------------------------
-- Returns the evidence path to store: the new file, or the one already recorded when only correcting the reference.
create or replace function private.tm30_evidence(p_property uuid, p_new text, p_old text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v text := nullif(btrim(p_new), ''); found_file boolean := true;
begin
  if v is null then
    if p_old is null then raise exception 'evidence file is required' using errcode = 'P0001'; end if;
    return p_old;
  end if;
  if split_part(v, '/', 1) <> p_property::text then raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  if to_regclass('storage.objects') is not null then
    execute 'select exists (select 1 from storage.objects where bucket_id = ''tm30'' and name = $1)' into found_file using v;
  end if;
  if not found_file then raise exception 'invalid evidence file' using errcode = 'P0001'; end if;
  return v;
end $$;

create or replace function public.confirm_tm30(p_reservation uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare r record; tid uuid; ref text := nullif(trim(p_reference), ''); ev text;
begin
  select * into r from public.reservations where id = p_reservation;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(r.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.reservation_guests where reservation_id = r.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  ev := private.tm30_evidence(r.property_id, p_evidence,
          (select evidence_path from public.tm30_reports where reservation_id = r.id and guest_id = p_guest));
  insert into public.tm30_reports(property_id, reservation_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (r.property_id, r.id, p_guest, p_reported_at, ref, ev, auth.uid(), now())
  on conflict (reservation_id, guest_id) do update set reported_at = excluded.reported_at,
    reference_no = excluded.reference_no, evidence_path = excluded.evidence_path,
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(r.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest));
  return tid;
end $$;

create or replace function public.confirm_tm30_lease(p_lease uuid, p_guest uuid, p_reference text, p_reported_at timestamptz, p_evidence text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare l record; tid uuid; ref text := nullif(trim(p_reference), ''); ev text;
begin
  select * into l from public.leases where id = p_lease;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.can(l.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.lease_occupants where lease_id = l.id and guest_id = p_guest) then
    raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
  if ref is null then raise exception 'reference number is required' using errcode = 'P0001'; end if;
  if p_reported_at is null or p_reported_at > now() + interval '5 minutes' then
    raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
  ev := private.tm30_evidence(l.property_id, p_evidence,
          (select evidence_path from public.tm30_reports where lease_id = l.id and guest_id = p_guest));
  insert into public.tm30_reports(property_id, lease_id, guest_id, reported_at, reference_no, evidence_path, confirmed_by, confirmed_at)
  values (l.property_id, l.id, p_guest, p_reported_at, ref, ev, auth.uid(), now())
  on conflict (lease_id, guest_id) do update set reported_at = excluded.reported_at, reference_no = excluded.reference_no,
    evidence_path = excluded.evidence_path,
    confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at
  returning id into tid;
  perform private.audit(l.property_id, 'confirm_tm30', 'tm30_reports', tid::text, null,
    jsonb_build_object('reference_no', ref, 'reported_at', p_reported_at, 'guest_id', p_guest, 'lease_id', l.id));
  return tid;
end $$;

-- ---------------------------------------------------------------------
-- 4 + 5. Online check-in: real issuing country, and no duplicate people
-- ---------------------------------------------------------------------
create or replace function public.checkin_submit(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; sid uuid; g jsonb; n int := 0; nat text; idno text; kind text; bd date; today date; fid uuid;
        fn text; ln text; ed date; until date; iss text;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions
  for update;
  if not found then return jsonb_build_object('ok', false); end if;
  today := private.today_at(l.property_id);
  if jsonb_typeof(p->'guests') <> 'array' or jsonb_array_length(p->'guests') not between 1 and l.expected_guests + 2 then
    raise exception 'guests required' using errcode = 'P0001'; end if;
  if not coalesce((p->>'house_rules_ok')::boolean, false) or not coalesce((p->>'privacy_ok')::boolean, false) then
    raise exception 'please accept the house rules and privacy notice' using errcode = 'P0001'; end if;
  insert into public.checkin_submissions(property_id, link_id, arrival_date, arrival_time, house_rules_ok, privacy_ok, lang)
  values (l.property_id, l.id, nullif(p->>'arrival_date','')::date, nullif(p->>'arrival_time','')::time, true, true,
          case when p->>'lang' = 'en' then 'en' else 'th' end)
  returning id into sid;
  for g in select * from jsonb_array_elements(p->'guests') loop
    n := n + 1;
    iss := nullif(upper(btrim(coalesce(g->>'issuing_country', ''))), '');
    fn := btrim(coalesce(g->>'first_name', '')); ln := btrim(coalesce(g->>'last_name', ''));
    nat := upper(btrim(coalesce(g->>'nationality', '')));
    idno := upper(regexp_replace(coalesce(g->>'id_no', ''), '[\s-]', '', 'g'));
    if fn = '' or ln = '' or length(fn) > 80 or length(ln) > 80 then raise exception 'name is required' using errcode = 'P0001'; end if;
    if nat !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
    if iss is not null and iss !~ '^[A-Z]{3}$' then raise exception 'nationality_invalid' using errcode = 'P0001'; end if;
    if coalesce(g->>'gender', '') not in ('M','F','X') then raise exception 'gender is required' using errcode = 'P0001'; end if;
    begin bd := (g->>'birth_date')::date; ed := nullif(g->>'entry_date','')::date; until := nullif(g->>'stay_permitted_until','')::date;
    exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
    if bd is null or bd > today or bd < date '1900-01-01' then raise exception 'invalid date' using errcode = 'P0001'; end if;
    if nat = 'THA' then
      kind := 'thai_id';
      if not private.thai_id_ok(idno) then raise exception 'Thai ID number is not valid' using errcode = 'P0001'; end if;
    else
      kind := 'passport';
      if idno !~ '^[A-Z0-9]{5,20}$' then raise exception 'passport number looks wrong' using errcode = 'P0001'; end if;
      if ed is null then raise exception 'entry date is required' using errcode = 'P0001'; end if;
      if ed > today then raise exception 'entry date cannot be in the future' using errcode = 'P0001'; end if;
      if until is not null and until < ed then raise exception 'permitted stay ends before entry' using errcode = 'P0001'; end if;
    end if;
    fid := private.store_file(l.property_id, 'id_photo', g->>'photo_mime', g->>'photo_b64', today + 60);
    insert into public.checkin_submission_guests(property_id, submission_id, is_primary, first_name, middle_name, last_name,
      nationality, gender, birth_date, phone, id_kind, id_no_enc, id_last4, entry_date, visa_type, point_of_entry,
      arrival_card_no, stay_permitted_until, issuing_country, doc_file_id)
    values (l.property_id, sid, n = 1, fn, nullif(btrim(g->>'middle_name'), ''), ln, nat, g->>'gender', bd,
      nullif(left(btrim(g->>'phone'), 30), ''), kind, private.enc(idno), right(idno, 4),
      case when kind = 'passport' then ed end, case when kind = 'passport' then nullif(left(btrim(g->>'visa_type'), 40), '') end,
      case when kind = 'passport' then nullif(left(btrim(g->>'point_of_entry'), 80), '') end,
      case when kind = 'passport' then nullif(upper(left(btrim(g->>'arrival_card_no'), 40)), '') end,
      case when kind = 'passport' then until end, case when kind = 'passport' then iss end, fid);
  end loop;
  update public.checkin_links set submissions = submissions + 1 where id = l.id;
  perform private.notify(l.property_id, 'tm30', 'checkin_submitted', jsonb_build_object('submission_id', sid, 'guests', n));
  return jsonb_build_object('ok', true, 'guests', n);
end $$;

create or replace function public.checkin_inbox(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(x order by x->>'submitted_at' desc) from (
    select jsonb_build_object('id', s.id, 'status', s.status, 'submitted_at', s.submitted_at, 'arrival_date', s.arrival_date,
      'arrival_time', s.arrival_time, 'lang', s.lang, 'reject_reason', s.reject_reason,
      'kind', case when l.lease_id is null then 'daily' else 'monthly' end, 'reservation_id', l.reservation_id, 'lease_id', l.lease_id,
      'room', coalesce((select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = l.reservation_id),
                       (select rm.code from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id)),
      'guests', (select jsonb_agg(jsonb_build_object('id', g.id, 'is_primary', g.is_primary, 'first_name', g.first_name,
                  'middle_name', g.middle_name, 'last_name', g.last_name, 'nationality', g.nationality, 'gender', g.gender,
                  'birth_date', g.birth_date, 'phone', g.phone, 'id_kind', g.id_kind, 'id_last4', g.id_last4,
                  'entry_date', g.entry_date, 'visa_type', g.visa_type, 'point_of_entry', g.point_of_entry,
                  'arrival_card_no', g.arrival_card_no, 'stay_permitted_until', g.stay_permitted_until, 'issuing_country', g.issuing_country,
                  'has_photo', g.doc_file_id is not null, 'doc_file_id', g.doc_file_id) order by g.is_primary desc, g.last_name)
                 from public.checkin_submission_guests g where g.submission_id = s.id)) x
    from public.checkin_submissions s join public.checkin_links l on l.id = s.link_id
    where s.property_id = p_property and s.submitted_at > now() - interval '120 days') q), '[]'::jsonb);
end $$;

-- Approve: people already in the stay are updated, only new people are added.
create or replace function public.checkin_review(p_submission uuid, p_approve boolean, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record; l record; g record; gid uuid; prim uuid; fullname text; prop uuid;
        stay uuid; who jsonb := '{}'::jsonb; used uuid[] := '{}';
begin
  select * into s from public.checkin_submissions where id = p_submission for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  prop := s.property_id;
  if not (private.can(prop, 'tm30') and private.can(prop, 'guests')) then raise exception 'forbidden' using errcode = '42501'; end if;
  if s.status <> 'submitted' then raise exception 'already reviewed' using errcode = 'P0001'; end if;
  select * into l from public.checkin_links where id = s.link_id;
  if not p_approve then
    if coalesce(btrim(p_reason), '') = '' then raise exception 'please give a reason' using errcode = 'P0001'; end if;
    update public.checkin_submissions set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), reject_reason = btrim(p_reason) where id = s.id;
    perform private.audit(prop, 'checkin_reject', 'checkin_submissions', s.id::text, null, jsonb_build_object('reason', p_reason));
    return;
  end if;
  stay := coalesce(l.reservation_id, l.lease_id);
  -- one approval at a time per stay, so two approvals cannot both add the same person
  if l.reservation_id is not null then
    perform 1 from public.reservations where id = stay for update;
    select guest_id into prim from public.reservation_guests where reservation_id = stay and is_primary;
  else
    perform 1 from public.leases where id = stay for update;
    select guest_id into prim from public.lease_occupants where lease_id = stay and is_primary;
  end if;

  -- Who is already in this stay? First by the same document number, for everyone ...
  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name, id loop
    select x.guest_id into gid
      from (select guest_id from public.reservation_guests where reservation_id = stay
            union all select guest_id from public.lease_occupants where lease_id = stay) x
      join public.guest_documents gd on gd.guest_id = x.guest_id and gd.doc_type = g.id_kind
     where gd.passport_no_enc is not null and private.dec(gd.passport_no_enc) = private.dec(g.id_no_enc) and x.guest_id <> all(used)
     order by (x.guest_id = prim) desc nulls last limit 1;
    if gid is not null then who := who || jsonb_build_object(g.id::text, gid); used := used || gid; end if;
  end loop;
  -- ... then by the same name. A different nationality or birth date is another person, and a different
  -- document number counts as the same person only when the birth date is known and equal.
  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name, id loop
    continue when who ? g.id::text;
    select x.guest_id into gid
      from (select guest_id from public.reservation_guests where reservation_id = stay
            union all select guest_id from public.lease_occupants where lease_id = stay) x
      join public.guests gu on gu.id = x.guest_id
     where x.guest_id <> all(used)
       and lower(regexp_replace(btrim(gu.full_name), '\s+', ' ', 'g'))
           in (lower(regexp_replace(concat_ws(' ', g.first_name, g.middle_name, g.last_name), '\s+', ' ', 'g')),
               lower(regexp_replace(concat_ws(' ', g.first_name, g.last_name), '\s+', ' ', 'g')))
       and (gu.nationality is null or gu.nationality = g.nationality)
       and (gu.birth_date = g.birth_date
            or (gu.birth_date is null and not exists (select 1 from public.guest_documents gd
                                                       where gd.guest_id = gu.id and gd.passport_no_enc is not null)))
     order by (x.guest_id = prim) desc nulls last limit 1;
    if gid is not null then who := who || jsonb_build_object(g.id::text, gid); used := used || gid; end if;
  end loop;

  for g in select * from public.checkin_submission_guests where submission_id = s.id order by is_primary desc, last_name, id loop
    fullname := concat_ws(' ', g.first_name, g.middle_name, g.last_name);
    gid := (who->>g.id::text)::uuid;
    -- the main person of the form fills the booking's main guest, unless that is someone else on this form
    if gid is null and g.is_primary and prim is not null and prim <> all(used) then gid := prim; used := used || gid; end if;
    if gid is not null then
      update public.guests set full_name = fullname, first_name = g.first_name, middle_name = g.middle_name, last_name = g.last_name,
             no_last_name = false, nationality = g.nationality, gender = g.gender, birth_date = g.birth_date,
             phone = coalesce(g.phone, phone), consent_at = s.submitted_at
       where id = gid;
    else
      insert into public.guests(property_id, full_name, first_name, middle_name, last_name, nationality, gender, birth_date, phone, consent_at)
      values (prop, fullname, g.first_name, g.middle_name, g.last_name, g.nationality, g.gender, g.birth_date, g.phone, s.submitted_at)
      returning id into gid;
      if l.reservation_id is not null then
        insert into public.reservation_guests(property_id, reservation_id, guest_id, is_primary)
        values (prop, l.reservation_id, gid, prim is null and g.is_primary);
      else
        insert into public.lease_occupants(property_id, lease_id, guest_id, is_primary)
        values (prop, l.lease_id, gid, prim is null and g.is_primary);
      end if;
    end if;
    insert into public.guest_documents(property_id, guest_id, doc_type, passport_no_enc, passport_last4, issuing_country,
        visa_type, entry_date, point_of_entry, arrival_card_no, stay_permitted_until, updated_at)
    values (prop, gid, g.id_kind, g.id_no_enc, g.id_last4, g.issuing_country,
        g.visa_type, g.entry_date, g.point_of_entry, g.arrival_card_no, g.stay_permitted_until, now())
    on conflict (guest_id, doc_type) do update set passport_no_enc = excluded.passport_no_enc, passport_last4 = excluded.passport_last4,
        -- keep a known country when the same passport is sent again without one
        issuing_country = coalesce(excluded.issuing_country,
          case when private.dec(public.guest_documents.passport_no_enc) = private.dec(excluded.passport_no_enc)
               then public.guest_documents.issuing_country end), visa_type = excluded.visa_type, entry_date = excluded.entry_date,
        point_of_entry = excluded.point_of_entry, arrival_card_no = excluded.arrival_card_no,
        stay_permitted_until = excluded.stay_permitted_until, updated_at = now();
    update public.checkin_submission_guests set guest_id = gid where id = g.id;
  end loop;
  if l.reservation_id is not null and s.arrival_time is not null then
    update public.reservations set expected_arrival_time = s.arrival_time where id = l.reservation_id and expected_arrival_time is null;
  end if;
  update public.checkin_submissions set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now() where id = s.id;
  perform private.audit(prop, 'checkin_approve', 'checkin_submissions', s.id::text, null, null);
end $$;

-- ---------------------------------------------------------------------
-- 6. Who may call what
-- ---------------------------------------------------------------------
revoke all on function private.purge_id_photos(uuid), private.purge_id_photos_all(),
  private.tm30_evidence(uuid, text, text) from public, anon, authenticated;
revoke all on function private.tm30_missing(text, text, boolean, text, date, text, text, date) from public, anon;
grant execute on function private.tm30_missing(text, text, boolean, text, date, text, text, date) to authenticated;
revoke all on function public.purge_id_photos(uuid), public.id_photo_status(uuid) from public, anon;
grant execute on function public.purge_id_photos(uuid), public.id_photo_status(uuid) to authenticated;

-- ===== 20270117000043_guest_document_files.sql =====
-- แฟ้มเอกสารแขกต่างชาติ: passport photo + official TM.30 result, kept together per person per stay.
--   1. stay_documents links an encrypted file to one person in one stay (booking or lease). A new stay never touches an old one.
--   2. TM.30 results are stored encrypted in the database (so they are inside the encrypted backup), not in Storage.
--   3. One result file can cover several people; each person gets a list of areas to black out (the other people).
--   4. "Reported, waiting for the file" is its own state. "Reported" still needs the official result file.
--   5. How long files are kept is a setting, counted from check-out / move-out. The nightly job deletes them.
-- Additive: no guest, booking, lease or report already stored is deleted or rewritten by running this file.

-- ---------------------------------------------------------------------
-- 1. Settings, file kinds, table
-- ---------------------------------------------------------------------
alter table public.properties
  add column if not exists passport_photo_days int not null default 60 check (passport_photo_days between 1 and 365),
  add column if not exists tm30_file_days int not null default 365 check (tm30_file_days between 1 and 1825);

alter table public.secure_files drop constraint if exists secure_files_kind_check;
alter table public.secure_files add constraint secure_files_kind_check
  check (kind in ('slip','id_photo','contract','meter_photo','brand_image','repair_photo','restricted_doc','tm30_result','guest_doc'));

create table public.stay_documents (
  id             uuid primary key default gen_random_uuid(),
  property_id    uuid not null references public.properties(id) on delete cascade,
  reservation_id uuid,
  lease_id       uuid,
  guest_id       uuid not null,
  kind           text not null check (kind in ('passport','tm30','other')),
  file_id        uuid,                                   -- null after the file was deleted
  label          text check (length(label) <= 120),
  mask           jsonb not null default '[]'::jsonb,     -- areas that belong to other people: [{p,x,y,w,h}] page + fractions 0..1
  shared         boolean not null default false,         -- the file also covers other people
  created_by     uuid default auth.uid(),
  created_at     timestamptz not null default now(),
  purged_at      timestamptz,                            -- deleted by the retention rule
  removed_at     timestamptz,                            -- replaced or removed by a person
  removed_by     uuid,
  removed_reason text,
  foreign key (property_id, reservation_id) references public.reservations(property_id, id) on delete cascade,
  foreign key (property_id, lease_id) references public.leases(property_id, id) on delete cascade,
  foreign key (property_id, guest_id) references public.guests(property_id, id),
  foreign key (property_id, file_id) references public.secure_files(property_id, id),
  check (num_nonnulls(reservation_id, lease_id) = 1),
  check (jsonb_typeof(mask) = 'array')
);
create index on public.stay_documents (property_id, guest_id);
create index on public.stay_documents (file_id);
create unique index stay_documents_one_live on public.stay_documents (coalesce(reservation_id, lease_id), guest_id, kind)
  where removed_at is null and kind in ('passport','tm30');

alter table public.stay_documents enable row level security;
alter table public.stay_documents force row level security;
create policy sdoc_read on public.stay_documents for select to authenticated using (private.can(property_id, 'tm30'));
revoke all on public.stay_documents from anon, authenticated;
grant select on public.stay_documents to authenticated;
create trigger audit_stay_documents after insert or update or delete on public.stay_documents
  for each row execute function private.audit_row();

-- The reference number is optional now: some official results do not show one. The result file is what proves it.
do $$
declare c text;
begin
  for c in select conname from pg_constraint where conrelid = 'public.tm30_reports'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) like '%reference_no%' loop
    execute format('alter table public.tm30_reports drop constraint %I', c);
  end loop;
end $$;
alter table public.tm30_reports add constraint tm30_confirmed_has_time check (confirmed_at is null or reported_at is not null);
-- what was reported, as it was at that time: a later stay with a new visa or passport must not change this record
alter table public.tm30_reports add column if not exists reported_as jsonb;

-- ---------------------------------------------------------------------
-- 2. Every stay of every person, past ones included
-- ---------------------------------------------------------------------
create or replace function private.guest_stays(p_property uuid)
returns table (kind text, stay_id uuid, reservation_id uuid, lease_id uuid, guest_id uuid, booking_ref text, channel text,
               room text, check_in date, check_out date, arrived_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select 'daily', r.id, r.id, null::uuid, rg.guest_id, r.external_uid, r.channel::text,
         (select string_agg(rm.code, ', ' order by rm.code) from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = r.id),
         r.check_in_date, r.check_out_date, r.actual_check_in_at
    from public.reservations r join public.reservation_guests rg on rg.reservation_id = r.id
   where r.property_id = p_property and r.status not in ('cancelled','no_show')
  union all
  select 'monthly', l.id, null, l.id, o.guest_id, l.lease_no, 'monthly', rm.code, l.start_date,
         case when l.status = 'ended' then coalesce(l.move_out_date, (l.ended_at at time zone 'Asia/Bangkok')::date, l.end_date)
              else coalesce(l.move_out_date, l.end_date) end, l.moved_in_at
    from public.leases l join public.lease_occupants o on o.lease_id = l.id join public.rooms rm on rm.id = l.room_id
   where l.property_id = p_property and l.status in ('active','notice','ended')
$$;

-- One word per person per stay. Thai people need no TM.30. Nothing here ever turns into "reported" by itself:
-- p_confirmed is set only by a person who attached the official result.
create or replace function private.doc_status(p_nationality text, p_check_in date, p_arrived timestamptz, p_tm30 text, p_passport boolean,
                                              p_reported timestamptz, p_confirmed boolean, p_has_result boolean, p_pending boolean)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_nationality = 'THA' then 'not_required'
    when p_nationality is null or p_pending
      or (p_reported is not null and (p_reported at time zone 'Asia/Bangkok')::date
            < least(p_check_in, coalesce((p_arrived at time zone 'Asia/Bangkok')::date, p_check_in))) then 'review'
    when p_reported is not null and not (p_confirmed and p_has_result) then 'wait_result'
    when not p_passport then 'wait_passport'
    when p_reported is not null then 'complete'
    when p_arrived is not null and p_tm30 in ('ready','overdue') then 'wait_report'
    else 'has_passport' end
$$;

create or replace function private.guest_doc_rows(p_property uuid)
returns table (kind text, stay_id uuid, guest_id uuid, booking_ref text, channel text, room text, check_in date, check_out date,
               arrived_at timestamptz, due_at timestamptz, full_name text, nationality text, passport_last4 text, missing text[],
               has_passport boolean, has_result boolean, reported_at timestamptz, reference_no text, confirmed_at timestamptz,
               operator uuid, evidence_path text, pending boolean, doc_status text)
language sql stable security definer set search_path = '' as $$
  select x.kind, x.stay_id, x.guest_id, x.booking_ref, x.channel, x.room, x.check_in, x.check_out, x.arrived_at, x.arrived_at + interval '24 hours',
         coalesce(t.reported_as->>'full_name', g.full_name), g.nationality::text, coalesce(t.reported_as->>'passport_last4', d.passport_last4), m.missing,
         f.pass, f.res or t.evidence_path is not null, t.reported_at, t.reference_no, t.confirmed_at, t.confirmed_by, t.evidence_path, s.pending,
         private.doc_status(g.nationality::text, x.check_in, x.arrived_at,
           case when x.arrived_at is not null and now() > x.arrived_at + interval '24 hours' then 'overdue'
                when cardinality(m.missing) > 0 then 'waiting_info' else 'ready' end,
           f.pass, t.reported_at, t.confirmed_at is not null, f.res or t.evidence_path is not null, s.pending)
    from private.guest_stays(p_property) x
    join public.guests g on g.id = x.guest_id
    left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
    left join public.tm30_reports t on t.guest_id = g.id and (t.reservation_id = x.reservation_id or t.lease_id = x.lease_id)
    cross join lateral (select private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date) as missing) m
    cross join lateral (select coalesce(bool_or(sd.kind = 'passport'), false) as pass, coalesce(bool_or(sd.kind = 'tm30'), false) as res
                          from public.stay_documents sd
                         where sd.guest_id = g.id and coalesce(sd.reservation_id, sd.lease_id) = x.stay_id and sd.removed_at is null) f
    cross join lateral (select exists (select 1 from public.checkin_submissions cs join public.checkin_links cl on cl.id = cs.link_id
                                        where cs.status = 'submitted' and coalesce(cl.reservation_id, cl.lease_id) = x.stay_id) as pending) s
$$;

create or replace function private.user_label(p_property uuid, p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select coalesce((select a.display_name from public.login_accounts a where a.user_id = p_user and a.property_id = p_property),
                  (select m.role::text from public.memberships m where m.user_id = p_user and m.property_id = p_property))
$$;

-- p: {q, room, from, to, status}. q = name or booking code. Thai people are left out unless asked for by status or by q.
create or replace function public.guest_docs_search(p_property uuid, p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare term text := lower(nullif(btrim(p->>'q'), '')); rm text := nullif(btrim(p->>'room'), ''); st text := nullif(p->>'status', ''); a date; b date; res jsonb;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  begin a := nullif(p->>'from', '')::date; b := nullif(p->>'to', '')::date;
  exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  with hit as (
    select r.* from private.guest_doc_rows(p_property) r
     where (term is null or position(term in lower(r.full_name)) > 0 or position(term in lower(coalesce(r.booking_ref, ''))) > 0)
       and (rm is null or rm = any (string_to_array(r.room, ', ')))
       and (b is null or r.check_in <= b) and (a is null or coalesce(r.check_out, 'infinity'::date) >= a)
  ), pick as (
    select * from hit where case when st is not null then doc_status = st else doc_status <> 'not_required' or term is not null end
     order by check_in desc, room, full_name limit 300
  )
  select jsonb_build_object(
    'counts', coalesce((select jsonb_object_agg(doc_status, n) from (select doc_status, count(*) n from hit group by 1) c), '{}'::jsonb),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'stay_id', stay_id, 'guest_id', guest_id, 'booking_ref', booking_ref, 'channel', channel,
        'room', room, 'check_in', check_in, 'check_out', check_out, 'arrived_at', arrived_at, 'due_at', due_at, 'full_name', full_name, 'nationality', nationality,
        'passport_last4', passport_last4, 'has_passport', has_passport, 'has_result', has_result, 'reported_at', reported_at,
        'reference_no', reference_no, 'doc_status', doc_status) order by check_in desc, room, full_name) from pick), '[]'::jsonb)) into res;
  return res;
end $$;

-- Everything the document page of one person in one stay needs. Never contains a file or a full passport number.
create or replace function public.guest_doc_detail(p_stay uuid, p_guest uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare prop uuid; r record; g record; d record; num text;
begin
  select property_id into prop from public.guests where id = p_guest;
  if prop is null or not private.can(prop, 'tm30') then raise exception 'not found' using errcode = 'P0002'; end if;
  select * into r from private.guest_doc_rows(prop) x where x.stay_id = p_stay and x.guest_id = p_guest;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;
  select * into g from public.guests where id = p_guest;
  select * into d from public.guest_documents where guest_id = p_guest and doc_type = 'passport';
  num := private.dec(d.passport_no_enc);
  return jsonb_build_object(
    'kind', r.kind, 'stay_id', r.stay_id, 'guest_id', r.guest_id, 'booking_ref', r.booking_ref, 'channel', r.channel, 'room', r.room,
    'check_in', r.check_in, 'check_out', r.check_out, 'arrived_at', r.arrived_at, 'due_at', r.due_at, 'full_name', r.full_name,
    'first_name', g.first_name, 'middle_name', g.middle_name, 'last_name', g.last_name, 'no_last_name', g.no_last_name, 'gender', g.gender,
    'birth_date', g.birth_date, 'nationality', g.nationality, 'missing', to_jsonb(r.missing), 'passport_last4', d.passport_last4,
    'issuing_country', d.issuing_country, 'visa_type', d.visa_type, 'entry_date', d.entry_date, 'point_of_entry', d.point_of_entry,
    'arrival_card_no', d.arrival_card_no, 'stay_permitted_until', d.stay_permitted_until,
    'reference_no', r.reference_no, 'reported_at', r.reported_at, 'confirmed_at', r.confirmed_at, 'evidence_path', r.evidence_path,
    'operator', private.user_label(prop, r.operator), 'pending', r.pending, 'doc_status', r.doc_status,
    'reported_as', (select t.reported_as from public.tm30_reports t where t.guest_id = p_guest and coalesce(t.reservation_id, t.lease_id) = p_stay),
    'status', case when r.nationality is null then 'need_nationality' when r.confirmed_at is not null then 'reported'
                   when r.reported_at is not null then 'awaiting_result'
                   when r.arrived_at is not null and now() > r.due_at then 'overdue'
                   when cardinality(r.missing) > 0 then 'waiting_info' else 'ready' end,
    'docs', coalesce((select jsonb_agg(jsonb_build_object('id', sd.id, 'kind', sd.kind, 'label', sd.label, 'has_file', sd.file_id is not null, 'mime', f.mime,
                 'mask', sd.mask, 'shared', sd.shared, 'created_at', sd.created_at, 'by', private.user_label(prop, sd.created_by),
                 'purged_at', sd.purged_at, 'delete_on', private.file_due(sd.file_id)) order by sd.created_at)
               from public.stay_documents sd left join public.secure_files f on f.id = sd.file_id
              where sd.guest_id = p_guest and coalesce(sd.reservation_id, sd.lease_id) = p_stay and sd.removed_at is null), '[]'::jsonb),
    -- the same person's other stays: the same guest record, or the same passport number
    'other_stays', coalesce((select jsonb_agg(jsonb_build_object('stay_id', o.stay_id, 'guest_id', o.guest_id, 'room', o.room, 'check_in', o.check_in,
                 'check_out', o.check_out, 'doc_status', o.doc_status) order by o.check_in desc)
               from private.guest_doc_rows(prop) o left join public.guest_documents od on od.guest_id = o.guest_id and od.doc_type = 'passport'
              where o.stay_id <> p_stay and (o.guest_id = p_guest
                 or (num is not null and od.passport_last4 = d.passport_last4 and private.dec(od.passport_no_enc) = num))), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 3. How long files are kept
-- ---------------------------------------------------------------------
-- The day a file may be deleted. A file linked to stays: the last check-out + the days in Settings; a lease still running: no date.
-- A photo not linked to a stay (not approved yet, or refused): its own date, 60 days after it was sent.
create or replace function private.file_due(p_file uuid)
returns date language sql stable security definer set search_path = '' as $$
  select case when x.n = 0 then f.purge_after when x.open then null
              else x.last_out + case when f.kind = 'tm30_result' then p.tm30_file_days else p.passport_photo_days end end
    from public.secure_files f join public.properties p on p.id = f.property_id
    cross join lateral (
      select count(*) as n, coalesce(bool_or(l.id is not null and l.status in ('draft','active','notice')), false) as open,
             max(coalesce(r.check_out_date, l.move_out_date, (l.ended_at at time zone 'Asia/Bangkok')::date, l.end_date, (sd.created_at at time zone 'Asia/Bangkok')::date)) as last_out
        from public.stay_documents sd left join public.reservations r on r.id = sd.reservation_id left join public.leases l on l.id = sd.lease_id
       where sd.file_id = f.id) x
   where f.id = p_file
$$;

-- same name as before: the nightly job 'hostflow-purge-id-photos' keeps calling it
create or replace function private.purge_id_photos(p_property uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare dead uuid[]; n int;
begin
  select coalesce(array_agg(id), '{}') into dead from public.secure_files
   where property_id = p_property and kind in ('id_photo','tm30_result','guest_doc') and private.file_due(id) <= private.today_at(p_property);
  if cardinality(dead) = 0 then return 0; end if;
  update public.checkin_submission_guests set doc_file_id = null where doc_file_id = any (dead);
  update public.stay_documents set file_id = null, purged_at = now() where file_id = any (dead);
  delete from public.secure_files where id = any (dead);
  get diagnostics n = row_count;
  perform private.audit(p_property, 'purge_id_photos', 'secure_files', null, null, jsonb_build_object('deleted', n));
  return n;
end $$;

create or replace function public.id_photo_status(p_property uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r record; job boolean := false; today date;
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  today := private.today_at(p_property);
  select count(*) filter (where kind = 'id_photo') as total, count(*) filter (where kind = 'tm30_result') as results,
         count(*) filter (where due < today) as overdue, min(due) as next_on
    into r from (select kind, private.file_due(id) as due from public.secure_files
                  where property_id = p_property and kind in ('id_photo','tm30_result','guest_doc')) f;
  if to_regclass('cron.job') is not null then
    execute $q$select exists (select 1 from cron.job where jobname = 'hostflow-purge-id-photos' and active)$q$ into job;
  end if;
  return (select jsonb_build_object('total', r.total, 'results', r.results, 'overdue', r.overdue, 'next_on', r.next_on, 'auto', job,
                                    'photo_days', p.passport_photo_days, 'result_days', p.tm30_file_days)
            from public.properties p where p.id = p_property);
end $$;

create or replace function public.set_doc_retention(p_property uuid, p_photo int, p_result int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner(p_property) then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_photo is null or p_result is null or p_photo not between 1 and 365 or p_result not between 1 and 1825 then
    raise exception 'invalid number' using errcode = 'P0001'; end if;
  update public.properties set passport_photo_days = p_photo, tm30_file_days = p_result where id = p_property;
end $$;

-- ---------------------------------------------------------------------
-- 4. Adding, opening and removing files
-- ---------------------------------------------------------------------
create or replace function private.stay_of(p_stay uuid, p_guest uuid)
returns table (property_id uuid, reservation_id uuid, lease_id uuid)
language plpgsql stable security definer set search_path = '' as $$
begin
  return query
    select rg.property_id, rg.reservation_id, null::uuid from public.reservation_guests rg where rg.reservation_id = p_stay and rg.guest_id = p_guest
    union all select o.property_id, null::uuid, o.lease_id from public.lease_occupants o where o.lease_id = p_stay and o.guest_id = p_guest;
  if not found then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
end $$;

-- Deletes a file nobody uses any more.
create or replace function private.drop_unused_file(p_file uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_file is null or exists (select 1 from public.stay_documents where file_id = p_file) then return; end if;
  update public.checkin_submission_guests set doc_file_id = null where doc_file_id = p_file;
  delete from public.secure_files where id = p_file and kind in ('id_photo','tm30_result','guest_doc');
end $$;

-- A passport photo or another needed document, for one person in one stay. A new passport photo replaces the old one of THIS stay only.
create or replace function public.guest_doc_add(p_stay uuid, p_guest uuid, p_kind text, p_mime text, p_b64 text, p_label text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare s record; fid uuid; old record; did uuid;
begin
  select * into s from private.stay_of(p_stay, p_guest);
  if not private.can(s.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('passport','other') then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if p_kind = 'other' and nullif(btrim(p_label), '') is null then raise exception 'please name the document' using errcode = 'P0001'; end if;
  if p_kind = 'passport' and exists (select 1 from public.guests where id = p_guest and nationality = 'THA') then
    raise exception 'Thai guests need no passport photo' using errcode = 'P0001'; end if;
  fid := private.store_file(s.property_id, case when p_kind = 'passport' then 'id_photo' else 'guest_doc' end, p_mime, p_b64, null);
  if fid is null then raise exception 'invalid file' using errcode = 'P0001'; end if;
  if p_kind = 'passport' then
    for old in select id, file_id from public.stay_documents
                where coalesce(reservation_id, lease_id) = p_stay and guest_id = p_guest and kind = 'passport' and removed_at is null for update loop
      update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = 'replaced', file_id = null where id = old.id;
      perform private.drop_unused_file(old.file_id);
    end loop;
  end if;
  insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id, label)
  values (s.property_id, s.reservation_id, s.lease_id, p_guest, p_kind, fid, left(nullif(btrim(p_label), ''), 120)) returning id into did;
  return did;
end $$;

create or replace function private.clean_areas(p jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare a jsonb; res jsonb := '[]'::jsonb; pg int; x numeric; y numeric; w numeric; h numeric;
begin
  if p is null or p = 'null'::jsonb then return res; end if;
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 40 then raise exception 'invalid area' using errcode = 'P0001'; end if;
  for a in select * from jsonb_array_elements(p) loop
    begin pg := (a->>'p')::int; x := (a->>'x')::numeric; y := (a->>'y')::numeric; w := (a->>'w')::numeric; h := (a->>'h')::numeric;
    exception when others then raise exception 'invalid area' using errcode = 'P0001'; end;
    if pg is null or x is null or y is null or w is null or h is null or pg not between 0 and 49 or x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > 1.001 or y + h > 1.001 then
      raise exception 'invalid area' using errcode = 'P0001'; end if;
    res := res || jsonb_build_object('p', pg, 'x', round(x, 4), 'y', round(y, 4), 'w', round(w, 4), 'h', round(h, 4));
  end loop;
  return res;
end $$;

create or replace function private.check_reported_at(p_at timestamptz)
returns void language plpgsql stable set search_path = '' as $$
begin
  if p_at is null or p_at > now() + interval '5 minutes' then raise exception 'reported time cannot be in the future' using errcode = 'P0001'; end if;
end $$;

-- What is written on the report, frozen at the time it is recorded.
create or replace function private.report_facts(p_guest uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('full_name', g.full_name, 'nationality', g.nationality, 'passport_last4', d.passport_last4,
           'issuing_country', d.issuing_country, 'visa_type', d.visa_type, 'entry_date', d.entry_date))
    from public.guests g left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport' where g.id = p_guest
$$;

-- "I have reported, the file comes later", or a correction of the time / reference. Never makes anything "reported" without the file.
create or replace function public.tm30_mark_reported(p_stay uuid, p_guest uuid, p_reported_at timestamptz, p_reference text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record; ref text := left(nullif(btrim(p_reference), ''), 100); tid uuid;
begin
  select * into s from private.stay_of(p_stay, p_guest);
  if not private.can(s.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if exists (select 1 from public.guests where id = p_guest and (nationality is null or nationality = 'THA')) then
    raise exception 'only a foreign guest needs TM.30' using errcode = 'P0001'; end if;
  perform private.check_reported_at(p_reported_at);
  select id into tid from public.tm30_reports where guest_id = p_guest and coalesce(reservation_id, lease_id) = p_stay for update;
  if tid is null then
    insert into public.tm30_reports(property_id, reservation_id, lease_id, guest_id, reported_at, reference_no, confirmed_by, reported_as)
    values (s.property_id, s.reservation_id, s.lease_id, p_guest, p_reported_at, ref, auth.uid(), private.report_facts(p_guest)) returning id into tid;
  else
    update public.tm30_reports set reported_at = p_reported_at, reference_no = ref, confirmed_by = auth.uid(),
           reported_as = coalesce(reported_as, private.report_facts(p_guest)) where id = tid;
  end if;
  perform private.audit(s.property_id, 'tm30_mark_reported', 'tm30_reports', tid::text, null,
    jsonb_build_object('reported_at', p_reported_at, 'reference_no', ref, 'guest_id', p_guest));
end $$;

-- Attach the official result to one or more people in one step.
-- p: {people: [{stay, guest, areas: [{p,x,y,w,h}]}], other_areas: [...], reported_at, reference, mime, b64, is_result: true, is_theirs: true}
-- areas = where this person's own details are; everyone else's areas are blacked out in this person's PDF.
create or replace function public.tm30_attach(p_property uuid, p jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare e jsonb; s record; fid uuid; at timestamptz; ref text := left(nullif(btrim(p->>'reference'), ''), 100); n int; others jsonb; own jsonb;
        hide jsonb; i int; j int; sh boolean; tid uuid; digest bytea; gid uuid; sid uuid; keys text[] := '{}';
begin
  if not private.can(p_property, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if jsonb_typeof(p->'people') is distinct from 'array' or jsonb_array_length(p->'people') not between 1 and 30 then
    raise exception 'please choose at least one person' using errcode = 'P0001'; end if;
  if p->>'is_result' is distinct from 'true' then raise exception 'please confirm this is the official result' using errcode = 'P0001'; end if;
  if p->>'is_theirs' is distinct from 'true' then raise exception 'please confirm the file is for these people' using errcode = 'P0001'; end if;
  begin at := (p->>'reported_at')::timestamptz; exception when others then raise exception 'invalid date' using errcode = 'P0001'; end;
  perform private.check_reported_at(at);
  n := jsonb_array_length(p->'people');
  others := private.clean_areas(p->'other_areas');
  sh := n > 1 or jsonb_array_length(others) > 0;

  for e in select * from jsonb_array_elements(p->'people') loop
    sid := private.try_uuid(e->>'stay'); gid := private.try_uuid(e->>'guest');
    select * into s from private.stay_of(sid, gid);
    if s.property_id <> p_property then raise exception 'guest is not in this booking' using errcode = 'P0001'; end if;
    if exists (select 1 from public.guests where id = gid and (nationality is null or nationality = 'THA')) then
      raise exception 'only a foreign guest needs TM.30' using errcode = 'P0001'; end if;
    if sh and jsonb_array_length(private.clean_areas(e->'areas')) = 0 then
      raise exception 'please mark each person in the file' using errcode = 'P0001'; end if;
    if (sid::text || gid::text) = any (keys) then raise exception 'please choose at least one person' using errcode = 'P0001'; end if;
    keys := keys || (sid::text || gid::text);
  end loop;

  begin digest := extensions.digest(decode(p->>'b64', 'base64'), 'sha256'); exception when others then raise exception 'invalid file' using errcode = 'P0001'; end;
  -- the same file cannot quietly become the proof for somebody else, or for another stay
  perform pg_advisory_xact_lock(hashtext('tm30_attach' || p_property::text));
  if exists (select 1 from public.stay_documents sd join public.secure_files f on f.id = sd.file_id
              where f.property_id = p_property and f.sha256 = digest and sd.removed_at is null and sd.kind = 'tm30'
                and (coalesce(sd.reservation_id, sd.lease_id)::text || sd.guest_id::text) <> all (keys)) then
    raise exception 'this result is already used for someone else' using errcode = 'P0001'; end if;
  fid := private.store_file(p_property, 'tm30_result', p->>'mime', p->>'b64', null);
  if fid is null then raise exception 'evidence file is required' using errcode = 'P0001'; end if;

  for i in 0 .. n - 1 loop
    e := p->'people'->i; sid := (e->>'stay')::uuid; gid := (e->>'guest')::uuid;
    select * into s from private.stay_of(sid, gid);
    hide := others;
    for j in 0 .. n - 1 loop
      if j <> i then own := private.clean_areas(p->'people'->j->'areas'); hide := hide || own; end if;
    end loop;
    update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = 'replaced'
     where coalesce(reservation_id, lease_id) = sid and guest_id = gid and kind = 'tm30' and removed_at is null;
    insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id, mask, shared)
    values (p_property, s.reservation_id, s.lease_id, gid, 'tm30', fid, hide, sh);
    select id into tid from public.tm30_reports where guest_id = gid and coalesce(reservation_id, lease_id) = sid for update;
    if tid is null then
      insert into public.tm30_reports(property_id, reservation_id, lease_id, guest_id, reported_at, reference_no, confirmed_by, confirmed_at, reported_as)
      values (p_property, s.reservation_id, s.lease_id, gid, at, ref, auth.uid(), now(), private.report_facts(gid)) returning id into tid;
    else
      update public.tm30_reports set reported_at = at, reference_no = coalesce(ref, reference_no), confirmed_by = auth.uid(), confirmed_at = now(),
             reported_as = private.report_facts(gid) where id = tid;
    end if;
    perform private.audit(p_property, 'confirm_tm30', 'tm30_reports', tid::text, null,
      jsonb_build_object('reported_at', at, 'reference_no', ref, 'guest_id', gid, 'people_in_file', n));
  end loop;
  return n;
end $$;

-- Owner removes a wrong file. A removed TM.30 result takes the "reported" mark away again.
create or replace function public.guest_doc_remove(p_doc uuid, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare d record;
begin
  select * into d from public.stay_documents where id = p_doc for update;
  if not found or not private.can(d.property_id, 'tm30') then raise exception 'not found' using errcode = 'P0002'; end if;
  if not private.is_owner(d.property_id) then raise exception 'forbidden' using errcode = '42501'; end if;
  if d.removed_at is not null then raise exception 'not found' using errcode = 'P0002'; end if;
  if nullif(btrim(p_reason), '') is null then raise exception 'please give a reason' using errcode = 'P0001'; end if;
  update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = left(btrim(p_reason), 200), file_id = null where id = d.id;
  if d.kind = 'tm30' then
    update public.tm30_reports set confirmed_at = null
     where guest_id = d.guest_id and coalesce(reservation_id, lease_id) = coalesce(d.reservation_id, d.lease_id);
  end if;
  perform private.drop_unused_file(d.file_id);
end $$;

-- The file itself, for people with the TM.30 permission. Every opening is logged with who, whose and why.
create or replace function public.guest_doc_open(p_doc uuid, p_purpose text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d record; f record;
begin
  select * into d from public.stay_documents where id = p_doc;
  if not found or not private.can(d.property_id, 'tm30') then raise exception 'not found' using errcode = 'P0002'; end if;
  if p_purpose is null or p_purpose not in ('view','pdf') then raise exception 'invalid' using errcode = 'P0001'; end if;
  select * into f from public.secure_files where id = d.file_id;
  if not found then raise exception 'the file was already deleted' using errcode = 'P0001'; end if;
  perform private.audit(d.property_id, 'guest_doc_' || p_purpose, 'stay_documents', d.id::text, null,
    jsonb_build_object('kind', d.kind, 'guest_id', d.guest_id, 'stay_id', coalesce(d.reservation_id, d.lease_id)));
  return jsonb_build_object('mime', f.mime, 'data', encode(extensions.pgp_sym_decrypt_bytea(f.data_enc, private.data_key()), 'base64'));
end $$;

-- The combined PDF is made on the user's own device and never stored here; this records that it was saved or printed.
create or replace function public.guest_doc_log(p_stay uuid, p_guest uuid, p_what text)
returns void language plpgsql security definer set search_path = '' as $$
declare s record;
begin
  select * into s from private.stay_of(p_stay, p_guest);
  if not private.can(s.property_id, 'tm30') then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_what is null or p_what not in ('open','download','print') then raise exception 'invalid' using errcode = 'P0001'; end if;
  perform private.audit(s.property_id, 'guest_pdf_' || p_what, 'stay_documents', null, null, jsonb_build_object('guest_id', p_guest, 'stay_id', p_stay));
end $$;

-- ---------------------------------------------------------------------
-- 5. Online check-in: the passport photo goes into the person's file when the owner approves
-- ---------------------------------------------------------------------
create or replace function private.link_checkin_photo()
returns trigger language plpgsql security definer set search_path = '' as $$
declare l record;
begin
  select cl.reservation_id, cl.lease_id into l from public.checkin_submissions cs join public.checkin_links cl on cl.id = cs.link_id where cs.id = new.submission_id;
  update public.stay_documents set removed_at = now(), removed_by = auth.uid(), removed_reason = 'replaced'
   where coalesce(reservation_id, lease_id) = coalesce(l.reservation_id, l.lease_id) and guest_id = new.guest_id and kind = 'passport' and removed_at is null;
  insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id)
  values (new.property_id, l.reservation_id, l.lease_id, new.guest_id, 'passport', new.doc_file_id);
  update public.secure_files set purge_after = null where id = new.doc_file_id;
  return new;
end $$;
drop trigger if exists link_checkin_photo on public.checkin_submission_guests;
create trigger link_checkin_photo after update of guest_id on public.checkin_submission_guests
  for each row when (old.guest_id is null and new.guest_id is not null and new.doc_file_id is not null and new.id_kind = 'passport')
  execute function private.link_checkin_photo();

-- photos approved before this file existed
insert into public.stay_documents(property_id, reservation_id, lease_id, guest_id, kind, file_id, created_by, created_at)
select distinct on (coalesce(cl.reservation_id, cl.lease_id), g.guest_id)
       g.property_id, cl.reservation_id, cl.lease_id, g.guest_id, 'passport', g.doc_file_id, cs.reviewed_by, cs.submitted_at
  from public.checkin_submission_guests g join public.checkin_submissions cs on cs.id = g.submission_id join public.checkin_links cl on cl.id = cs.link_id
 where g.guest_id is not null and g.doc_file_id is not null and g.id_kind = 'passport' and cs.status = 'approved'
 order by coalesce(cl.reservation_id, cl.lease_id), g.guest_id, cs.submitted_at desc;
update public.secure_files set purge_after = null where id in (select file_id from public.stay_documents);

-- ---------------------------------------------------------------------
-- 6. The TM.30 page: "reported, waiting for the file" is not "to report" and not "reported"
-- ---------------------------------------------------------------------
create or replace view public.tm30_status with (security_invoker = true) as
select g.property_id, rg.reservation_id, g.id as guest_id, t.id as report_id,
       r.actual_check_in_at,
       (r.actual_check_in_at + interval '24 hours') as due_at,
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when t.reported_at is not null then 'awaiting_result'
         when r.actual_check_in_at is not null and now() > r.actual_check_in_at + interval '24 hours' then 'overdue'
         when cardinality(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)) > 0 then 'waiting_info'
         else 'ready'
       end as status,
       null::uuid as lease_id,
       private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date) as missing
from public.reservation_guests rg
join public.guests g on g.id = rg.guest_id
join public.reservations r on r.id = rg.reservation_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.reservation_id = rg.reservation_id and t.guest_id = g.id
where r.status not in ('cancelled','no_show')
  and (g.nationality is null or g.nationality <> 'THA')
union all
select g.property_id, null::uuid, g.id, t.id, l.moved_in_at, (l.moved_in_at + interval '24 hours'),
       case
         when t.confirmed_at is not null then 'reported'
         when g.nationality is null then 'need_nationality'
         when t.reported_at is not null then 'awaiting_result'
         when l.moved_in_at is not null and now() > l.moved_in_at + interval '24 hours' then 'overdue'
         when cardinality(private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)) > 0 then 'waiting_info'
         else 'ready'
       end,
       l.id,
       private.tm30_missing(g.first_name, g.last_name, g.no_last_name, g.gender, g.birth_date, g.nationality, d.passport_last4, d.entry_date)
from public.lease_occupants o
join public.guests g on g.id = o.guest_id
join public.leases l on l.id = o.lease_id
left join public.guest_documents d on d.guest_id = g.id and d.doc_type = 'passport'
left join public.tm30_reports t on t.lease_id = l.id and t.guest_id = g.id
where l.status in ('active','notice')
  and (g.nationality is null or g.nationality <> 'THA');

-- guests read how long their photo is kept on the check-in page
create or replace function public.checkin_open(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.checkin_links; v jsonb; ci date; co date; room text;
begin
  select * into l from public.checkin_links
  where token_hash = private.token_hash(p_token) and revoked_at is null and expires_at > now() and submissions < max_submissions;
  if not found then return jsonb_build_object('ok', false); end if;
  update public.checkin_links set opened_at = coalesce(opened_at, now()) where id = l.id;
  if l.reservation_id is not null then
    select r.check_in_date, r.check_out_date, (select string_agg(rm.code, ', ') from public.reservation_rooms rr join public.rooms rm on rm.id = rr.room_id where rr.reservation_id = r.id)
      into ci, co, room from public.reservations r where r.id = l.reservation_id;
  else
    select ls.start_date, coalesce(ls.move_out_date, ls.end_date), rm.code into ci, co, room
      from public.leases ls join public.rooms rm on rm.id = ls.room_id where ls.id = l.lease_id;
  end if;
  select jsonb_build_object('ok', true, 'property', p.name, 'expected_guests', l.expected_guests,
           'kind', case when l.lease_id is null then 'daily' else 'monthly' end,
           'room', room, 'check_in', ci, 'check_out', co,
           'check_in_time', to_char(p.check_in_time, 'HH24:MI'), 'check_out_time', to_char(p.check_out_time, 'HH24:MI'),
           'house_rules_th', p.house_rules_th, 'house_rules_en', p.house_rules_en,
           'guide_th', p.guest_guide_th, 'guide_en', p.guest_guide_en,
           'photo_days', p.passport_photo_days, 'result_days', p.tm30_file_days,
           'already_sent', l.submissions)
    into v from public.properties p where p.id = l.property_id;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- 7. Who may call what
-- ---------------------------------------------------------------------
revoke all on function private.guest_stays(uuid), private.guest_doc_rows(uuid), private.user_label(uuid, uuid), private.file_due(uuid),
  private.purge_id_photos(uuid), private.stay_of(uuid, uuid), private.drop_unused_file(uuid), private.clean_areas(jsonb),
  private.check_reported_at(timestamptz), private.report_facts(uuid), private.link_checkin_photo(),
  private.doc_status(text, date, timestamptz, text, boolean, timestamptz, boolean, boolean, boolean) from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['public.guest_docs_search(uuid, jsonb)','public.guest_doc_detail(uuid, uuid)','public.set_doc_retention(uuid, int, int)',
    'public.guest_doc_add(uuid, uuid, text, text, text, text)','public.tm30_mark_reported(uuid, uuid, timestamptz, text)','public.tm30_attach(uuid, jsonb)',
    'public.guest_doc_remove(uuid, text)','public.guest_doc_open(uuid, text)','public.guest_doc_log(uuid, uuid, text)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- กุญแจเข้ารหัส: Supabase สุ่มให้เองและเก็บใน Vault (สร้างครั้งเดียว ถ้ามีอยู่แล้วจะข้าม)
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'hostflow_data_key') where not exists (select 1 from vault.secrets where name = 'hostflow_data_key');
commit;
select 'HostFlow installed OK' as result;

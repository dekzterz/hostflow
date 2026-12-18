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

-- กุญแจเข้ารหัส: Supabase สุ่มให้เองและเก็บใน Vault (สร้างครั้งเดียว ถ้ามีอยู่แล้วจะข้าม)
select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'hostflow_data_key') where not exists (select 1 from vault.secrets where name = 'hostflow_data_key');
commit;
select 'HostFlow installed OK' as result;

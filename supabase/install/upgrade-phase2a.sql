-- HostFlow Phase 2A: อัปเกรดฐานข้อมูลที่ติดตั้ง Phase 1 แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)
-- สร้างจาก supabase/migrations/*0009* ถึง *0011* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ
begin;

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
commit;
select 'HostFlow Phase 2A upgrade OK' as result;

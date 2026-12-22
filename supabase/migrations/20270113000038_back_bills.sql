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

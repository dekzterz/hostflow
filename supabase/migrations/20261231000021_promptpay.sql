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

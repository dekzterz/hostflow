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

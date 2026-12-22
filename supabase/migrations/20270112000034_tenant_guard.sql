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

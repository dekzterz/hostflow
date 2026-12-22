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

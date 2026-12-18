-- Row counts used to check that a restore brought everything back.
select t || '=' || n from (
  select 'properties' t, count(*) n from public.properties union all
  select 'memberships', count(*) from public.memberships union all
  select 'rooms', count(*) from public.rooms union all
  select 'guests', count(*) from public.guests union all
  select 'guest_documents', count(*) from public.guest_documents union all
  select 'reservations', count(*) from public.reservations union all
  select 'reservation_rooms', count(*) from public.reservation_rooms union all
  select 'payments', count(*) from public.payments union all
  select 'receipts', count(*) from public.receipts union all
  select 'transactions', count(*) from public.transactions union all
  select 'stock_movements', count(*) from public.stock_movements union all
  select 'purchases', count(*) from public.purchases union all
  select 'tm30_reports', count(*) from public.tm30_reports union all
  select 'audit_logs', count(*) from public.audit_logs
) x order by t;

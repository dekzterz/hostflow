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
  select 'audit_logs', count(*) from public.audit_logs union all
  select 'leases', count(*) from public.leases union all
  select 'lease_occupants', count(*) from public.lease_occupants union all
  select 'meter_readings', count(*) from public.meter_readings union all
  select 'invoices', count(*) from public.invoices union all
  select 'invoice_lines', count(*) from public.invoice_lines union all
  select 'payment_allocations', count(*) from public.payment_allocations union all
  select 'deposit_ledger', count(*) from public.deposit_ledger union all
  select 'stay_documents', count(*) from public.stay_documents union all
  select 'secure_files', count(*) from public.secure_files union all
  select 'checkin_submissions', count(*) from public.checkin_submissions union all
  select 'payment_slips', count(*) from public.payment_slips union all
  select 'room_occupancies', count(*) from public.room_occupancies
) x order by t;

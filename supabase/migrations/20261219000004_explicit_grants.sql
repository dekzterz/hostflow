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

-- HostFlow · The owner can edit the text that tells a tenant about a bill (asked by the owner, 2026-12-25).
-- null = use the app's standard text. Words in {braces} are filled in from the bill when the text is shown; nothing is sent by the system.
-- Row access and the audit trail are those of public.properties (members read, "settings" permission writes).
alter table public.properties
  add column if not exists bill_msg_th         text check (bill_msg_th is null or length(bill_msg_th) <= 2000),
  add column if not exists bill_msg_overdue_th text check (bill_msg_overdue_th is null or length(bill_msg_overdue_th) <= 2000),
  add column if not exists bill_msg_en         text check (bill_msg_en is null or length(bill_msg_en) <= 2000),
  add column if not exists bill_msg_overdue_en text check (bill_msg_overdue_en is null or length(bill_msg_overdue_en) <= 2000);

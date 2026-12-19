# Database Schema · Phase 2B

Migration: `supabase/migrations/20261222000012_phase2b.sql`. To upgrade a database that already has Phase 2A, run `supabase/install/upgrade-phase2b.sql`.

Every new table has RLS enabled and forced. Writes go only through security-definer functions that check permissions and record an entry in the audit log.

## Changed tables
| Table | New columns | Purpose |
|---|---|---|
| properties | water_mode_default, water_per_person, prorate_mode, prorate_daily_rate, partial_month_fees, monthly_billing_from, late_fee_mode (off/suggest), late_fee_per_day, late_fee_grace_days, late_fee_max, contract_* (landlord, place, term, notice), utility_notice_day, early_exit_forfeit | Building-level rules |
| rooms | water_mode, water_flat, water_per_person, electric_unit_price, common_fee, due_day, prorate_mode, prorate_daily_rate | Per-room overrides (null means use the building rule) |
| leases | water_mode (nullable), water_per_person, prorate_mode, prorate_daily_rate, occupants, pending_fields text[] | Per-lease overrides, plus fields still waiting for confirmation |
| guests | address_enc bytea | Tenant address, encrypted with pgcrypto |
| secure_files | kind 'contract' (up to 10 MB) | Signed contracts |
| meter_readings | source (hostflow / opening_import) | Marks opening readings carried over from the old system |
| import_jobs | source 'excel_month' | Monthly Excel import |

## New tables
| Table | Purpose | Who can read it |
|---|---|---|
| lease_terms | One row per contract term (the original contract and each renewal). Used to print the contract. | guests or finance_view |
| lease_files | Signed contract files. Removing one hides it and needs a reason; nothing is deleted. | contracts |
| deposit_deduction_presets | Preset list of deposit deductions | finance_view (editing needs settings) |
| legacy_bills | Old-system bill history from Excel. Never counted as income or as money owed. | Owner |
| recon_evidence | What each source says about each room (Excel / contract) | Owner |
| recon_decisions | Owner decisions, field by field | Owner |

## Main functions
- `lease_rules(lease)` returns the rule that applies to a lease and where it comes from (lease / room / building).
- `update_lease_rules`, `correct_lease_facts` (owner only, a reason is required).
- `bill_lines_for` and `generate_bills` now use the new rules. They refuse to bill months before `monthly_billing_from`.
- `renew_lease` also creates a renewal row in lease_terms.
- `attach_lease_file`, `remove_lease_file`, `file_get` (contract files need the contracts permission).
- `set_tenant_address`, `lease_doc(term)` (opening the address is logged), `deposit_doc(lease)`.
- `late_fee_suggestions(property)` is read-only and adds nothing to any bill.
- `legacy_bill_set_status` requires an evidence note when the status is set to confirmed paid or confirmed unpaid.
- `recon_add_evidence`, `reconciliation(property)`, `recon_decide`, `recon_apply`. `recon_apply` changes only rent, start and end dates, number of occupants and deposit amount.
- `import_commit` handles Excel rows. It writes legacy_bills and recon_evidence and adds an opening reading only if that month has none yet. `monthly_billing_from` only ever moves forward.
- `import_forget_names(job)` removes tenant names from import_rows once the import is committed.

## Phase 2B.1 (migration 0013: rules confirmed by the owner)
- Trigger `room_mode_guard` on rooms: a room cannot become storage while it has a tenant or an upcoming stay. Storage rooms are set to inactive automatically.
- `generate_bills` skips leases in storage rooms.
- Trigger `invoice_issue_guard` on invoices: a monthly bill with per-person water cannot be issued until the number of occupants is known.
- `rent_roll(property)` returns rentable, occupied, vacant, current rent per month and the list of storage rooms. Needs finance_view.

## Tests
- `supabase/tests/40_phase2b_tests.sql`: 70 checks run against mock data (rooms 401–404). Run them with `scripts/test-db.sh`.
- `supabase/tests/41_confirmed_rules_tests.sql`: 25 checks for the storage room, due day 5 and water per person.
- `tests/unit/excel.test.ts` and `tests/unit/recon.test.ts` check the Excel reader and the reconciliation logic. Run them with `npm run test:unit`.

#!/usr/bin/env bash
# Runs the database safety tests on a throwaway local PostgreSQL 16 database.
# Usage: PGHOST=/tmp PGPORT=54329 PGUSER=postgres scripts/test-db.sh
# Every test file runs even when an earlier one has a failing check; the exit code is 1 if anything failed.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=hostflow_test_$$
psql -qX -d postgres -c "create database $DB" >/dev/null
trap 'psql -qX -d postgres -c "drop database if exists $DB" >/dev/null' EXIT
P="psql -qX -v ON_ERROR_STOP=1 -d $DB"
# roles are cluster-wide: create them once if missing
psql -qX -d postgres -tc "select 1 from pg_roles where rolname='authenticated'" | grep -q 1 && \
  sed -e '/^create role/d' supabase/tests/00_local_supabase_stub.sql | $P -f - || $P -f supabase/tests/00_local_supabase_stub.sql
for f in supabase/migrations/*.sql; do $P -f "$f"; done
# the fixtures are several owners and properties: open sign-up and turn the one-property mode off in this test database
$P -c "update public.app_settings set single_property = false, allow_public_signup = true"
FAILED=0
# in this order: each file reuses the fixtures of the ones before it
for f in 10_core 30_phase2a 40_phase2b 41_confirmed_rules 42_uat_fixes 43_finance_range 44_meter_round 45_building_electric \
         46_property_images 47_notification_states 48_bill_message 49_tm30_phase1 50_guest_document_files; do
  OUT=$($P -f "supabase/tests/${f}_tests.sql")
  echo "$OUT"
  if echo "$OUT" | grep -q ' FAIL '; then FAILED=1; echo "FAILED CHECKS IN $f"; fi
done
[ "$FAILED" = 0 ] || { echo "SOME TESTS FAILED"; exit 1; }
echo "ALL DATABASE TESTS PASSED"

#!/usr/bin/env bash
# Runs the database safety tests on a throwaway local PostgreSQL 16 database.
# Usage: PGHOST=/tmp PGPORT=54329 PGUSER=postgres scripts/test-db.sh
set -euo pipefail
cd "$(dirname "$0")/.."
DB=hostflow_test_$$
psql -qX -d postgres -c "create database $DB" >/dev/null
trap 'psql -qX -d postgres -c "drop database if exists $DB" >/dev/null' EXIT
for r in anon authenticated service_role; do
  psql -qX -d postgres -tc "select 1 from pg_roles where rolname='$r'" | grep -q 1 || true
done
P="psql -qX -v ON_ERROR_STOP=1 -d $DB"
# roles are cluster-wide: create them once if missing
psql -qX -d postgres -tc "select 1 from pg_roles where rolname='authenticated'" | grep -q 1 && \
  sed -e '/^create role/d' supabase/tests/00_local_supabase_stub.sql | $P -f - || $P -f supabase/tests/00_local_supabase_stub.sql
for f in supabase/migrations/*.sql; do $P -f "$f"; done
OUT=$($P -f supabase/tests/10_core_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Phase 2A tests reuse the fixtures above
OUT=$($P -f supabase/tests/30_phase2a_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Phase 2B tests reuse the fixtures above
OUT=$($P -f supabase/tests/40_phase2b_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Confirmed-rules tests reuse the fixtures above
OUT=$($P -f supabase/tests/41_confirmed_rules_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# UAT round-1 fixes reuse the fixtures above
OUT=$($P -f supabase/tests/42_uat_fixes_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Date-range report tests reuse the fixtures above
OUT=$($P -f supabase/tests/43_finance_range_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Meter walk-round tests reuse the fixtures above
OUT=$($P -f supabase/tests/44_meter_round_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Whole-building electricity tests reuse the fixtures above
OUT=$($P -f supabase/tests/45_building_electric_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Property pictures reuse the fixtures above
OUT=$($P -f supabase/tests/46_property_images_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# Notification centre states reuse the fixtures above
OUT=$($P -f supabase/tests/47_notification_states_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
# The owner's bill message reuses the fixtures above
OUT=$($P -f supabase/tests/48_bill_message_tests.sql)
echo "$OUT"
echo "$OUT" | grep -q ' FAIL ' && { echo "SOME TESTS FAILED"; exit 1; }
echo "ALL DATABASE TESTS PASSED"

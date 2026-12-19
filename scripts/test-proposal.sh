#!/usr/bin/env bash
# Checks that the Phase 2 PROPOSAL compiles on top of the current migrations and
# that its key safety rules hold. Local throwaway PostgreSQL 16 only; never Supabase.
# Usage: PGHOST=/tmp PGPORT=54329 PGUSER=postgres scripts/test-proposal.sh
set -euo pipefail
cd "$(dirname "$0")/.."
DB=hostflow_prop_$$
psql -qX -d postgres -c "create database $DB" >/dev/null
trap 'psql -qX -d postgres -c "drop database if exists $DB" >/dev/null' EXIT
P="psql -qX -v ON_ERROR_STOP=1 -d $DB"
psql -qX -d postgres -tc "select 1 from pg_roles where rolname='authenticated'" | grep -q 1 && \
  sed -e '/^create role/d' supabase/tests/00_local_supabase_stub.sql | $P -f - || $P -f supabase/tests/00_local_supabase_stub.sql
for f in supabase/migrations/*.sql; do $P -f "$f"; done
$P -f supabase/proposals/20261219_phase2_monthly_checkin.sql
$P -f supabase/tests/20_proposal_tests.sql
echo "PROPOSAL COMPILES AND ITS TESTS PASS"

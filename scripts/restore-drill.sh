#!/usr/bin/env bash
# Restore drill: loads an encrypted backup into an EMPTY test database and checks that every
# row count matches the backup. Never point TARGET_URL at the real (Production) database.
# Env: TARGET_URL (superuser connection to an empty database), BACKUP_FILE, BACKUP_PASSPHRASE
set -euo pipefail
cd "$(dirname "$0")/.."
: "${TARGET_URL:?}"; : "${BACKUP_FILE:?}"; : "${BACKUP_PASSPHRASE:?}"
PSQL=${PSQL:-psql}; PG_RESTORE=${PG_RESTORE:-pg_restore}
case "$TARGET_URL" in *supabase.co*|*supabase.com*) echo "Refusing: TARGET_URL points at Supabase. Use an empty test database."; exit 1;; esac
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
gpg --batch --yes --pinentry-mode loopback --passphrase-fd 3 -d "$BACKUP_FILE" 3<<<"$BACKUP_PASSPHRASE" | tar -xz -C "$W"
echo "Backup manifest:"; head -2 "$W/manifest.txt"

P="$PSQL $TARGET_URL -X -q -v ON_ERROR_STOP=1"
if $P -tAc "select 1 from pg_roles where rolname='authenticated'" | grep -q 1; then
  sed -e '/^create role/d' supabase/tests/00_local_supabase_stub.sql | $P -f -
else
  $P -f - < supabase/tests/00_local_supabase_stub.sql
fi
for f in supabase/migrations/*.sql; do $P -f - < "$f" > /dev/null; done
# The migrations put in a few starting rows (for example app_settings). The backup has its own, so empty the new tables first.
# Safe: the migrations above only succeed on an empty database, so nothing but those rows can be here.
$P -c "do \$\$ declare t text; begin for t in select format('%I.%I', schemaname, tablename) from pg_tables where schemaname = 'public' loop execute 'truncate table ' || t || ' cascade'; end loop; end \$\$"
$P -c "set session_replication_role = replica" -c "\copy auth.users(id, email) from stdin with csv header" < "$W/auth-users.csv"
$PG_RESTORE --data-only --disable-triggers --no-owner --exit-on-error -d "$TARGET_URL" < "$W/public-data.dump"
$P -At -f - < scripts/backup-counts.sql > "$W/restored.txt"
if diff -u "$W/counts.txt" "$W/restored.txt"; then
  echo "RESTORE DRILL PASSED: every table has the same number of rows as the backup"; cat "$W/restored.txt"
else
  echo "RESTORE DRILL FAILED: row counts differ (see above)"; exit 1
fi

#!/usr/bin/env bash
# HostFlow backup: all app data (public schema) + user list (id, email), encrypted with a passphrase.
# The database schema itself lives in supabase/migrations (git), so only data is dumped.
# Env: DB_URL (Postgres connection string, Session pooler), BACKUP_PASSPHRASE, OUT_DIR (default ./backup-out)
# Optional: PSQL / PG_DUMP to use other binaries (must be PostgreSQL 17 tools for Supabase PG17).
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DB_URL:?DB_URL is not set (GitHub secret SUPABASE_DB_URL)}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is not set}"
PSQL=${PSQL:-psql}; PG_DUMP=${PG_DUMP:-pg_dump}
OUT_DIR=${OUT_DIR:-backup-out}; mkdir -p "$OUT_DIR"
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
STAMP=$(date -u +%Y%m%dT%H%M%SZ)

$PG_DUMP "$DB_URL" --data-only --schema=public --format=custom --no-owner --no-privileges > "$W/public-data.dump"
$PSQL "$DB_URL" -X -v ON_ERROR_STOP=1 -q -c "\copy (select id, email from auth.users order by id) to stdout with csv header" > "$W/auth-users.csv"
$PSQL "$DB_URL" -X -v ON_ERROR_STOP=1 -qAt -f - < scripts/backup-counts.sql > "$W/counts.txt"
{ echo "created_utc=$STAMP"; echo "app_commit=${GITHUB_SHA:-$(git rev-parse HEAD 2>/dev/null || echo unknown)}"; echo "migrations:"; ls supabase/migrations; } > "$W/manifest.txt"

tar -C "$W" -czf "$W.tgz" .
gpg --batch --yes --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 \
  -o "$OUT_DIR/hostflow-backup-$STAMP.tgz.gpg" "$W.tgz" 3<<<"$BACKUP_PASSPHRASE"
rm -f "$W.tgz"
echo "Backup written: $OUT_DIR/hostflow-backup-$STAMP.tgz.gpg"
cat "$W/counts.txt"

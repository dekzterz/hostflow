#!/usr/bin/env bash
# Rebuilds supabase/install/install-all.sql from supabase/migrations (run after adding a migration).
set -euo pipefail
cd "$(dirname "$0")/.."
{
  echo "-- HostFlow: ติดตั้งฐานข้อมูลทั้งหมดในครั้งเดียว (วางใน Supabase SQL Editor แล้วกด Run)"
  echo "-- สร้างจากไฟล์ใน supabase/migrations ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo
  echo "-- กุญแจเข้ารหัส: Supabase สุ่มให้เองและเก็บใน Vault (สร้างครั้งเดียว ถ้ามีอยู่แล้วจะข้าม)"
  echo "select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'hostflow_data_key') where not exists (select 1 from vault.secrets where name = 'hostflow_data_key');"
  echo "commit;"
  echo "select 'HostFlow installed OK' as result;"
} > supabase/install/install-all.sql

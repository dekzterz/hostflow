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

# Upgrade for a database that already has Phase 1 (migrations 0001-0008): Phase 2A only.
{
  echo "-- HostFlow Phase 2A: อัปเกรดฐานข้อมูลที่ติดตั้ง Phase 1 แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0009* ถึง *0011* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261221000009_*.sql supabase/migrations/20261221000010_*.sql supabase/migrations/20261221000011_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow Phase 2A upgrade OK' as result;"
} > supabase/install/upgrade-phase2a.sql

# Upgrade for a database that already has Phase 2A (migrations up to 0011): Phase 2B only.
{
  echo "-- HostFlow Phase 2B: อัปเกรดฐานข้อมูลที่ติดตั้ง Phase 2A แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0012* และ *0013* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261222000012_*.sql supabase/migrations/20261223000013_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow Phase 2B upgrade OK' as result;"
} > supabase/install/upgrade-phase2b.sql

# Upgrade for a database that already has Phase 2B (migrations up to 0013): UAT round-1 fixes.
{
  echo "-- HostFlow UAT fixes: อัปเกรดฐานข้อมูลที่ติดตั้ง Phase 2B แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0014* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261224000014_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow UAT fixes upgrade OK' as result;"
} > supabase/install/upgrade-uat-fixes.sql

# Upgrade for a database that already has the UAT fixes (migrations up to 0014): date-range report.
{
  echo "-- HostFlow รายงานตามช่วงวันที่: อัปเกรดฐานข้อมูลที่ติดตั้ง UAT fixes แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0015* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261225000015_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow date-range report upgrade OK' as result;"
} > supabase/install/upgrade-finance-range.sql

# Upgrade for a database that already has the date-range report (migrations up to 0015): meter walk-round.
{
  echo "-- HostFlow จดมิเตอร์ผ่านมือถือ: อัปเกรดฐานข้อมูลที่ติดตั้งรายงานตามช่วงวันที่แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0016* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261226000016_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow meter round upgrade OK' as result;"
} > supabase/install/upgrade-meter-round.sql

# Upgrade for a database that already has the meter walk-round (migrations up to 0016): whole-building electricity.
{
  echo "-- HostFlow จดมิเตอร์ทั้งอาคารและต้นทุนค่าไฟ: อัปเกรดฐานข้อมูลที่ติดตั้งจดมิเตอร์ผ่านมือถือแล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0017* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261227000017_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow building electric upgrade OK' as result;"
} > supabase/install/upgrade-building-electric.sql

# Upgrade for a database that already has whole-building electricity (migrations up to 0017): property pictures.
{
  echo "-- HostFlow รูปและโลโก้ของที่พัก: อัปเกรดฐานข้อมูลที่ติดตั้งค่าไฟทั้งอาคารแล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0018* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261228000018_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow property pictures upgrade OK' as result;"
} > supabase/install/upgrade-property-images.sql

# Upgrade for a database that already has property pictures (migrations up to 0018): Thai / English logo.
{
  echo "-- HostFlow โลโก้ภาษาไทย/อังกฤษ: อัปเกรดฐานข้อมูลที่ติดตั้งรูปและโลโก้แล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0019* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261229000019_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow logo languages upgrade OK' as result;"
} > supabase/install/upgrade-logo-languages.sql

# Upgrade for a database that already has the Thai/English logos (migrations up to 0019): notification centre states.
{
  echo "-- HostFlow ศูนย์การแจ้งเตือน: อัปเกรดฐานข้อมูลที่ติดตั้งโลโก้ไทย/อังกฤษแล้ว (วางใน Supabase SQL Editor แล้วกด Run ครั้งเดียว)"
  echo "-- สร้างจาก supabase/migrations/*0020* ด้วย scripts/build-install-sql.sh ห้ามแก้ไฟล์นี้ด้วยมือ"
  echo "begin;"
  for f in supabase/migrations/20261230000020_*.sql; do echo; echo "-- ===== $(basename "$f") ====="; cat "$f"; done
  echo "commit;"
  echo "select 'HostFlow notifications upgrade OK' as result;"
} > supabase/install/upgrade-notifications.sql

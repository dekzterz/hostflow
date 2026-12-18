# HostFlow (Phase 1)

ระบบบริหารที่พักขนาดเล็ก เริ่มใช้จริงที่ Ban Rim Nam Apartment

- **Development / Demo**: โปรเจกต์ Supabase `hostflow-dev` ข้อมูลทดลองเท่านั้น มีแถบสีส้ม "โหมดทดลอง" ทุกหน้า
- **Production**: โปรเจกต์ Supabase `hostflow-prod` ข้อมูลจริงเท่านั้น เริ่มต้นว่างเปล่าผ่าน Setup Wizard

| เอกสาร | เนื้อหา |
|---|---|
| [docs/INSTALL.md](docs/INSTALL.md) | ติดตั้งและตั้งค่า (สำหรับผู้ที่ไม่ได้เป็นโปรแกรมเมอร์) |
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | วิธีใช้งาน |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | แก้ปัญหาที่พบบ่อย |

## โครงสร้าง

```
supabase/migrations/   โครงสร้างฐานข้อมูล + สิทธิ์ (RLS) – รันตามลำดับชื่อไฟล์
supabase/tests/        ชุดทดสอบฐานข้อมูล 57 ข้อ (ข้อมูลทดสอบจำลองทั้งหมด)
src/app/               หน้าจอ (Next.js App Router)
src/lib/               การเชื่อมฐานข้อมูล ภาษา และเครื่องมือช่วย
tests/e2e/             ทดสอบหน้าจอขนาด iPhone อัตโนมัติ
```

## สำหรับนักพัฒนา

```bash
npm install
npx supabase start          # Supabase จำลองในเครื่อง (ต้องมี Docker)
cp .env.example .env.local  # ใส่ URL และ publishable key ที่ `supabase start` แสดง
npm run dev
npm run test:db             # ทดสอบฐานข้อมูล (PostgreSQL 16 ในเครื่อง)
npm run test:e2e            # ทดสอบหน้าจอ (ต้องเปิดแอปไว้ที่ localhost:3000)
```

กฎ: ห้ามใส่รหัสผ่าน คีย์ลับ หรือข้อมูลแขกจริงในโค้ดหรือไฟล์ที่ commit ห้ามใช้ service_role key ในแอป

# ติดตั้ง HostFlow (ทีละขั้น)

ทุกขั้นใช้แพ็กเกจฟรี ไม่ต้องใส่บัตรเครดิต และไม่ต้องซื้อ Domain

## 1. GitHub (ที่เก็บโค้ด)
1. สมัครที่ github.com (แพ็กเกจ Free)
2. เปิด https://claude.ai/connect-github แล้วกดอนุญาต
3. บอก Claude ว่า "เชื่อมแล้ว" เพื่อสร้างที่เก็บโค้ดแบบส่วนตัวชื่อ hostflow

## 2. Supabase (ฐานข้อมูลและระบบเข้าสู่ระบบ)
1. supabase.com → Start your project → เข้าสู่ระบบด้วย GitHub
2. New project ชื่อ `hostflow-dev` Region: Southeast Asia (Singapore)
3. Database Password: กด Generate แล้วเก็บในที่จดรหัสผ่าน (เช่น iCloud Keychain) **ห้ามส่งให้ใครในแชท**
4. ทำซ้ำอีกโปรเจกต์ชื่อ `hostflow-prod`
5. ในแต่ละโปรเจกต์: เมนูซ้าย SQL Editor → New query → เปิดไฟล์ `supabase/install/install-all.sql` คัดลอกทั้งหมดมาวาง → กด Run
   - ถ้าสำเร็จจะเห็นข้อความ `HostFlow installed OK`
   - ไฟล์นี้สร้างกุญแจเข้ารหัส (สำหรับรหัส Locker และพาสปอร์ต) ให้อัตโนมัติใน Vault ไม่มีใครเห็นค่า **ห้ามลบกุญแจ `hostflow_data_key` หลังมีข้อมูลแล้ว** เพราะข้อมูลที่เข้ารหัสไว้จะอ่านไม่ได้
6. (ไม่ต้องทำแยก กุญแจสร้างในข้อ 5 แล้ว)
   - **อัปเกรดเป็น Phase 2A (ฐานข้อมูลที่ติดตั้ง Phase 1 ไว้แล้ว เช่น hostflow-dev):** SQL Editor → New query → วางไฟล์ `supabase/install/upgrade-phase2a.sql` ทั้งไฟล์ → Run ถ้าสำเร็จจะเห็น `HostFlow Phase 2A upgrade OK` ข้อมูลเดิมไม่หาย (เพิ่มตารางและฟังก์ชันใหม่เท่านั้น) **ห้ามรันกับ Production จนกว่าจะผ่านการทดสอบและเจ้าของอนุมัติ**
7. Authentication → Sign In / Providers → Email: เปิด Confirm email
8. หลังสร้างบัญชีเจ้าของที่พักใน Production แล้ว ให้ปิด "Allow new users to sign up" เพื่อไม่ให้คนอื่นสมัครเองได้
9. Project Settings → API: คัดลอก Project URL และ Publishable key (ส่งให้ Claude ได้ เพราะเป็นค่าที่เปิดเผยได้) **ห้ามส่ง secret / service_role key**

## 3. Vercel (เปิดแอปบน iPhone)
1. vercel.com → Sign up แพ็กเกจ Hobby ด้วย GitHub
2. Add New → Project → เลือก hostflow
3. Environment Variables:
   - `NEXT_PUBLIC_SUPABASE_URL` = Project URL ของ hostflow-dev
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = Publishable key ของ hostflow-dev
   - `NEXT_PUBLIC_APP_ENV` = `demo`
4. กด Create Project ก่อน แล้วจึงกด Deploy (ห้ามกด Add ของ Supabase ในหน้านี้ เพราะจะสร้างฐานข้อมูลใหม่ซ้ำ) → ได้ลิงก์ `….vercel.app`
   - ถ้าขึ้น "repository couldn't be found" ให้อนุญาต Vercel GitHub App เข้าถึง hostflow ที่ https://github.com/settings/installations
5. บน iPhone เปิดลิงก์ใน Safari → ปุ่มแชร์ → "Add to Home Screen" จะได้ไอคอน HostFlow เหมือนแอป

หมายเหตุ: Vercel Hobby ใช้ได้เฉพาะงานไม่เชิงพาณิชย์ ก่อนเปิดใช้จริงจะเลือกระหว่าง Cloudflare (ฟรี) หรือ Vercel Pro ร่วมกับคุณก่อน

## 4. ใช้งานครั้งแรก
เปิดแอป → "สร้างบัญชีเจ้าของที่พัก" → Setup Wizard 5 ขั้น (ดู USER-GUIDE.md)

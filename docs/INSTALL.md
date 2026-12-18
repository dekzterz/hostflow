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
5. ในแต่ละโปรเจกต์: SQL Editor → New query → วางไฟล์ `supabase/migrations/20261218000001_init.sql` → Run แล้วทำต่อทีละไฟล์ตามลำดับชื่อ (`…000002_setup.sql`, `…000003_members.sql`)
6. สร้างกุญแจเข้ารหัส (รหัส Locker และพาสปอร์ต) โดยรันคำสั่งนี้ 1 ครั้งต่อโปรเจกต์ใน SQL Editor:
   ```sql
   select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'hostflow_data_key');
   ```
   Supabase สุ่มกุญแจขึ้นมาเองและเก็บใน Vault ไม่มีใครต้องเห็นค่า **ห้ามลบหรือสร้างใหม่หลังมีข้อมูลแล้ว** เพราะข้อมูลที่เข้ารหัสไว้จะอ่านไม่ได้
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
4. Deploy → ได้ลิงก์ `….vercel.app`
5. บน iPhone เปิดลิงก์ใน Safari → ปุ่มแชร์ → "Add to Home Screen" จะได้ไอคอน HostFlow เหมือนแอป

หมายเหตุ: Vercel Hobby ใช้ได้เฉพาะงานไม่เชิงพาณิชย์ ก่อนเปิดใช้จริงจะเลือกระหว่าง Cloudflare (ฟรี) หรือ Vercel Pro ร่วมกับคุณก่อน

## 4. ใช้งานครั้งแรก
เปิดแอป → "สร้างบัญชีเจ้าของที่พัก" → Setup Wizard 5 ขั้น (ดู USER-GUIDE.md)

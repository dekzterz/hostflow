# เข้าสู่ระบบ / สมัครด้วย LINE

ปุ่ม "เข้าสู่ระบบ / สมัครด้วย LINE" ใช้ระบบ LINE Login ผ่าน Supabase Auth (ผู้ให้บริการแบบกำหนดเอง `custom:line`)
ไม่มีค่าใช้จ่าย: LINE Login ฟรี และ Supabase แผนฟรีเพิ่มผู้ให้บริการแบบกำหนดเองได้ 3 ราย

ปุ่มจะยังไม่แสดงจนกว่าจะตั้งค่าครบทุกข้อด้านล่าง แล้วเปิด `NEXT_PUBLIC_LINE_LOGIN=on` (ไม่มีปุ่มที่กดแล้วใช้ไม่ได้)

## การทำงาน

- เจ้าของ/แอดมินที่มีบัญชีอีเมลอยู่แล้ว: เข้าสู่ระบบด้วยอีเมลครั้งแรก แล้วไปที่ ตั้งค่า → ผูกบัญชี LINE ครั้งต่อไปกดปุ่ม LINE ได้เลย
- คนที่ยังไม่มีบัญชี: กดปุ่ม LINE จะได้บัญชีใหม่ แล้วเข้าหน้า "ตั้งค่าที่พักครั้งแรก" เพื่อสร้างที่พักของตัวเอง (เหมือนสมัครด้วยอีเมล) และมองไม่เห็นข้อมูลที่พักอื่น
- ข้อมูลที่ได้จาก LINE: รหัสผู้ใช้ LINE, ชื่อ และรูปโปรไฟล์ ไม่ขออีเมลหรือเบอร์โทร (เก็บเท่าที่จำเป็นตาม PDPA)
- รหัสลับของช่อง LINE ใส่ใน Supabase เท่านั้น ไม่อยู่ในโค้ด และไม่ต้องส่งในแชท

## ขั้นที่ 1: สร้างช่อง LINE Login (LINE Developers)

1. เข้า https://developers.line.biz/console/ แล้วเลือก Provider เดิมที่ใช้กับ LINE OA
2. กด Create a new channel → เลือก **LINE Login**
3. Region: Thailand · App types: เลือก **Web app** · ใส่ชื่อช่อง (เช่น HostFlow Login) และอีเมล แล้วกด Create
4. แท็บ **Basic settings**: จด **Channel ID** และ **Channel secret** ไว้ (ห้ามส่งในแชท)
5. แท็บ **LINE Login** → Callback URL ใส่ค่าที่ Supabase แสดงในขั้นที่ 2 (รูปแบบ `https://<โปรเจกต์>.supabase.co/auth/v1/callback`)
6. ช่วงทดสอบ ช่องจะอยู่สถานะ Developing ใช้ได้เฉพาะบัญชีแอดมินของช่อง เมื่อพร้อมให้คนอื่นใช้ ให้กด **Publish**

## ขั้นที่ 2: เพิ่ม LINE ใน Supabase

1. Supabase Dashboard → โปรเจกต์ HostFlow → **Authentication → Sign In / Providers**
2. ส่วน Custom providers กด **New Provider** → เลือก **Manual configuration**
3. กรอก
   - Identifier: `custom:line`
   - Name: `LINE`
   - Client ID: Channel ID จากขั้นที่ 1
   - Client Secret: Channel secret จากขั้นที่ 1
   - Authorization URL: `https://access.line.me/oauth2/v2.1/authorize`
   - Token URL: `https://api.line.me/oauth2/v2.1/token`
   - Userinfo URL: `https://api.line.me/oauth2/v2.1/userinfo`
   - Scopes: `profile openid`
   - Email optional: **เปิด** (LINE ไม่ส่งอีเมลให้)
   - PKCE: เปิดไว้ (ค่าเริ่มต้น)
4. คัดลอก **Callback URL** ที่หน้าฟอร์มแสดง ไปใส่ในขั้นที่ 1 ข้อ 5 แล้วกด **Create and enable provider**
5. ในหน้าเดียวกัน (การตั้งค่าผู้ใช้) เปิด **Allow manual linking** เพื่อให้ผูก LINE กับบัญชีเดิมได้
6. **Authentication → URL Configuration → Redirect URLs** ตรวจว่ามี `https://hostflow-4mdq.vercel.app/**` ถ้าไม่มีให้เพิ่ม

## ขั้นที่ 3: เปิดปุ่มบนเว็บ (Vercel)

1. Vercel → โปรเจกต์ **hostflow-4mdq** → Settings → Environment Variables
2. เพิ่ม `NEXT_PUBLIC_LINE_LOGIN` = `on` (Production)
3. Deployments → กด ⋯ ที่รายการบนสุด → **Redeploy**

## ขั้นที่ 4: ทดสอบ

1. เข้าสู่ระบบด้วยอีเมลตามปกติ → ตั้งค่า → กด **ผูกบัญชี LINE** → ยืนยันใน LINE → กลับมาเห็น "ผูกแล้ว"
2. ออกจากระบบ → หน้าเข้าสู่ระบบกด **เข้าสู่ระบบ / สมัครด้วย LINE** → ต้องเข้าบัญชีเดิมและเห็นที่พักเดิม

## แก้ปัญหา

| อาการ | สาเหตุที่พบบ่อย | วิธีแก้ |
| --- | --- | --- |
| กดปุ่มแล้วกลับมาพร้อมข้อความ "ไม่สำเร็จ" | ยังไม่เปิด provider หรือ Callback URL ใน LINE ไม่ตรง | ตรวจขั้นที่ 1 ข้อ 5 และขั้นที่ 2 |
| ผูก LINE ไม่ได้ | ยังไม่เปิด Allow manual linking หรือ LINE นี้ผูกกับบัญชีอื่นแล้ว | เปิดในขั้นที่ 2 ข้อ 5 / ยกเลิกการผูกจากบัญชีเดิมก่อน |
| กด LINE แล้วได้บัญชีใหม่ว่างเปล่า | ยังไม่ได้ผูก LINE กับบัญชีเดิม | ออกจากระบบ เข้าด้วยอีเมล แล้วผูกตามขั้นที่ 4 ข้อ 1 |
| คนอื่นเข้าด้วย LINE ไม่ได้ | ช่องยังเป็น Developing | กด Publish ในขั้นที่ 1 ข้อ 6 |
| ไม่เห็นปุ่ม LINE | ยังไม่ได้ตั้ง `NEXT_PUBLIC_LINE_LOGIN=on` หรือยังไม่ Redeploy | ทำขั้นที่ 3 |

// End-to-end check of Phase 1F (payments, receipts, expenses, monthly report, CSV) on a LOCAL Supabase stack.
// All values are test data. Usage: same env as setup-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const run = Date.now();
const owner = { email: `mo-owner-${run}@example.com`, password: "test-password-123" };
const helper = { email: `mo-helper-${run}@example.com`, password: "test-password-789" };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
const plus = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const month = today.slice(0, 7);

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const ctx = await browser.newContext(mobile);
const page = settle(await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/404/.test(m.text())) errors.push(m.text()); });
const shot = (n, p = page) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });
const moneyBox = async () => (await page.locator("#pay").innerText()).replace(/\s+/g, " ");

// owner + wizard
await page.goto(BASE + "/login");
await page.click('[data-mode="up"]');
await page.fill("#email", owner.email); await page.fill("#password", owner.password);
await page.click("button.btn-primary");
await page.waitForURL("**/setup", { timeout: 15000 });
for (const next of ["2. ห้องพัก", "3. Locker และจักรยาน", "4. ของ Welcome Set", "5. ตรวจสอบและเปิดใช้งาน"]) {
  await page.click("button.btn-primary"); await page.getByText(next).waitFor({ timeout: 15000 });
}
await page.click("button.btn-primary");
await page.waitForURL(BASE + "/", { timeout: 15000 });
const sb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await sb.auth.signInWithPassword(owner);
const propId = (await sb.rpc("my_properties")).data[0].property_id;
await page.goto(BASE + "/more");
ok(await page.locator("main").getByRole("link", { name: /^รายรับรายจ่าย/ }).isVisible(), "owner sees the Money menu");

// 1. Direct booking, 1 night, 2,400.50
const room101 = (await sb.from("rooms").select("id").eq("property_id", propId).eq("code", "101").single()).data.id;
const { data: rid, error: be } = await sb.rpc("save_reservation", { p_property: propId, p: {
  channel: "direct", room_id: room101, check_in_date: today, check_out_date: plus(1), adults: 1, gross_amount: "2400.50",
  primary_guest: { full_name: "Mock Guest (ทดสอบ)", nationality: "THA" } } });
ok(!be, "test booking created", be?.message);
await page.goto(BASE + `/bookings/${rid}`);
let box = await moneyBox();
ok(box.includes("ควรได้รับ ฿2,400.50") && box.includes("ค้างรับ ฿2,400.50"), "booking shows expected and outstanding", box.slice(0, 160));

// 2. Deposit 1,000 with reference
await page.selectOption("#kind", "deposit");
await page.fill("#amount", "1,000"); await page.fill("#reference", "TEST-REF-1");
await page.getByRole("button", { name: "บันทึก", exact: true }).click();
await page.waitForURL(/ok=1/);
box = await moneyBox();
ok(box.includes("ได้รับแล้ว ฿1,000.00") && box.includes("ค้างรับ ฿1,400.50"), "deposit recorded, outstanding 1,400.50", box.slice(0, 160));

// 3. Same amount same day → flagged as a possible duplicate
await page.getByText("+ บันทึกรับเงิน / คืนเงิน").click();
await page.selectOption("#kind", "deposit"); await page.fill("#amount", "1000");
await page.getByRole("button", { name: "บันทึก", exact: true }).click();
await page.getByText("อาจบันทึกซ้ำ").waitFor();
ok(await page.getByText("ยืนยันว่าเป็นเงินอีกก้อนจริง").isVisible(), "possible duplicate is stopped and asks for confirmation");

// 4. Double tap on Save records once
await page.selectOption("#kind", "payment"); await page.fill("#amount", "1400.50");
await page.getByRole("button", { name: "บันทึก", exact: true }).dblclick();
await page.waitForURL(/ok=1/);
const { data: pays } = await sb.from("payments").select("id,amount,kind").eq("reservation_id", rid);
ok(pays?.length === 2, "double tap on Save still records one payment", JSON.stringify(pays));
box = await moneyBox();
ok(box.includes("ค้างรับ ฿0.00"), "fully paid → outstanding 0.00", box.slice(0, 160));

// 5. Receipt TH / EN
await page.locator("#pay li", { hasText: "มัดจำ" }).getByRole("button", { name: "ออกใบเสร็จ" }).click();
await page.waitForURL(/\/receipt\/[0-9a-f-]{36}\?lang=th/);
const th = await page.locator("article").innerText();
const num = th.match(/เลขที่\s*([A-Z0-9-]+\d{4}-\d{4})/)?.[1];
ok(th.includes("ใบเสร็จรับเงิน") && num, "Thai receipt with a running number", num);
ok(th.includes("หนึ่งพันบาทถ้วน") && th.includes("Mock Guest (ทดสอบ)") && th.includes("TEST-REF-1") && th.includes("มัดจำค่าที่พัก ห้อง 101"), "receipt shows amount in Thai words, guest, reference and stay");
ok(th.includes("ตัวอย่าง (ทดลอง)"), "receipts printed from the demo system are marked SAMPLE");
await shot("f2-receipt-th");
await page.getByRole("link", { name: "English" }).click();
await page.waitForURL(/lang=en/);
const en = await page.locator("article").innerText();
ok(en.includes("RECEIPT") && en.includes(num), "English copy keeps the same receipt number");
await page.getByText("← Back to booking").click();
await page.waitForURL(`**/bookings/${rid}`);
ok(await page.getByRole("link", { name: `ใบเสร็จ ${num} (TH)` }).isVisible(), "booking links to the issued receipt");
const receiptUrl = await page.getByRole("link", { name: `ใบเสร็จ ${num} (TH)` }).getAttribute("href");

// 6. Void the 1,400.50 payment
const li = page.locator("#pay li", { hasText: "1,400.50" });
await li.getByText("ยกเลิกรายการนี้ / ใบเสร็จ").click();
await li.getByLabel("เหตุผลยกเลิกรายการเงิน").fill("ทดสอบ: บันทึกผิด");
await li.getByRole("button", { name: "ยกเลิกรายการ" }).click();
await page.waitForURL(/ok=1/);
box = await moneyBox();
ok(box.includes("ค้างรับ ฿1,400.50") && box.includes("ยกเลิกแล้ว: ทดสอบ: บันทึกผิด"), "voided payment stays in history and no longer counts");
await shot("f1-booking-money");

// 7. Expense + monthly report
await page.goto(BASE + "/money");
await page.getByRole("link", { name: "+ ค่าใช้จ่าย" }).click();
await page.selectOption("#category", "utilities"); await page.fill("#amount", "850.25"); await page.fill("#note", "ค่าไฟ (ทดสอบ)");
await page.getByRole("button", { name: "บันทึก", exact: true }).dblclick();
await page.waitForURL(/\/money\?month=.*ok=1/);
const { data: ex } = await sb.from("transactions").select("id").eq("property_id", propId).eq("category", "utilities");
ok(ex?.length === 1, "expense saved once even with a double tap");
const rep = (await page.locator("main").innerText()).replace(/\s+/g, " ");
ok(rep.includes("รับเงิน (ค่าเช่า/บิล/การจอง) ฿1,000.00") && rep.includes("ค่าใช้จ่าย −฿850.25") && rep.includes("เงินสดสุทธิ ฿149.75"), "monthly cash: 1,000 − 850.25 = 149.75", rep.slice(0, 300));
ok(rep.includes("รายได้ที่ควรได้รับ ฿2,400.50") && rep.includes("ห้อง-คืนที่ขายได้ 1 /"), "monthly stays: expected income and room-nights");
ok(rep.includes("ยอดค้างรับ (1)") && rep.includes("฿1,400.50"), "outstanding list shows the booking still to collect");
await shot("f3-money");

// 8. CSV
const csvP = await page.request.get(`${BASE}/money/export?month=${month}&kind=payments`);
const csvPay = await csvP.text();
ok(csvP.ok() && csvPay.startsWith("\uFEFF") && csvPay.includes("deposit") && csvPay.includes(num) && !csvPay.includes("Mock Guest"), "payments CSV for Excel, no guest names");
const csvB = await (await page.request.get(`${BASE}/money/export?month=${month}&kind=bookings`)).text();
ok(csvB.includes("2400.50") && csvB.includes("1400.50") && !csvB.includes("Mock Guest"), "bookings CSV has price and outstanding, no names");
const csvE = await (await page.request.get(`${BASE}/money/export?month=${month}&kind=expenses`)).text();
ok(csvE.includes("utilities,850.25"), "expenses CSV");

// 9. Housekeeping and other accounts see no money
const h = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await h.auth.signUp(helper);
await sb.rpc("add_member", { p_property: propId, p_email: helper.email, p_role: "housekeeping", p_permissions: {} });
const hctx = await browser.newContext(mobile);
const hp = settle(await hctx.newPage());
await hp.goto(BASE + "/login");
await hp.fill("#email", helper.email); await hp.fill("#password", helper.password);
await hp.click("button.btn-primary");
await hp.waitForURL(BASE + "/", { timeout: 15000 });
await hp.goto(BASE + "/more");
ok(await hp.locator("main").getByRole("link", { name: /^การเงิน/ }).count() === 0, "housekeeping has no Money menu");
await hp.goto(BASE + "/money");
ok(await hp.getByText("คุณไม่มีสิทธิ์ดูข้อมูลการเงิน").isVisible(), "housekeeping cannot open the money page");
ok((await hp.request.get(`${BASE}/money/export?month=${month}&kind=payments`)).status() === 403, "housekeeping cannot download CSV");
const rr = await hp.goto(BASE + receiptUrl);
ok(rr.status() === 404, "housekeeping cannot open a receipt");
const other = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await other.auth.signUp({ email: `mo-other-${run}@example.com`, password: "test-password-456" });
const { error: oe } = await other.rpc("record_payment", { p_reservation: rid, p: { kind: "payment", method: "cash", amount: 1, received_on: today, idempotency_key: crypto.randomUUID() } });
const { data: orc } = await other.from("receipts").select("id").eq("property_id", propId);
ok(oe && !orc?.length, "another account cannot add payments or read receipts", oe?.message);

ok(errors.length === 0, "no errors in the browser console", errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

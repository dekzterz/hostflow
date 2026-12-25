// End-to-end check of Phase 1E (stock, purchases, Welcome Set, cleaning, lockers, bikes) on a LOCAL Supabase stack.
// All values are test data. Usage: same env as setup-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const run = Date.now();
const owner = { email: `op-owner-${run}@example.com`, password: "test-password-123" };
const helper = { email: `op-helper-${run}@example.com`, password: "test-password-789" };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
const plus = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const ctx = await browser.newContext(mobile);
const page = settle(await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/404/.test(m.text())) errors.push(m.text()); });
const shot = (n, p = page) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });
const stockOf = async (name) => {
  await page.goto(BASE + "/stock");
  const li = page.locator("section li", { hasText: name });
  const txt = await li.innerText();
  return Number(txt.match(/ของจริง\s*([\d.]+)/)?.[1]);
};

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
ok(await page.getByRole("link", { name: /^งาน/ }).isVisible() && await page.getByRole("link", { name: /^สต๊อก/ }).isVisible(), "menu shows Work and Stock");
await page.goto(BASE + "/");

// 1. Opening stock
await page.getByText("ยังไม่ได้ยืนยันยอดสต๊อกตั้งต้น").first().click();
await page.waitForURL("**/stock/count");
ok(await page.getByRole("heading", { name: "นับสต๊อกตั้งต้น" }).isVisible(), "home warning leads to the opening count");
const qtyInputs = page.locator('input[name="qty"]');
const n = await qtyInputs.count();
for (let i = 0; i < n; i++) await qtyInputs.nth(i).fill("20");
await shot("e1-opening-count");
await page.getByRole("button", { name: "ยืนยันสต๊อกตั้งต้น" }).click();
await page.waitForURL("**/stock?ok=1");
ok((await stockOf("น้ำดื่ม")) === 20, "opening stock 20 recorded for every item");
await page.goto(BASE + "/stock/count");
ok(await page.getByRole("heading", { name: "นับสต๊อก", exact: true }).isVisible(), "second count is a regular count, not a second opening");

// 2. Purchase with two lines and a photo
await page.goto(BASE + "/stock/purchase");
await page.fill("#vendor", "Makro (ทดสอบ)"); await page.fill("#receipt_no", "T-001"); await page.fill("#total", "100.50");
await page.getByLabel("ของรายการ 1").selectOption({ label: "น้ำดื่ม 600 ml" });
await page.getByLabel("จำนวนรายการ 1").fill("24"); await page.getByLabel("ราคารวมรายการ 1").fill("60.50");
await page.getByRole("button", { name: "+ เพิ่มรายการ" }).click();
await page.getByLabel("ของรายการ 2").selectOption({ index: 2 });
await page.getByLabel("จำนวนรายการ 2").fill("10"); await page.getByLabel("ราคารวมรายการ 2").fill("30");
ok(await page.getByText("ต่างจากยอดใบเสร็จ ฿10.00").isVisible(), "form shows the line sum differs from the receipt total");
await page.getByRole("button", { name: "บันทึกการรับของ" }).click();
await page.getByText("ยอดรวมของแต่ละบรรทัดไม่เท่ากับยอดรวมใบเสร็จ").waitFor();
ok(await page.inputValue("#vendor") === "Makro (ทดสอบ)", "mismatched totals are refused and the form keeps its values");
await page.getByLabel("ราคารวมรายการ 2").fill("40");
await page.setInputFiles("#photo", { name: "receipt.png", mimeType: "image/png", buffer: PNG });
await shot("e2-purchase");
await page.getByRole("button", { name: "บันทึกการรับของ" }).click();
await page.waitForURL("**/stock?ok=1", { timeout: 20000 });
ok((await stockOf("น้ำดื่ม")) === 44, "receiving 24 bottles raises on-hand stock to 44");
ok(await page.getByText("ต้นทุนเฉลี่ย ฿2.52").first().isVisible(), "average unit cost is calculated (60.50 / 24)");
ok(await page.locator("a", { hasText: "รูป" }).count() === 1, "receipt photo stored privately and viewable via a short-lived link");
const { data: exp } = await sb.from("transactions").select("amount,type").eq("property_id", propId);
ok(exp?.length === 1 && Number(exp[0].amount) === 100.5, "one purchase creates exactly one expense of 100.50", JSON.stringify(exp));
await shot("e3-stock");

// 3. Booking today, Welcome Set on the work board
const room101 = (await sb.from("rooms").select("id").eq("property_id", propId).eq("code", "101").single()).data.id;
const { data: rid } = await sb.rpc("save_reservation", { p_property: propId, p: { channel: "direct", room_id: room101, check_in_date: today, check_out_date: plus(2), adults: 2, primary_guest: { full_name: "Mock Guest (ทดสอบ)", nationality: "FRA" } } });
await page.goto(BASE + "/stock");
ok((await page.locator("section li", { hasText: "น้ำดื่ม" }).innerText()).includes("กันไว้ให้การจอง 8"), "a booking holds 8 bottles (2 guests × 2 nights × 2) without touching on-hand");
await page.goto(BASE + "/work");
const card = page.locator(".card", { hasText: "ห้อง 101 · วันนี้" });
ok((await card.innerText()).includes("8 ขวด"), "work board lists what to put in room 101");
await shot("e4-work");
await card.getByRole("button", { name: "✓ จัดของครบแล้ว (ตัดสต๊อก)" }).click();
await page.waitForURL("**/work?ok=1");
ok(await page.getByText("จัด Welcome Set แล้ว").isVisible(), "preparation is recorded");
ok((await stockOf("น้ำดื่ม")) === 36, "stock is deducted only when marked prepared (44 → 36)");
const { error: again } = await sb.rpc("prepare_welcome_set", { p_reservation_room: (await sb.from("reservation_rooms").select("id").eq("reservation_id", rid).single()).data.id });
ok(again, "pressing prepare twice never deducts twice", again?.message);

// 4. Booking page: undo prep (owner), extra, locker, bikes
await page.goto(BASE + `/bookings/${rid}`);
await page.getByRole("button", { name: "ยกเลิกการจัด (คืนสต๊อก)" }).click();
await page.waitForURL(/\?ok=1/);
ok((await stockOf("น้ำดื่ม")) === 44, "owner can undo a preparation and stock comes back (history kept)");
await page.goto(BASE + `/bookings/${rid}`);
await page.getByText("จัดเพิ่มกรณีพิเศษ").click();
await page.getByLabel("ของที่จัดเพิ่ม").selectOption({ label: "ขนมทาโร่" });
await page.getByLabel("จำนวนที่จัดเพิ่ม").fill("2"); await page.getByLabel("เหตุผล", { exact: true }).fill("วันเกิด (ทดสอบ)");
await page.getByRole("button", { name: "+ เพิ่ม", exact: true }).click();
await page.getByText("จัดเพิ่ม: ขนมทาโร่ +2").waitFor();
ok(true, "a one-off extra is added to this stay only");
await page.getByLabel("เลือก Locker").selectOption({ label: "Locker B" });
await page.getByRole("button", { name: "สุ่ม" }).click();
const pin = await page.getByLabel("รหัส Locker ใหม่").inputValue();
ok(/^\d{4}$/.test(pin), "random 4-digit locker code suggested");
await page.getByRole("button", { name: "กำหนด Locker และรหัส" }).click();
await page.locator("span.text-lg", { hasText: "Locker B" }).waitFor();
ok(!(await page.content()).includes(`>${pin}<`), "the code is not shown until asked");
await page.getByRole("button", { name: "ดูรหัส" }).click();
await page.locator("span.font-mono").waitFor();
ok(await page.locator("span.font-mono").innerText() === pin, "Show code reveals the saved code");
// 4b. Bicycles per room + guest messages built from the booking (nothing sent, codes only on request)
await page.goto(BASE + "/settings/bikes");
const bf = page.locator('[data-bike-form="Bike 1"]');
await bf.locator('select[name="room"]').selectOption({ label: "101" });
await bf.locator('input[name="parking"]').fill("by the front gate");
await bf.locator('textarea[name="how_to"]').fill("Turn the dial to the code and pull.");
await bf.locator('input[name="code"]').fill("4567");
await bf.locator("button.btn-primary").click();
await page.waitForURL(/\?ok=1/);
ok(!!(await sb.from("bicycles").select("code_enc").eq("property_id", propId)).error, "the bicycle lock code can't be read with a plain query");
await page.goto(BASE + `/bookings/${rid}`);
const gm = page.locator("[data-guest-messages]");
let en = await gm.locator('[data-msg-text="en"]').inputValue();
ok(en.includes("Hello Mock,") && en.includes("host you both") && en.includes("Lock Box B — Code: [[LOCKER_CODE]]") && en.includes("Room 101 key"),
  "self check-in message is built from this booking, with the code left out", en.slice(0, 300));
await gm.locator("[data-fill-codes]").click();
await page.waitForFunction((p) => document.querySelector('[data-msg-text="en"]')?.value.includes(`Code: ${p}`), pin, { timeout: 10000 });
ok(true, "the real locker code is filled in only when asked");
await gm.locator('[data-msg="bicycle"]').click();
ok(await gm.locator('[data-bike="Bike 1"]').isChecked(), "the room's own bicycle is picked by default");
if (await gm.locator("[data-fill-codes]").count()) await gm.locator("[data-fill-codes]").click();
await page.waitForFunction(() => document.querySelector('[data-msg-text="en"]')?.value.includes("Lock code: 4567"), null, { timeout: 10000 });
en = await gm.locator('[data-msg-text="en"]').inputValue();
ok(en.includes("Bike 1") && en.includes("by the front gate") && en.includes("Turn the dial"), "bicycle message uses the bicycle's own details", en.slice(0, 300));
ok(await gm.locator('[data-msg-text="th"]').inputValue().then((v) => v.includes("รายละเอียดจักรยาน")), "Thai version follows");
await gm.locator("[data-mark-sent]").click();
await page.waitForFunction(() => document.body.innerText.includes("บันทึกว่าส่งแล้ว"), null, { timeout: 10000 });
ok((await sb.from("guest_message_log").select("template").eq("reservation_id", rid)).data?.[0]?.template === "bicycle", "the owner marks a message as sent herself");
await gm.locator('[data-msg-tab="ai"]').click();
ok(await gm.getByText("ยังไม่ได้เปิดใช้ AI").count() + await gm.locator("[data-ai-helper]").count() >= 1, "reply helper shows (or says AI is off)");
await page.getByRole("button", { name: "✓ เช็กอินแล้ว (บันทึกเวลาจริง)" }).click();
await page.waitForURL(/\?ok=1/);
await page.locator("form", { hasText: "Bike 1" }).getByRole("button", { name: "ให้ยืม" }).click();
ok(await page.getByText("Bike 1 · ยืมอยู่").waitFor({ timeout: 10000 }).then(() => true, () => false), "bicycle lent to the checked-in guest");
await shot("e5-booking-ops");

// 5. Housekeeping helper sees work but no money, names or codes
await sb.rpc("add_member", { p_property: propId, p_email: helper.email, p_role: "housekeeping", p_permissions: {} }).then(async (r) => {
  if (r.error) { // helper must exist first
    const h = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
    await h.auth.signUp(helper);
    await sb.rpc("add_member", { p_property: propId, p_email: helper.email, p_role: "housekeeping", p_permissions: {} });
  }
});
const hctx = await browser.newContext(mobile);
const hp = settle(await hctx.newPage());
await hp.goto(BASE + "/login");
await hp.fill("#email", helper.email); await hp.fill("#password", helper.password);
await hp.click("button.btn-primary");
await hp.waitForURL(BASE + "/", { timeout: 15000 });
ok(await hp.locator('a[href="/bookings"]').count() === 0, "housekeeping has no Bookings menu");
await hp.goto(BASE + "/work");
const hpText = await hp.locator("main").innerText();
ok(hpText.includes("ห้อง 101") && !hpText.includes("Mock Guest") && !hpText.includes(pin) && !hpText.includes("฿"), "housekeeping sees the work but no guest names, prices or locker codes");
await hp.goto(BASE + "/stock");
ok(await hp.getByRole("link", { name: "+ รับของเข้า" }).count() === 0 && !(await hp.locator("main").innerText()).includes("฿"), "housekeeping sees stock levels without buying or costs");
await shot("e6-housekeeping-work", hp);

// 6. Check-out → clean + locker reset + bike return (as housekeeping, on the work board)
await page.goto(BASE + `/bookings/${rid}`);
await page.getByRole("button", { name: "เช็กเอาต์แล้ว" }).click();
await page.getByRole("button", { name: "เช็กเอาต์แล้ว" }).waitFor({ state: "detached" });
await hp.goto(BASE + "/work");
for (const [card, btn] of [["Bike 1", "คืนแล้ว"], ["Locker B", "เปลี่ยนรหัสแล้ว"], ["ห้อง 101", "ทำความสะอาดแล้ว"]]) {
  const target = hp.locator(".card", { hasText: card }).getByRole("button", { name: btn });
  await target.click();
  await target.waitFor({ state: "detached", timeout: 10000 });
}
const after = await hp.locator("main").innerText();
ok(after.includes("ไม่มีห้องรอทำความสะอาด") && !after.includes("Locker B") && !after.includes("Bike 1"), "housekeeping closes cleaning, locker reset and bike return", after.replace(/\n/g, " | ").slice(0, 300));

// 7. Another account sees nothing
const other = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await other.auth.signUp({ email: `op-other-${run}@example.com`, password: "test-password-456" });
const { data: ob } = await other.rpc("work_board", { p_property: propId, p_from: plus(-5), p_to: plus(5) });
const { data: oe } = await other.rpc("equipment_status", { p_property: propId });
const { data: op } = await other.from("purchases").select("id").eq("property_id", propId);
const { data: files } = await other.storage.from("receipts").list(propId);
const { data: om } = await other.from("guest_message_log").select("id").eq("property_id", propId);
ok(!om?.length, "another account sees no guest message history");
ok(!ob?.length && !oe?.length && !op?.length && !files?.length, "another account sees no work, equipment, purchases or receipt photos");

ok(errors.length === 0, "no errors in the browser console", errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

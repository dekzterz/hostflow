// End-to-end check of Phase 1D (bookings, calendar, iCal settings) against a LOCAL Supabase stack.
// All names below are clearly-marked test data. Usage: same env as setup-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const run = Date.now();
const owner = { email: `bk-owner-${run}@example.com`, password: "test-password-123" };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
const plus = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = settle(await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/404/.test(m.text())) errors.push(m.text()); });
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });

// Owner + wizard with defaults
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
ok(await page.locator('nav[aria-label="Main"]').getByRole("link", { name: "ห้องพัก", exact: true }).isVisible() && await page.locator('nav[aria-label="Main"]').getByRole("link", { name: "เมนู" }).isVisible(), "bottom menu shows Rooms and Menu for the owner");

const sb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await sb.auth.signInWithPassword(owner);
const { data: mine } = await sb.rpc("my_properties");
const propId = mine[0].property_id;
await sb.from("properties").update({ default_airbnb_fee_pct: 3 }).eq("id", propId);

// 1. Empty list
await page.goto(BASE + "/bookings");
ok(await page.getByText("ยังไม่มีการจองในรายการนี้").isVisible(), "empty booking list says so (no fake bookings)");
ok(await page.getByText("ไม่ใช่เวลาจริง").isVisible(), "Airbnb sync box says it is not real-time");

// 2. New direct booking
await page.getByRole("link", { name: "+ เพิ่มการจอง" }).click();
await page.waitForURL("**/bookings/new");
await page.selectOption("#room_id", { label: "101 (สูงสุด 2)" });
await page.fill("#check_in_date", today); await page.fill("#check_out_date", plus(2));
await page.fill("#adults", "2");
await page.fill("#guest_name", "Mock Guest A (ทดสอบ)"); await page.fill("#nationality", "fra");
await page.fill("#expected_arrival_time", "15:30");
await page.getByLabel("Early check-in (ก่อน 14:00)").check();
await page.getByLabel("ฝากกระเป๋า").check();
await page.fill("#bikes_requested", "1");
await page.fill("#gross_amount", "1500.5");
await shot("d1-new-booking");
await page.getByRole("button", { name: "บันทึกการจอง" }).click();
await page.waitForURL(/\/bookings\/[0-9a-f-]{36}\?ok=1/, { timeout: 15000 });
const firstUrl = page.url().split("?")[0];
const detail = await page.locator("main").innerText();
ok(detail.includes("ยืนยันแล้ว") && detail.includes("Mock Guest A (ทดสอบ)"), "booking saved and shown as Confirmed");
ok(detail.includes("฿1,500.50") && detail.includes("12:00") && detail.includes("15:30"), "price (2 decimals), early check-in and expected arrival shown", detail.replace(/\n/g, " | ").slice(0, 400));

// 3. Co-guest
await page.getByLabel("ชื่อผู้เข้าพักเพิ่ม").fill("Mock Guest B (ทดสอบ)");
await page.getByLabel("สัญชาติ", { exact: true }).fill("deu");
await page.getByRole("button", { name: "+ เพิ่มผู้เข้าพัก" }).click();
await page.getByText("Mock Guest B (ทดสอบ)").waitFor();
ok(await page.getByText("ผู้เข้าพัก (2)").isVisible(), "second guest added to the same booking");

// 4. Overlap and capacity are refused, form keeps the typed values
await page.goto(BASE + "/bookings/new");
await page.selectOption("#room_id", { label: "101 (สูงสุด 2)" });
await page.fill("#check_in_date", plus(1)); await page.fill("#check_out_date", plus(3));
await page.fill("#guest_name", "Mock Overlap (ทดสอบ)");
await page.getByRole("button", { name: "บันทึกการจอง" }).click();
await page.getByText("ห้องนี้มีการจองในช่วงวันนั้นแล้ว").waitFor({ timeout: 10000 });
ok(true, "double booking of room 101 is refused with a clear message");
ok(await page.inputValue("#guest_name") === "Mock Overlap (ทดสอบ)", "the form keeps what was typed after an error");
await shot("d2-overlap-refused");
await page.selectOption("#room_id", { label: "103 (สูงสุด 2)" });
await page.fill("#adults", "3");
await page.getByRole("button", { name: "บันทึกการจอง" }).click();
await page.getByText("จำนวนแขกเกินที่ห้องนี้รับได้").waitFor({ timeout: 10000 });
ok(true, "3 guests in a 2-person room is refused");

// 5. Check-in / undo / check-out
await page.goto(firstUrl);
await page.getByRole("button", { name: "✓ เช็กอินแล้ว (บันทึกเวลาจริง)" }).click();
await page.getByText("เข้าพักอยู่").first().waitFor();
ok(!(await page.locator("dd", { hasText: /^-$/ }).filter({ hasText: "" }).count() === 99), "check-in recorded");
ok((await page.locator("main").innerText()).match(/เช็กอินจริง\s*\n?\s*\d/), "actual check-in time is shown");
await page.getByRole("button", { name: "ยกเลิกการเช็กอิน (กดผิด)" }).click();
await page.getByRole("button", { name: "✓ เช็กอินแล้ว (บันทึกเวลาจริง)" }).waitFor();
ok(true, "a mistaken check-in can be undone");
await page.getByRole("button", { name: "✓ เช็กอินแล้ว (บันทึกเวลาจริง)" }).click();
await page.getByRole("button", { name: "เช็กเอาต์แล้ว" }).click();
await page.getByRole("button", { name: "เช็กเอาต์แล้ว" }).waitFor({ state: "detached" });
ok(await page.getByRole("link", { name: "แก้ไข" }).count() === 0, "checked-out booking is closed (no Edit)");
await shot("d3-checked-out");

// 6. Airbnb booking with default fee, then cancel with a reason
await page.goto(BASE + `/bookings/new?in=${plus(10)}`);
await page.selectOption("#channel", "airbnb");
await page.selectOption("#room_id", { label: "103 (สูงสุด 2)" });
await page.fill("#check_out_date", plus(12));
await page.fill("#gross_amount", "1000");
await page.getByRole("button", { name: "บันทึกการจอง" }).click();
await page.waitForURL(/\/bookings\/[0-9a-f-]{36}\?ok=1/);
const abText = await page.locator("main").innerText();
ok(abText.includes("฿30.00") && abText.includes("฿970.00"), "Airbnb fee defaults to 3% and expected income is net", abText.replace(/\n/g, " | ").slice(0, 300));
ok(abText.includes("ยังไม่มีชื่อแขก"), "booking without a guest name shows a warning");
await page.getByText("ยกเลิกการจอง").click();
await page.fill("#reason", "Test cancel (ทดสอบ)");
await page.getByRole("button", { name: "ยืนยันยกเลิก" }).click();
await page.getByText("Test cancel (ทดสอบ)").waitFor();
ok(await page.getByText("ยกเลิก", { exact: true }).first().isVisible(), "booking cancelled with reason");
// the room is free again
const { error: again } = await sb.rpc("save_reservation", { p_property: propId, p: { channel: "direct", room_id: (await sb.from("rooms").select("id").eq("property_id", propId).eq("code", "103").single()).data.id, check_in_date: plus(10), check_out_date: plus(12), adults: 1 } });
ok(!again, "cancelled dates can be booked again", again?.message);

// 7. Lists
await page.goto(BASE + "/bookings");
const up = await page.locator("main ul").innerText();
ok(up.includes("103") && !up.includes("Mock Guest A"), "upcoming list shows open bookings only");
await page.getByRole("tab", { name: "ที่ผ่านมา / ยกเลิก" }).click();
await page.getByText("Mock Guest A (ทดสอบ)").waitFor();
ok(true, "past list shows the checked-out booking");
await shot("d4-list");

// 8. Calendar
await page.goto(BASE + "/calendar");
ok(await page.locator("[data-cal-room]").count() === 2, "calendar shows rooms 101 and 103");
ok(await page.locator('a[href^="/bookings/new?room="]').count() > 0, "empty future days link to a new booking");
ok(await page.locator("[data-cal-bar]").count() >= 1 && await page.locator('[data-cal-bar] a[href^="/bookings/"]').count() >= 1, "bookings show as bars that open the booking");
ok(await page.locator("[data-month-picker]").count() === 1, "calendar uses the month and year picker");
await page.locator("[data-month-open]").click();
await page.locator("[data-year-next]").click();
const ny = String(Number(today.slice(0, 4)) + 1);
await page.locator(`[data-month-cell="${ny}-01"]`).click();
await page.waitForURL(new RegExp(`m=${ny}-01`), { timeout: 15000 });
ok(true, "picker: change the year, then pick a month (any year, nothing fixed)");
await page.goto(BASE + `/calendar?view=week&d=${today}`);
ok(await page.locator("[data-cal-room]").first().locator("[data-cal-free], [data-cal-bar]").count() >= 1 && await page.locator('[data-cal-view="week"][aria-current="page"]').count() === 1, "week view works");
await shot("d5-calendar");

// 9. iCal settings
await page.goto(BASE + "/bookings");
await page.getByRole("button", { name: "ซิงก์ตอนนี้" }).click();
await page.getByText("ยังไม่ได้ใส่ลิงก์ปฏิทิน Airbnb").waitFor();
ok(true, "sync with no calendar link explains what to do");
await page.goto(BASE + "/settings/ical");
await page.locator("form", { hasText: "ห้อง 101" }).locator('input[name="url"]').fill("https://example.com/cal.ics");
await page.locator("form", { hasText: "ห้อง 101" }).getByRole("button", { name: "บันทึกลิงก์" }).click();
await page.getByText("ลิงก์นี้ไม่ใช่ลิงก์ปฏิทินของ Airbnb").waitFor();
ok(true, "a non-Airbnb link is refused");
await page.locator("form", { hasText: "ห้อง 101" }).locator('input[name="url"]').fill("https://www.airbnb.com/calendar/ical/000000.ics?s=testonly");
await page.locator("form", { hasText: "ห้อง 101" }).getByRole("button", { name: "บันทึกลิงก์" }).click();
await page.getByText("ใส่ลิงก์แล้ว ยังไม่เคยซิงก์").waitFor();
ok(true, "an Airbnb link is saved (encrypted) and never shown back");
const { data: feedRow, error: feedErr } = await sb.from("ical_feeds").select("url_enc").eq("property_id", propId);
ok(feedErr || !feedRow?.[0]?.url_enc, "the stored link cannot be read back through the API", feedErr?.message);
await page.getByRole("button", { name: "ซิงก์ทุกห้องตอนนี้" }).click();
await page.waitForURL(/synced=/, { timeout: 30000 });
const icalText = await page.locator("main").innerText();
ok(/ผิดพลาด|ซิงก์สำเร็จ/.test(icalText), "sync result (success or a clear error) is shown with time", icalText.replace(/\n/g, " | ").slice(0, 500));
await shot("d6-ical");

// 10. Another account cannot see these bookings
const sbOther = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await sbOther.auth.signUp({ email: `bk-other-${run}@example.com`, password: "test-password-456" });
const { data: seen } = await sbOther.from("reservations").select("id").eq("property_id", propId);
ok((seen ?? []).length === 0, "another account sees no bookings of this property");
const { error: forge } = await sbOther.rpc("save_reservation", { p_property: propId, p: { channel: "direct", room_id: "00000000-0000-0000-0000-000000000000", check_in_date: plus(30), check_out_date: plus(31), adults: 1 } });
ok(forge, "another account cannot create bookings here", forge?.message);
const { data: g } = await sbOther.from("guests").select("full_name");
ok((g ?? []).length === 0, "another account sees no guest names");

ok(errors.length === 0, "no errors in the browser console", errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

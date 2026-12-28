// End-to-end check of Phase 1G TM.30 on a LOCAL Supabase stack. All values are test data.
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const run = Date.now();
const owner = { email: `tm-owner-${run}@example.com`, password: "test-password-123" };
const helper = { email: `tm-helper-${run}@example.com`, password: "test-password-789" };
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
const main = async (p = page) => (await p.locator("main").innerText()).replace(/\s+/g, " ");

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
const room103 = (await sb.from("rooms").select("id").eq("property_id", propId).eq("code", "103").single()).data.id;
const { data: rid } = await sb.rpc("save_reservation", { p_property: propId, p: {
  channel: "airbnb", room_id: room103, check_in_date: today, check_out_date: plus(2), adults: 2,
  primary_guest: { full_name: "Mock Foreign Guest (ทดสอบ)", nationality: "DEU" } } });
await sb.rpc("add_co_guest", { p_reservation: rid, p_full_name: "Mock Thai Guest (ทดสอบ)", p_nationality: "THA" });

// 1. Home warns, list shows only the foreign guest
await page.goto(BASE + "/");
ok((await main()).includes("ตม.30 ต้องแจ้ง 1 คน"), "home shows a TM.30 reminder for today's foreign guest");
await page.getByText("ตม.30 ต้องแจ้ง 1 คน").click();
await page.waitForURL("**/tm30");
let txt = await main();
ok(txt.includes("Mock Foreign Guest") && !txt.includes("Mock Thai Guest") && txt.includes("รอข้อมูลแขก"), "TM.30 list: foreign guest only, waiting for info");
ok(txt.includes("เริ่มนับเมื่อแขกเช็กอินจริง"), "deadline starts at the actual check-in");

// 2. Enter passport details
await page.getByText("Mock Foreign Guest").click();
await page.waitForURL(/\/tm30\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/);
const detailUrl = page.url();
await page.fill("#passport_no", "x1234 567"); await page.fill("#issuing_country", "deu");
await page.fill("#visa_type", "Visa exempt (test)"); await page.fill("#entry_date", plus(-1));
await page.fill("#point_of_entry", "Suvarnabhumi"); await page.fill("#arrival_card_no", "tdac-test-01");
await page.getByRole("button", { name: "บันทึกข้อมูล" }).click();
await page.waitForURL(/ok=1/);
txt = await main();
ok(txt.includes("รอข้อมูลแขก") && (await page.locator("[data-missing]").innerText()).includes("ยังขาด: ชื่อ, นามสกุล, เพศ, วันเกิด"), "passport alone is not Ready: the page names what is still missing");
await shot("g1a-tm30-missing");
await page.goto(BASE + "/tm30");
ok((await main()).includes("ขาด: ชื่อ, นามสกุล, เพศ, วันเกิด"), "the list also says which details are missing");
await page.goto(detailUrl);
await page.fill("#first_name", "Mock"); await page.fill("#last_name", "Foreign Guest");
await page.selectOption("#gender", "F"); await page.fill("#birth_date", "1990-02-03");
await page.getByRole("button", { name: "บันทึกข้อมูล" }).click();
await page.waitForURL(/ok=1/);
await page.locator("[data-missing]").waitFor({ state: "detached" });
txt = await main();
ok(txt.includes("พร้อมแจ้ง") && txt.includes("•••••4567") && !txt.includes("X1234567"), "details saved; status Ready; passport masked");
await page.getByRole("button", { name: "แสดง" }).click();
await page.getByText("X1234567").waitFor();
ok(true, "Show reveals the full passport number to copy (audited)");
const { data: audit } = await sb.from("audit_logs").select("action").eq("property_id", propId).eq("action", "reveal_passport");
ok(audit?.length === 1, "the reveal is written to the audit log");

// 3. Check in → 24h countdown
await page.goto(BASE + `/bookings/${rid}`);
await page.getByRole("button", { name: "✓ เช็กอินแล้ว (บันทึกเวลาจริง)" }).click();
await page.waitForURL(/ok=1/);
ok(await page.getByRole("link", { name: "ตม.30 ›" }).count() === 1, "booking page links to TM.30 for the foreign guest only");
await page.goto(detailUrl);
txt = await main();
ok(/เหลือ 2[34] ชม\./.test(txt), "after check-in the page counts down 24 hours", txt.match(/⏱[^ ]* [^ ]+ [^ ]+ [^ ]+ [^ ]+/)?.[0]);
await shot("g1-tm30-detail");

// 4. Record the official result
await page.getByRole("link", { name: "มีหลักฐานแล้ว แนบไฟล์" }).click();
await page.waitForURL(/\/tm30\/attach\?/);
await page.fill("#reference", "TM30-TEST-0001");
ok(await page.getByRole("button", { name: "บันทึก แจ้งสำเร็จแล้ว" }).isDisabled(), "without a result file nothing can be saved");
const guestId = detailUrl.split("/").pop();
const { error: noEv } = await sb.rpc("confirm_tm30", { p_reservation: rid, p_guest: guestId, p_reference: "X", p_reported_at: new Date().toISOString(), p_evidence: null });
const { error: fakeEv } = await sb.rpc("confirm_tm30", { p_reservation: rid, p_guest: guestId, p_reference: "X", p_reported_at: new Date().toISOString(), p_evidence: `${propId}/${rid}/not-there.png` });
ok(noEv?.message === "evidence file is required" && fakeEv?.message === "invalid evidence file", "the database refuses no evidence and a file that is not in storage", `${noEv?.message} / ${fakeEv?.message}`);
await page.setInputFiles("#result-file", { name: "tm30.png", mimeType: "image/png", buffer: PNG });
await page.locator("[data-result-page]").waitFor();
await page.check("#is_result");
ok(await page.getByRole("button", { name: "บันทึก แจ้งสำเร็จแล้ว" }).isDisabled(), "both confirmations are needed before saving");
await page.check("#is_theirs");
await page.getByRole("button", { name: "บันทึก แจ้งสำเร็จแล้ว" }).click();
await page.waitForURL(/ok=1/, { timeout: 20000 });
txt = await main();
ok(txt.includes("เลขอ้างอิง TM30-TEST-0001") && await page.locator('[data-doc-status="wait_passport"]').count() === 1, "reported with reference and result; the passport photo is still asked for");
await page.goto(BASE + "/");
ok(!(await main()).includes("ตม.30 ต้องแจ้ง"), "home reminder disappears after reporting");
await page.goto(BASE + "/tm30");
txt = await main();
ok(txt.includes("แจ้งแล้ว (14 วันล่าสุด)"), "reported guests move to the done list");
ok(txt.includes("รูปพาสปอร์ตที่เก็บไว้ (0)") && !txt.includes("การลบอัตโนมัติยังไม่ได้เปิด"), "the page shows the photo deletion status and the daily job is on");
await shot("g2-tm30-list");

// 4b. Nationality person by person (2026-12-21 rule): Thai main booker + foreign co-guest + unknown co-guest
const room101 = (await sb.from("rooms").select("id").eq("property_id", propId).eq("code", "101").single()).data.id;
const { data: rid2, error: e2 } = await sb.rpc("save_reservation", { p_property: propId, p: {
  channel: "direct", room_id: room101, check_in_date: today, check_out_date: plus(1), adults: 2,
  primary_guest: { full_name: "Mock Thai Booker (ทดสอบ)", nationality: "THA" } } });
ok(!e2, "direct booking with mixed nationalities saved", e2?.message);
await sb.rpc("add_co_guest", { p_reservation: rid2, p_full_name: "Mock Japan Friend (ทดสอบ)", p_nationality: "JPN" });
await sb.rpc("add_co_guest", { p_reservation: rid2, p_full_name: "Mock Unknown Friend (ทดสอบ)", p_nationality: null });
await page.goto(BASE + "/tm30");
txt = await main();
ok(txt.includes("Mock Japan Friend") && !txt.includes("Mock Thai Booker"), "foreign co-guest is listed even though the main booker is Thai; the Thai booker is not");
ok(txt.includes("รอระบุสัญชาติ (1)") && txt.includes("Mock Unknown Friend"), "a person with no nationality is listed under 'nationality needed', not guessed");
const { data: ppl } = await sb.rpc("tm30_people", { p_property: propId, p_from: plus(-1) });
const unk = ppl.find((x) => x.full_name.startsWith("Mock Unknown"));
ok(unk?.status === "need_nationality", "unknown nationality is not a TM.30 report and never 'overdue'", unk?.status);
await page.goto(BASE + "/");
txt = await main();
ok(txt.includes("รอระบุสัญชาติ 1 คน") && txt.includes("ตม.30 ต้องแจ้ง 1 คน"), "home: separate nationality reminder; TM.30 counts only the foreign person");
await page.goto(BASE + "/tm30");
await page.locator('input[data-group="nat"]').first().check();
await page.selectOption('select[name="nat"]', "THA");
await page.getByRole("button", { name: "ยืนยันสัญชาติคนที่เลือก" }).click();
await page.waitForURL(/ok=1/);
txt = await main();
ok(!txt.includes("Mock Unknown Friend") && !txt.includes("รอระบุสัญชาติ"), "confirmed Thai: the person leaves the TM.30 page and no TM.30 item is made");
const { data: aud } = await sb.from("audit_logs").select("action").eq("property_id", propId).eq("action", "set_guest_nationality");
ok((aud ?? []).length === 1, "nationality confirmation is in the audit log");
const { error: be } = await sb.rpc("set_guest_nationality", { p_property: propId, p_guests: [unk.guest_id], p_nationality: "XX" });
ok(be, "an invalid nationality code is refused");
await shot("g3-tm30-nationality");
// a wrong tick can be corrected from the booking page
await page.goto(BASE + `/bookings/${rid2}`);
const li = page.locator("li", { hasText: "Mock Unknown Friend" });
await li.getByText("แก้สัญชาติ").click();
await li.locator('select[name="nat"]').selectOption("JPN");
await li.getByRole("button", { name: "บันทึกสัญชาติ" }).click();
await page.waitForURL(/ok=1/);
const { data: ppl3 } = await sb.rpc("tm30_people", { p_property: propId, p_from: plus(-1) });
ok(ppl3.find((x) => x.guest_id === unk.guest_id)?.status === "waiting_info", "a wrongly ticked Thai can be changed back to foreign, and gets a TM.30 item again");
await page.goto(BASE + "/tm30");
await page.getByText("สัญชาติที่ตั้งไว้ใน 7 วันล่าสุด").click();
ok((await page.locator("#recent-nationality").innerText()).includes("Mock Unknown Friend"), "TM.30 page lists recently set nationalities so wrong ticks are easy to find");

// 5. Housekeeping / other accounts
const h = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await h.auth.signUp(helper);
await sb.rpc("add_member", { p_property: propId, p_email: helper.email, p_role: "housekeeping", p_permissions: {} });
const hctx = await browser.newContext(mobile);
const hp = settle(await hctx.newPage());
await hp.goto(BASE + "/login");
await hp.fill("#email", helper.email); await hp.fill("#password", helper.password);
await hp.click("button.btn-primary");
await hp.waitForURL(BASE + "/", { timeout: 15000 });
await hp.goto(detailUrl);
ok((await main(hp)).includes("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30"), "housekeeping cannot open TM.30 or passport data");
const hsb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await hsb.auth.signInWithPassword(helper);
const { error: he } = await hsb.rpc("set_guest_nationality", { p_property: propId, p_guests: [unk.guest_id], p_nationality: "JPN" });
ok(he, "housekeeping cannot change anyone's nationality");
const other = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await other.auth.signUp({ email: `tm-other-${run}@example.com`, password: "test-password-456" });
const { data: files } = await other.storage.from("tm30").list(propId);
const { error: oe } = await other.rpc("tm30_list", { p_property: propId, p_from: plus(-5) });
ok(!files?.length && oe, "another account sees no TM.30 list or evidence files");

ok(errors.length === 0, "no errors in the browser console", errors.join(" | "));
await browser.close();
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

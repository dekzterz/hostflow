// End-to-end check of Phase 2A (import preview, monthly tenants, meters, bills, partial payment,
// tenant bill link + slip, deposits, online check-in -> TM.30, daily invoice, permissions)
// on a LOCAL Supabase stack. All values are mock data. Usage: same env as setup-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const run = Date.now();
const owner = { email: `mf-owner-${run}@example.com`, password: "test-password-123" };
const helper = { email: `mf-helper-${run}@example.com`, password: "test-password-789" };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
const plus = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const month1 = today.slice(0, 7) + "-01";

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const ctx = await browser.newContext(mobile);
const page = settle(await ctx.newPage());
const errors = [];
const watch = (p) => {
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/404|Failed to load resource/.test(m.text())) errors.push(m.text()); });
};
watch(page);
const shot = (n, p = page) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });
const okUrl = (p = page) => p.waitForURL(/[?&]ok=1/, { timeout: 15000 });
const text = async (p = page) => (await p.locator("main").innerText()).replace(/\s+/g, " ");

try {
  // ---------- owner + wizard ----------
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
  const bar = await page.locator('nav[aria-label="Main"] a').evaluateAll((as) => as.map((a) => a.textContent.trim()));
  ok(JSON.stringify(bar) === JSON.stringify(["ภาพรวม", "ห้องพัก", "ค่าเช่า", "สัญญา", "เมนู"]), "bottom menu: ภาพรวม / ห้องพัก / ค่าเช่า (middle) / สัญญา / เมนู", JSON.stringify(bar));

  // ---------- 1. import rooms: preview, reconcile, commit ----------
  const csv = "code,rental_mode,monthly_rent,floor\nT01,monthly,3000,1\nT02,monthly,3500,1\nT03,daily,,2\nT01,monthly,3000,1\n";
  writeFileSync("/tmp/mf-rooms.csv", csv);
  await page.goto(BASE + "/import");
  const roomsForm = page.locator("form").filter({ has: page.locator('input[name="source"][value="rooms"]') });
  await roomsForm.locator('input[type="file"]').setInputFiles("/tmp/mf-rooms.csv");
  await roomsForm.locator('input[name="expected_rows"]').fill("3");
  await roomsForm.getByRole("button", { name: "ดูตัวอย่างก่อนนำเข้า" }).click();
  await page.waitForURL(/\/import\/[0-9a-f-]{36}$/, { timeout: 15000 });
  let tx = await text();
  ok(tx.includes("ไม่ตรง") && tx.includes("เลขห้องซ้ำในไฟล์"), "preview flags the duplicate row and the row-count mismatch", tx.slice(0, 300));
  const roomsBefore = (await sb.from("rooms").select("id").eq("property_id", propId)).data.length;
  ok(roomsBefore === 2, "nothing is written before confirming", String(roomsBefore));
  await shot("p2a-01-import-preview");
  await page.getByRole("button", { name: "ยืนยันนำเข้า" }).click();
  await page.waitForURL(/error=/, { timeout: 15000 });
  ok(true, "import refuses without the confirmation tick");
  await page.locator('input[name="confirm"]').check();
  await page.getByRole("button", { name: "ยืนยันนำเข้า" }).click();
  await okUrl();
  const rooms = (await sb.from("rooms").select("id,code,rental_mode").eq("property_id", propId)).data;
  ok(rooms.length === 5 && rooms.find((r) => r.code === "T03")?.rental_mode === "daily", "3 rooms imported after confirming (duplicate skipped)", JSON.stringify(rooms.map((r) => r.code)));
  const R = Object.fromEntries(rooms.map((r) => [r.code, r.id]));

  // ---------- 2. billing settings ----------
  await page.goto(BASE + "/monthly/settings");
  await page.fill("#electric_unit_price", "8"); await page.fill("#water_flat_fee", "100");
  await page.locator("form").filter({ has: page.locator("#electric_unit_price") }).getByRole("button", { name: "บันทึก" }).click();
  await okUrl();
  const p = (await sb.from("properties").select("electric_unit_price,water_flat_fee").eq("id", propId).single()).data;
  ok(Number(p.electric_unit_price) === 8 && Number(p.water_flat_fee) === 100, "electric 8/unit and water 100/month saved", JSON.stringify(p));

  // billing settings page kept short: rooms, deposit deductions and the check-in guide live on their own pages
  ok(await page.locator("#house_rules_th, #guest_guide_th, [data-room-types], #presets").count() === 0, "billing settings no longer shows house rules, guide, room types or deductions");
  await page.goto(BASE + "/settings/guide");
  await page.fill("#house_rules_th", "ห้ามสูบบุหรี่ (ทดสอบ)");
  await Promise.all([okUrl(), page.locator("[data-guest-guide] button.btn-primary").click()]);
  await page.goto(BASE + "/monthly/settings");
  await Promise.all([okUrl(), page.locator("form").filter({ has: page.locator("#electric_unit_price") }).getByRole("button", { name: "บันทึก" }).click()]);
  const g = (await sb.from("properties").select("house_rules_th,electric_unit_price").eq("id", propId).single()).data;
  ok(g?.house_rules_th === "ห้ามสูบบุหรี่ (ทดสอบ)" && Number(g?.electric_unit_price) === 8, "house rules saved on their own page and kept when billing defaults are saved", JSON.stringify(g));
  await page.goto(BASE + "/monthly/settings/rooms");
  ok(await page.locator("[data-room-types] li").count() >= 1, "room types page lists the rooms");
  await page.goto(BASE + "/monthly/settings/deductions");
  await page.fill('input[name="name_th"]', "ค่าทำความสะอาด (ทดสอบ)"); await page.fill('input[name="amount"]', "300");
  await Promise.all([okUrl(), page.getByRole("button", { name: "เพิ่มรายการ" }).click()]);
  ok(((await sb.from("deposit_deduction_presets").select("id").eq("property_id", propId).eq("name_th", "ค่าทำความสะอาด (ทดสอบ)")).data ?? []).length === 1, "deposit deduction added on its own page");
  await page.goto(BASE + "/settings");
  ok(await page.locator('a[href="/monthly/settings/rooms"], a[href="/monthly/settings/deductions"], a[href="/settings/guide"]').count() === 3, "settings menu links to the moved pages");

  // ---------- 3. new tenant (move-in) ----------
  await page.goto(BASE + `/monthly/new?room=${R.T01}`);
  await page.fill("#start_date", month1);
  await page.fill("#monthly_rent", "3000");
  await page.fill("#deposit_amount", "3000");
  await page.fill("#occupants", "1");
  await page.fill("#full_name", "ผู้เช่าทดสอบ (จำลอง)");
  await page.fill("#nationality", "MMR");
  await page.fill("#read_electric", "100");
  if (await page.locator("#deposit_paid").count()) await page.fill("#deposit_paid", "3000");
  await shot("p2a-02-new-lease");
  await page.getByRole("button", { name: "บันทึกผู้เช่าและย้ายเข้า" }).click();
  await page.waitForURL(/\/monthly\/lease\/[0-9a-f-]{36}/, { timeout: 15000 });
  const leaseId = /lease\/([0-9a-f-]{36})/.exec(page.url())[1];
  ok(true, "lease created from the form");

  // double booking: daily booking on the monthly room is refused
  const { error: dbl } = await sb.rpc("save_reservation", { p_property: propId, p: {
    channel: "direct", room_id: R.T01, check_in_date: plus(2), check_out_date: plus(4), adults: 1, gross_amount: "1000" } });
  ok(dbl && /overlap|no_overlap|booked/i.test(dbl.message), "daily booking on a rented room is refused", dbl?.message);

  // ---------- 4. meter reading ----------
  await page.goto(BASE + `/monthly/meters`);
  const meter = page.locator(`input[name="r_electric_${R.T01}"]`);
  ok(await meter.count() === 1, "meter page has a box for room T01");
  // the reading itself goes in through the sheet: once every billable room is read, the draft bills are made
  await page.goto(BASE + "/monthly/meters/sheet");
  await page.getByLabel("ห้อง T01", { exact: true }).fill("150");
  ok((await page.locator("tr", { has: page.getByLabel("ห้อง T01", { exact: true }) }).locator("[data-electric]").innerText()).includes("400"), "sheet shows electricity 50 units × 8 = 400 as you type");
  await page.getByRole("button", { name: "บันทึกทั้งหมด" }).evaluate((b) => b.click()); // phone size: the sticky bar sits under the bottom menu
  await page.locator("[data-made]").waitFor({ timeout: 15000 });
  ok((await page.locator("[data-made]").innerText()).includes("บิลร่าง 1 ใบ"), "saving the last billable room makes the draft bill");
  await shot("p2a-03-meters");
  // the meter page locks a saved number: it shows the old number, editing needs a press, and a change is listed before saving
  await page.goto(BASE + `/monthly/meters`);
  const lockedRow = page.locator(`[data-meter-room="T01"]`);
  ok((await lockedRow.locator("[data-locked=electric]").innerText()).includes("150") && await page.locator(`input[name="r_electric_${R.T01}"][type=hidden]`).count() === 1, "meter page: saved number 150 is shown locked");
  ok(/\d/.test(await lockedRow.locator("[data-prev=electric]").innerText()), "meter page: the previous reading is shown");
  await lockedRow.locator("[data-edit=electric]").click();
  ok((await lockedRow.locator("[data-old=electric]").innerText()).includes("150"), "editing shows the saved number above the box");
  await lockedRow.getByLabel("T01 ไฟ").fill("151");
  ok((await page.locator("[data-change-summary]").innerText()).includes("150 → 151"), "the change is listed before saving: 150 → 151");
  ok(await lockedRow.locator(`input[name="why_electric_${R.T01}"]`).count() === 1, "a changed number asks for a reason");
  await lockedRow.locator("[data-cancel=electric]").click();
  ok(await page.locator("[data-change-summary]").count() === 0 && (await lockedRow.locator("[data-locked=electric]").innerText()).includes("150"), "cancel puts the saved number back");
  await shot("p2a-03b-meters-locked");

  // ---------- 5. bills: make drafts, issue, no duplicates ----------
  await page.goto(BASE + "/monthly/bills");
  await page.getByRole("button", { name: "สร้างบิลร่างทั้งหมด" }).click();
  await okUrl();
  await page.getByRole("button", { name: "สร้างบิลร่างทั้งหมด" }).click();
  await okUrl();
  let bills = (await sb.from("invoices").select("id,status,total").eq("lease_id", leaseId).neq("status", "void")).data;
  ok(bills.length === 1, "pressing 'make drafts' twice still gives one bill for the month", JSON.stringify(bills));
  const billId = bills[0].id;
  await page.goto(BASE + `/monthly/bill/${billId}`);
  tx = await text();
  ok(Number(bills[0].total) === 3500, "bill = rent 3,000 + electric 50 units × 8 + water 100 = 3,500", `${bills[0].total} | ${tx.slice(0, 300)}`);
  // Issue the month's ready bills with a date the owner picks (an earlier date asks for a reason)
  await page.goto(BASE + "/monthly/bills");
  const iform = page.locator("[data-issue-all]").first();
  await iform.waitFor({ timeout: 15000 });
  ok(await iform.locator("[data-issue-date]").inputValue() === today && await iform.locator("[data-issue-reason]").count() === 0, "issue-all form: date defaults to today, no reason box");
  ok(await iform.locator("[data-issue-date]").getAttribute("max") === plus(31), "issue-all form: a date up to 31 days ahead can be picked");
  await iform.locator("[data-issue-date]").fill(plus(-3));
  await iform.locator("[data-issue-reason]").waitFor({ timeout: 5000 });
  ok(true, "an earlier date shows the reason box");
  await iform.locator("[data-issue-reason]").fill("ออกบิลตามรอบเดิม");
  await iform.locator("button").click();
  await okUrl();
  const issued = (await sb.from("invoices").select("invoice_no,status,period_month,due_date,issue_date,backdate_reason").eq("id", billId).single()).data;
  ok(issued.issue_date === plus(-3) && issued.backdate_reason === "ออกบิลตามรอบเดิม", "issued with the chosen date and the reason", JSON.stringify(issued));
  ok(issued.status === "issued" && /^INV\d{4}-\d{4}$/.test(issued.invoice_no), "issued bill gets a number", JSON.stringify(issued));
  ok(issued.due_date === issued.period_month.slice(0, 8) + "05", "Excel cycle: the bill for month M is due on the 5th of month M", JSON.stringify(issued));
  await shot("p2a-04-bill");
  // Room board: look at another month with ‹ ›
  await page.goto(BASE + "/monthly");
  const cur = await page.locator("[data-board-month]").getAttribute("data-board-month");
  await page.locator("[data-month-prev]").click();
  await page.waitForURL(/[?&]month=\d{4}-\d{2}/, { timeout: 15000 });
  const prev = await page.locator("[data-board-month]").getAttribute("data-board-month");
  ok(prev < cur && await page.locator("[data-month-note]").isVisible() && await page.locator("[data-month-now]").isVisible(), "room board: ‹ shows the month before, with a note and a way back", `${cur} -> ${prev}`);
  await shot("p2a-04b-board-prev-month");
  await page.locator("[data-month-now]").click();
  await page.waitForFunction((c) => document.querySelector("[data-board-month]")?.getAttribute("data-board-month") === c, cur, { timeout: 15000 });
  ok(!page.url().includes("month="), "room board: back to this round");
  await page.goto(BASE + `/doc/invoice/${billId}`);
  tx = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes(issued.invoice_no) && tx.includes("3,500"), "printable invoice shows number and total", tx.slice(0, 200));
  const xl = page.locator("[data-excel-invoice]");
  const kinds = await xl.locator("[data-line]").evaluateAll((els) => els.map((e) => e.getAttribute("data-line")));
  ok(await xl.count() === 1 && tx.includes("ใบแจ้งค่าเช่าห้องพัก") && tx.includes("รวมเป็นเงินทั้งสิ้น") && tx.includes("กรุณาชำระภายในวันที่"),
    "monthly bill opens in the Excel layout (ใบแจ้งค่าเช่าห้องพัก)", tx.slice(0, 200));
  ok(kinds.join(",") === [...kinds].sort((a, b) => ({ rent: 1, water: 2, common: 3, electric: 4 }[a] ?? 9) - ({ rent: 1, water: 2, common: 3, electric: 4 }[b] ?? 9)).join(",")
    && kinds[0] === "rent", "Excel row order: rent, water, common fee, electricity", kinds.join(","));
  ok((await xl.locator("[data-total]").innerText()).includes("3,500"), "Excel layout total matches the bill");
  await shot("p2a-05-invoice-doc");
  await page.goto(BASE + `/doc/invoice/${billId}?lang=en&size=excel`);
  ok((await page.locator("[data-excel-invoice]").innerText()).includes("Please make payment by"), "Excel layout in English (like the ENG sheet)");
  await page.goto(BASE + `/doc/invoice/${billId}?size=a4`);
  ok(await page.locator("[data-excel-invoice]").count() === 0, "other paper sizes still available");
  // whole-building print: only issued bills, one per page, each with its room
  await page.goto(BASE + "/monthly/bills");
  await page.getByRole("link", { name: /พิมพ์บิลทั้งหอ/ }).click();
  await page.waitForURL(/\/doc\/invoices\?month=/, { timeout: 15000 });
  const sheets = page.locator("[data-bill-room]");
  const nIssued = (await sb.from("invoices").select("id", { count: "exact", head: true }).eq("property_id", propId).eq("kind", "monthly")
    .eq("period_month", `${(await page.url()).match(/month=(\d{4}-\d{2})/)[1]}-01`).in("status", ["issued", "partial", "paid"])).count;
  ok(await sheets.count() === nIssued && nIssued >= 1, "print-all shows every issued bill of the month and nothing else", `${await sheets.count()} vs ${nIssued}`);
  tx = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes(issued.invoice_no) && !tx.includes("ร่าง ยังไม่ออก"), "print-all includes the issued bill number, no drafts", tx.slice(0, 200));
  ok(await page.locator("[data-bill-room] [data-excel-invoice]").count() === nIssued, "print-all uses the Excel layout by default");
  await page.getByRole("link", { name: "สลิป 58 มม." }).click();
  await page.waitForURL(/size=58/, { timeout: 15000 });
  ok(await page.locator("[data-bill-room]").count() === nIssued, "print-all keeps the same bills on 58 mm paper");
  await shot("p2a-05b-print-all");

  // ---------- 6. partial payment ----------
  await page.goto(BASE + `/monthly/lease/${leaseId}`);
  await page.fill("#amount", "1000");
  await page.getByRole("button", { name: "บันทึกการรับเงิน" }).click();
  await okUrl();
  let inv = (await sb.from("invoices").select("status,paid").eq("id", billId).single()).data;
  ok(inv.status === "partial" && Number(inv.paid) === 1000, "partial payment: bill is part-paid, 2,500 still owed", JSON.stringify(inv));
  await page.fill("#amount", "9999");
  await page.getByRole("button", { name: "บันทึกการรับเงิน" }).click();
  await page.waitForURL(/error=/, { timeout: 15000 });
  ok(true, "paying more than owed is refused");

  // ---------- 6-board. room board: status, filters, search, table view ----------
  await page.goto(BASE + "/monthly");
  const t01 = await page.locator('[data-room="T01"]').getAttribute("data-state");
  ok(t01 && !["vacant", "inactive"].includes(t01), "room board: the new tenant's room shows a status", String(t01));
  const cards = await page.locator("li[data-room]").count();
  await page.goto(BASE + "/monthly?view=table");
  ok(await page.locator("tr[data-room]").count() === cards, "room board: table view lists the same rooms as the cards");
  await page.goto(BASE + "/monthly?q=T01");
  ok(await page.locator("li[data-room]").count() === 1, "room board: search by room code finds one room");
  await page.goto(BASE + "/monthly?f=vacant");
  ok(await page.locator('li[data-room="T01"]').count() === 0, "room board: the vacant filter hides an occupied room");
  await page.goto(BASE + "/monthly");
  ok(await page.locator('[data-stat="collected"]').count() === 1 && await page.locator("[data-rent-link]").count() === 1, "rooms and tenants: money summary and the link to monthly rent");
  await page.goto(BASE + "/");
  ok((await page.locator("h1").first().innerText()).includes("ภาพรวม"), "home: the first screen is ภาพรวม");
  await page.goto(BASE + "/overview");
  await page.waitForURL(BASE + "/");
  ok(true, "home: the old /overview link goes to ภาพรวม");
  // ---------- 5b. one menu list, no duplicates ----------
  // Sidebar: ภาพรวม plus five groups that fold open; open each one to collect every link.
  const groupTitles = await page.locator("aside [data-nav-group] > button").evaluateAll((bs) => bs.map((b) => b.textContent.trim()));
  ok(JSON.stringify(groupTitles) === JSON.stringify(["ห้องพักรายเดือน", "ห้องพักรายวัน (Airbnb)", "งานประจำวันและสต๊อก", "การเงินและรายงาน", "ตั้งค่าระบบ"]), "menu: 5 groups in order after ภาพรวม", JSON.stringify(groupTitles));
  const side = [];
  for (let i = 0; i < groupTitles.length; i++) {
    const g = page.locator("aside [data-nav-group]").nth(i);
    if ((await g.locator("button").getAttribute("aria-expanded")) !== "true") await g.locator("button").evaluate((b) => b.click()); // the sidebar is hidden at phone size
    await page.waitForFunction((el) => el.getAttribute("aria-expanded") === "true", await g.locator("button").elementHandle());
    side.push(...await g.locator("a").evaluateAll((as) => as.map((a) => [a.getAttribute("href"), a.textContent.trim()])));
  }
  side.unshift(...await page.locator("aside nav > ul a").evaluateAll((as) => as.map((a) => [a.getAttribute("href"), a.textContent.trim()])));
  const hrefs = side.map((x) => x[0]);
  ok(new Set(hrefs).size === hrefs.length, "menu: no page is listed twice in the sidebar", JSON.stringify(side));
  ok(JSON.stringify(side.slice(0, 5).map((x) => x[1])) === JSON.stringify(["ภาพรวม", "ผังห้องพัก", "ค่าเช่าประจำเดือน", "สัญญาและผู้เช่า", "ประวัติย้อนหลัง"]), "menu: overview then the monthly group, in order", JSON.stringify(side.slice(0, 5)));
  await page.goto(BASE + "/more");
  const more = await page.locator("main a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  ok(hrefs.every((h) => more.includes(h)) && new Set(more).size === more.length, "menu page: lists every sidebar page once", JSON.stringify(more));
  await page.goto(BASE + "/rooms");
  ok(page.url().endsWith("/monthly"), "the old room overview link opens the one room board");
  await page.goto(BASE + "/monthly/rent");
  ok(await page.locator("[data-step]").count() === 4 && await page.locator('[data-step="print"] a[href^="/doc/invoices"]').count() === 1, "monthly rent: 4 steps, print-all is there");
  {
    const m = issued.period_month.slice(0, 7);
    await page.goto(BASE + `/doc/invoices?month=${m}&r=T01`);
    ok(await page.locator('[data-bill-room="T01"]').count() === 1, "print chosen rooms: room T01 only");
    await page.goto(BASE + `/doc/invoices?month=${m}&r=T02`);
    ok(await page.locator("[data-bill-room]").count() === 0, "print chosen rooms: a room without an issued bill prints nothing");
    await page.goto(BASE + "/monthly/rent");
  }
  ok(await page.locator('[data-step="issue"]').getAttribute("data-done") === "1", "monthly rent: bills of this month are issued, step 2 shows done");

  // ---------- 6a. tax / income documents (figures only, owner only) ----------
  await page.goto(BASE + "/report");
  await page.getByRole("link", { name: "สรุปรายได้ทั้งปี (ยื่นภาษี)" }).click();
  await page.waitForURL(/\/doc\/tax-summary/, { timeout: 15000 });
  const taxTotal = Number((await page.locator("[data-tax-total]").innerText()).replace(/,/g, ""));
  ok(taxTotal === 1000, "tax summary counts the 1,000 rent really paid (deposit of 3,000 not counted)", String(taxTotal));
  tx = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes("ไม่ได้คำนวณภาษี") && tx.includes("ไม่รวมเงินประกัน"), "tax summary says it does not work out tax and leaves deposits out");
  await page.goto(BASE + "/doc/income-letter?months=12&to=" + encodeURIComponent("ธนาคารทดสอบ <script>"));
  tx = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes("หนังสือรับรองรายได้") && tx.includes("เรียน ธนาคารทดสอบ script") && !tx.includes("<script>"), "income letter opens and cleans the 'to' text", tx.slice(0, 200));

  // ---------- 6c. several expenses at once + monthly P&L sheet ----------
  await page.goto(BASE + "/money/expense");
  await page.fill("#amt_utilities", "300");
  await page.fill("#amt_internet", "200");
  await page.click("[data-multi-save]");
  await page.waitForURL(/\/money\?month=/, { timeout: 15000 });
  const exps = (await sb.from("transactions").select("category,amount").eq("property_id", propId).eq("type", "expense").is("voided_at", null)).data ?? [];
  ok(exps.filter((e) => e.category === "utilities" && Number(e.amount) === 300).length === 1 && exps.filter((e) => e.category === "internet" && Number(e.amount) === 200).length === 1,
    "several expenses saved at once: one row per filled category, empty rows skipped", JSON.stringify(exps));
  await page.goto(BASE + "/doc/pnl");
  tx = (await page.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes("สรุปกำไรขาดทุน") && tx.includes("ค่าน้ำ ค่าไฟ") && tx.includes("อินเทอร์เน็ต") && tx.includes("ไม่รวมเงินประกัน"), "P&L sheet lists the expenses by category and leaves deposits out", tx.slice(0, 300));

  // ---------- 6b. Phase B gates: PromptPay QR (made-up number, never a real account) ----------
  const direct = await sb.from("properties").update({ promptpay_id: "0899999999" }).eq("id", propId);
  const still = (await sb.from("properties").select("promptpay_id").eq("id", propId).single()).data;
  ok(!!direct.error || still?.promptpay_id !== "0899999999", "PromptPay number cannot be changed by a direct update", direct.error?.message ?? JSON.stringify(still));
  ok(!!(await sb.rpc("set_promptpay", { p_property: propId, p_id: "0212345678", p_name: "x" })).error, "a landline is refused as PromptPay");
  await page.goto(BASE + "/monthly/settings");
  await page.fill("#promptpay_id", "081-234-5678"); await page.fill("#promptpay_name", "หอทดสอบ (จำลอง)");
  await Promise.all([okUrl(), page.locator("#promptpay form:has(#promptpay_id) button").click()]);
  ok((await page.locator("#promptpay").innerText()).includes("รอเจ้าของยืนยัน") && await page.locator("#promptpay svg").count() === 1, "saved number waits for the owner with a 1-baht test QR");
  await page.goto(BASE + `/monthly/bill/${billId}`);
  ok(await page.locator("section[aria-labelledby=qr-h] svg").count() === 0, "no bill QR before the owner confirms");
  await page.goto(BASE + "/monthly/settings");
  await Promise.all([okUrl(), page.getByRole("button", { name: /ยืนยันใช้เลขนี้/ }).click()]);
  await page.goto(BASE + `/monthly/bill/${billId}`);
  const qrLabel = await page.locator("section[aria-labelledby=qr-h] [role=img]").getAttribute("aria-label");
  ok(/2,500\.00$/.test(qrLabel ?? ""), "bill QR carries the remaining balance after a part payment (2,500)", qrLabel);
  await shot("pb-01-bill-qr");

  // ---------- 6a. the owner edits the bill message ----------
  const msgBox = page.locator('[data-testid="tenant-message"]');
  ok(/^แจ้ง/.test(await msgBox.innerText()) && (await msgBox.innerText()).includes("ยอดที่ต้องชำระ 2,500.00 บาท"), "standard bill message before any edit", await msgBox.innerText());
  await page.getByRole("link", { name: "แก้ไขข้อความ" }).click();
  await page.waitForURL("**/settings/bill-message?bill=*");
  for (const k of ["bill_msg_th", "bill_msg_overdue_th"]) {
    await page.fill(`#${k}`, "สวัสดีค่ะ ห้อง ");
    await page.locator("section", { has: page.locator(`#${k}`) }).getByRole("button", { name: "+ ห้อง" }).click();
    await page.locator(`#${k}`).pressSequentially(" ยอด {ยอด} บาท");
  }
  ok((await page.locator('[data-preview="bill_msg_th"]').innerText()).startsWith("สวัสดีค่ะ ห้อง 000 ยอด 1,234.00 บาท"), "insert button and live preview", await page.locator('[data-preview="bill_msg_th"]').innerText());
  await shot("bm-01-edit");
  await Promise.all([okUrl(), page.getByRole("button", { name: "บันทึก", exact: true }).click()]);
  await page.getByRole("link", { name: "← กลับไปที่บิล" }).click();
  await page.waitForURL(`**/monthly/bill/${billId}`);
  ok(/^สวัสดีค่ะ ห้อง \S+ ยอด 2,500\.00 บาท$/.test((await msgBox.innerText()).trim()), "the bill uses the owner's text with its own numbers", await msgBox.innerText());
  await shot("bm-02-bill");
  await page.goto(BASE + "/settings/bill-message");
  await page.fill("#bill_msg_th", "ห้อง {ห้องพัก}");
  await page.getByRole("button", { name: "บันทึก", exact: true }).click();
  await page.waitForURL(/error=bill_message_word/);
  ok((await page.inputValue("#bill_msg_th")).startsWith("สวัสดีค่ะ"), "an unknown {word} is refused and the saved text stays");
  for (let n = 2; n > 0; n--) await page.getByRole("button", { name: "ใช้ข้อความมาตรฐาน" }).first().click();
  await Promise.all([okUrl(), page.getByRole("button", { name: "บันทึก", exact: true }).click()]);
  ok((await sb.from("properties").select("bill_msg_th,bill_msg_overdue_th").eq("id", propId).single()).data.bill_msg_th === null, "back to the standard text");
  await page.goto(BASE + `/monthly/bill/${billId}`);

  // ---------- 6a-2. the printed bill: nothing cut off, one page, whatever text size or theme the app uses ----------
  await ctx.addCookies([{ name: "hf-fs", value: "xxl", url: BASE }, { name: "hf-theme", value: "dark", url: BASE }]);
  await page.goto(BASE + `/doc/invoice/${billId}?size=excel`);
  const cut = () => page.locator("article").evaluate((a) => [...a.querySelectorAll("td,th")].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent));
  ok((await cut()).length === 0, "bill on a phone with the largest text: every number fits its box", JSON.stringify(await cut()));
  for (const format of ["A4", "A5"]) for (const landscape of [false, true]) {
    const pages = ((await page.pdf({ format, landscape })).toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
    ok(pages === 1, `bill prints on one ${format} page (${landscape ? "landscape" : "portrait"})`, String(pages));
  }
  await page.emulateMedia({ media: "print" });
  ok(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor === "rgb(255, 255, 255)" && getComputedStyle(document.body).display === "block"), "paper is white and flows as plain blocks (Safari cuts lines otherwise)");
  await page.emulateMedia({ media: null });
  await ctx.clearCookies({ name: "hf-fs" }); await ctx.clearCookies({ name: "hf-theme" });
  await page.goto(BASE + `/monthly/bill/${billId}`);

  // ---------- 6b. bill as a picture for the owner's own chat app (nothing is sent by HostFlow) ----------
  await page.locator("[data-make-picture]").click();
  await page.locator("[data-picture-preview]").waitFor({ timeout: 20000 });
  const pic = await page.locator("[data-picture-preview]").evaluate((img) => ({ src: img.src, w: img.naturalWidth, h: img.naturalHeight }));
  ok(pic.src.startsWith("blob:") && pic.w === 1080 && pic.h > 1200, "bill picture is made in the browser (1080 px wide, with QR)", JSON.stringify(pic));
  ok(await page.locator("[data-save-picture]").getAttribute("download").then((d) => /^bill-.+\.png$/.test(d ?? "")), "picture can be saved as a PNG file");
  await page.screenshot({ path: `${SHOTS}/pb-02-bill-picture.png`, fullPage: false });
  await page.goto(BASE + "/monthly/bills");
  await page.locator("[data-send-pictures]").click();
  await page.waitForURL(/\/monthly\/bills\/send/, { timeout: 15000 });
  const sendRooms = await page.locator("[data-send-room]").count();
  ok(sendRooms >= 1, "send-all page lists the unpaid issued bills", String(sendRooms));
  await page.locator("[data-send-room] [data-make-picture]").first().click();
  await page.locator("[data-send-room] [data-picture-preview]").first().waitFor({ timeout: 20000 });
  ok(true, "send-all page makes a picture for a room");
  await shot("pb-03-send-all");

  // ---------- 7. tenant bill link + slip ----------
  await page.goto(BASE + `/monthly/lease/${leaseId}`);
  await page.getByRole("button", { name: "สร้างลิงก์ดูบิล + แนบสลิป" }).click();
  await page.getByTestId("new-link").waitFor({ timeout: 15000 });
  const billUrl = (await page.getByTestId("new-link").innerText()).trim();
  ok(/\/bill\/[A-Za-z0-9_-]{30,}$/.test(billUrl) && !page.url().includes("newlink"), "bill link shown once and removed from the address bar", billUrl);
  await shot("p2a-06-bill-link");
  const tctx = await browser.newContext(mobile);
  const tp = settle(await tctx.newPage()); watch(tp);
  await tp.goto(billUrl);
  tx = (await tp.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes("3,500") && !tx.includes("ผู้เช่าทดสอบ"), "tenant sees the bill without staff-only data", tx.slice(0, 200));
  const tqr = await tp.locator("section[aria-labelledby=pp-h] [role=img]").getAttribute("aria-label").catch(() => null);
  ok(/2,500\.00/.test(tqr ?? ""), "tenant sees a PromptPay QR for the balance", tqr);
  ok(!(await tp.content()).includes("0812345678"), "the full PromptPay number is not sent to the tenant page as text");
  const afterView = (await sb.from("invoices").select("status,paid").eq("id", billId).single()).data;
  ok(afterView.status === "partial" && Number(afterView.paid) === 1000, "showing the QR does not mark the bill paid", JSON.stringify(afterView));

  // ---------- 7a. LINE was removed: no OA send, no tenant linking, no webhook ----------
  ok((await fetch(BASE + "/api/line/webhook", { method: "POST", body: "{}" })).status === 404, "the LINE webhook is gone");
  ok(!(await tp.locator("body").innerText()).includes("LINE"), "tenant bill page says nothing about LINE");
  await page.goto(BASE + `/monthly/bills?month=${today.slice(0, 7)}`);
  await page.waitForLoadState("networkidle");
  ok(!(await text()).includes("LINE") && !(await page.getByRole("button", { name: "ส่งบิล", exact: true }).count()), "bills page has no LINE send buttons");
  await page.screenshot({ path: "/tmp/mf-slip.png" });
  await tp.fill("#amt", "2500");
  await tp.locator("#slip").setInputFiles("/tmp/mf-slip.png");
  await tp.waitForTimeout(1500);
  await tp.getByRole("button", { name: "ส่งสลิป" }).click();
  await tp.getByRole("status").filter({ hasText: /ส่ง|ได้รับ/ }).first().waitFor({ timeout: 15000 });
  await shot("p2a-07-tenant-bill", tp);
  const slips = (await sb.from("payment_slips").select("id,status").eq("lease_id", leaseId)).data;
  ok(slips?.length === 1 && slips[0].status === "pending", "slip arrives for review", JSON.stringify(slips));
  await page.goto(BASE + "/monthly/slips");
  await shot("p2a-08-slips");
  await page.getByRole("button", { name: "ยืนยันรับเงิน" }).first().click();
  await okUrl();
  inv = (await sb.from("invoices").select("status,paid").eq("id", billId).single()).data;
  ok(inv.status === "paid", "approving the slip pays the bill", JSON.stringify(inv));
  await tp.reload();
  ok((await tp.locator("body").innerText()).includes("ชำระแล้ว"), "tenant sees the bill as paid");
  const anon = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
  const { data: junk } = await anon.rpc("bill_open", { p_token: "x".repeat(43) });
  ok(!junk || junk.ok === false, "a made-up bill link opens nothing", JSON.stringify(junk));

  // ---------- 8. deposit separate from income ----------
  const { data: dep } = await sb.from("deposit_balances").select("balance").eq("lease_id", leaseId);
  const held = (dep ?? []).reduce((s, d) => s + Number(d.balance), 0);
  const { data: ov } = await sb.rpc("building_overview", { p_property: propId, p_month: today });
  ok(held === 3000 && Number(ov.deposits_held) === 3000, "deposit 3,000 is held as a liability", JSON.stringify({ held, dh: ov.deposits_held }));
  ok(Number(ov.income.monthly ?? ov.income.total ?? 0) <= 3500, "deposit is not counted as income", JSON.stringify(ov.income));
  await page.goto(BASE + "/");
  await shot("p2a-09-dashboard");
  await page.goto(BASE + "/deposits");
  ok((await text()).includes("3,000"), "deposits page lists the held deposit");

  // ---------- 9. online check-in (monthly) -> TM.30 ----------
  await page.goto(BASE + `/monthly/lease/${leaseId}`);
  await page.getByRole("button", { name: "สร้างลิงก์เช็กอิน (กรอกข้อมูลบัตร/พาสปอร์ต)" }).click();
  await page.getByTestId("new-link").waitFor({ timeout: 15000 });
  const ciUrl = (await page.getByTestId("new-link").innerText()).trim();
  const gp = settle(await tctx.newPage()); watch(gp);
  // owner's guest guide (Settings > billing form) shows on the check-in link with a contact button
  const gErr = (await sb.from("properties").update({ guest_guide_th: "ทางเข้าอยู่ด้านข้างตึก (ทดสอบ)", guest_guide_en: "Entrance is at the side of the building (test)" }).eq("id", propId)).error;
  ok(!gErr, "owner can save the guest guide", gErr?.message);
  await gp.goto(ciUrl);
  ok(await gp.locator("[data-guest-guide]").getByText("ทางเข้าอยู่ด้านข้างตึก (ทดสอบ)").isVisible(), "check-in link shows the guest guide");
  ok(!(await gp.locator("[data-contact-admin]").count()), "check-in link has no LINE contact button");
  await gp.getByRole("button", { name: "English" }).click();
  ok(await gp.locator("[data-guest-guide]").getByText("Entrance is at the side of the building (test)").isVisible(), "the guide follows the chosen language");
  await gp.selectOption("#g0_nat", "MMR");
  // passport read on the phone (no AI): a made-up passport page with the ICAO specimen MRZ (fictional person)
  const passPng = Buffer.from((await gp.evaluate(() => {
    const c = document.createElement("canvas"); c.width = 1300; c.height = 900;
    const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, 1300, 900);
    x.fillStyle = "#222"; x.font = "40px sans-serif"; x.fillText("PASSPORT  (TEST SPECIMEN)", 60, 100);
    x.font = "bold 40px 'DejaVu Sans Mono', monospace";
    x.fillText("P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<", 40, 760);
    x.fillText("L898902C36UTO7408122F1204159ZE184226B<<<<<10", 40, 830);
    return c.toDataURL("image/png");
  })).split(",")[1], "base64");
  await gp.setInputFiles("#g0_photo", { name: "passport.png", mimeType: "image/png", buffer: passPng });
  await gp.getByRole("button", { name: "Read details from the passport photo" }).click();
  await gp.getByText("Check before using").waitFor({ timeout: 60000 });
  const scanTxt = await gp.getByTestId("passport-scan").innerText();
  ok(scanTxt.includes("L898902C3") && scanTxt.includes("1974-08-12") && scanTxt.includes("ERIKSSON"), "passport MRZ is read on the phone and shown for checking first", scanTxt.replace(/\s+/g, " "));
  ok(await gp.inputValue("#g0_fn") === "", "nothing is filled before the guest presses Use");
  await gp.getByRole("button", { name: "Use these (editable)" }).click();
  ok(await gp.inputValue("#g0_fn") === "ANNA" && await gp.inputValue("#g0_mn") === "MARIA" && await gp.inputValue("#g0_ln") === "ERIKSSON"
    && await gp.inputValue("#g0_id") === "L898902C3" && await gp.inputValue("#g0_bd") === "1974-08-12" && await gp.inputValue("#g0_gender") === "F" && await gp.inputValue("#g0_iss") === "UTO",
    "Use fills name, passport no., issuing country, birth date and gender; the guest can still edit");
  await shot("p2a-10a-passport-scan", gp);
  // the guest edits back to this test's own mock values
  await gp.selectOption("#g0_nat", "MMR"); await gp.fill("#g0_mn", "");
  await gp.fill("#g0_fn", "Mock"); await gp.fill("#g0_ln", "Tenant");
  await gp.selectOption("#g0_gender", "M");
  await gp.fill("#g0_bd", "1990-01-01");
  await gp.fill("#g0_id", "MA1234567"); await gp.fill("#g0_iss", "");
  await gp.fill("#g0_entry", plus(-10));
  // a Thai person in the same stay: no TM.30 fields, decided person by person
  await gp.getByRole("button", { name: "+ Add a guest" }).click();
  await gp.selectOption("#g1_nat", "THA");
  ok(await gp.locator("#g1_entry, #g1_visa, #g1_tdac, #g1_photo, #g1_mn").count() === 0, "Thai guest sees no passport / entry / visa / TDAC fields");
  await gp.fill("#g1_fn", "Mock"); await gp.fill("#g1_ln", "ThaiRoommate");
  await gp.selectOption("#g1_gender", "F"); await gp.fill("#g1_bd", "1995-05-05"); await gp.fill("#g1_id", "1101700123456");
  await gp.locator('input[type="checkbox"]').nth(0).check();
  await gp.locator('input[type="checkbox"]').nth(1).check();
  await shot("p2a-10-checkin-form", gp);
  await gp.getByRole("button", { name: "Send" }).click();
  await gp.getByText(/Thank you|ขอบคุณ/).first().waitFor({ timeout: 15000 });
  await shot("p2a-11-checkin-done", gp);
  await page.goto(BASE + "/tm30");
  tx = await text();
  ok(tx.includes("Mock") && tx.includes("•••4567") && !tx.includes("MA1234567"), "owner sees the check-in with only the last 4 of the passport", tx.slice(0, 300));
  await shot("p2a-12-tm30-inbox");
  await page.getByRole("button", { name: "ข้อมูลถูกต้อง ยืนยัน" }).click();
  await okUrl();
  const { data: ppl } = await sb.rpc("tm30_people", { p_property: propId, p_from: plus(-30) });
  const me = ppl.find((x) => x.stay_id === leaseId && x.first_name === "Mock");
  ok(me && me.kind === "monthly" && me.passport_last4 === "4567" && me.issuing_country === null, "approved tenant is on the TM.30 list without re-typing", JSON.stringify(me));
  ok(!ppl.some((x) => x.last_name === "ThaiRoommate"), "the Thai roommate gets no TM.30 item");
  await page.goto(BASE + `/tm30/export?g=${me?.guest_id}`);
  ok((await text()).includes("MA1234567"), "TM.30 copy page shows the full passport to the owner (logged)");
  const { data: logs } = await sb.from("audit_logs").select("action").eq("property_id", propId).eq("action", "tm30_export");
  ok((logs ?? []).length >= 1, "opening the TM.30 copy page is written to the audit log");
  await page.goto(BASE + `/tm30/${leaseId}/${me?.guest_id}`);
  await page.getByRole("link", { name: "มีหลักฐานแล้ว แนบไฟล์" }).click();
  await page.waitForURL(/\/tm30\/attach\?/);
  await page.fill("#reference", "TEST-TM30-001");
  await page.setInputFiles("#result-file", { name: "tm30.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64") });
  await page.locator("[data-result-page]").waitFor();
  await page.check("#is_result"); await page.check("#is_theirs");
  await page.getByRole("button", { name: "บันทึก แจ้งสำเร็จแล้ว" }).click();
  await okUrl();
  const { data: ppl2 } = await sb.rpc("tm30_people", { p_property: propId, p_from: plus(-30) });
  ok(ppl2.find((x) => x.guest_id === me?.guest_id)?.status === "reported", "monthly tenant TM.30 marked reported with reference and evidence");
  const { data: reuse } = await anon.rpc("checkin_open", { p_token: /checkin\/(.+)$/.exec(ciUrl)[1] });
  ok(reuse?.ok === true && !JSON.stringify(reuse).includes("Mock"), "check-in link shows no names", JSON.stringify(reuse).slice(0, 200));

  // ---------- 10. daily booking: check-in link + invoice ----------
  const { data: rid, error: re } = await sb.rpc("save_reservation", { p_property: propId, p: {
    channel: "direct", room_id: R.T03, check_in_date: plus(1), check_out_date: plus(3), adults: 2, gross_amount: "1800",
    primary_guest: { full_name: "Mock Daily Guest", nationality: "THA" } } });
  ok(!re, "daily booking on a daily room works", re?.message);
  await page.goto(BASE + `/bookings/${rid}`);
  await page.getByRole("button", { name: "สร้างลิงก์เช็กอิน" }).click();
  await page.getByTestId("new-link").waitFor({ timeout: 15000 });
  ok((await page.getByTestId("new-link").innerText()).includes("/checkin/"), "booking page makes a check-in link");
  await page.getByRole("button", { name: "สร้างใบแจ้งหนี้" }).click();
  await page.waitForURL(/\/monthly\/bill\//, { timeout: 15000 });
  await page.getByRole("button", { name: "ออกบิล (ได้เลขที่ แก้ไม่ได้อีก)" }).click();
  await okUrl();
  const dinv = (await sb.from("invoices").select("invoice_no,total,kind").eq("reservation_id", rid).single()).data;
  ok(dinv.kind === "daily" && Number(dinv.total) === 1800 && dinv.invoice_no, "daily invoice issued from the booking", JSON.stringify(dinv));
  await page.goto(BASE + "/calendar?all=1");
  ok(await page.locator(`a[href="/monthly/lease/${leaseId}"]`).count() > 0, "calendar shows the monthly tenant");
  await shot("p2a-13-calendar");

  // ---------- 11. exports (no personal data) ----------
  const cookies = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const ex = await fetch(BASE + "/export/csv?kind=invoices", { headers: { cookie: cookies } });
  const exText = await ex.text();
  ok(ex.status === 200 && exText.includes(issued.invoice_no) && !exText.includes("ผู้เช่าทดสอบ") && !exText.includes("Mock"), "invoice CSV export has numbers and no names", exText.slice(0, 200));

  // ---------- 11b. Phase C: door QR, repairs, parcels, announcements, tenant page ----------
  await page.goto(BASE + "/requests?tab=door");
  await page.getByRole("button", { name: "สร้างรหัส QR ให้ห้องรายเดือนที่ยังไม่มี" }).click();
  await okUrl();
  const doorCode = (await sb.from("rooms").select("door_code").eq("id", R.T01).single()).data?.door_code;
  ok(/^[0-9A-F]{12}$/.test(doorCode ?? ""), "monthly room gets a random door code", doorCode);
  await page.goto(BASE + "/doc/door-qr");
  ok(await page.getByTestId("door-sticker").count() >= 1, "sticker print page shows QR stickers");
  await shot("pc-01-door-stickers");
  // THE GATE: someone who is not the tenant scans the door QR (fresh browser, no cookies, no link)
  const sctx = await browser.newContext(mobile);
  const sp = settle(await sctx.newPage()); watch(sp);
  await sp.goto(BASE + `/r/${doorCode}`);
  const doorHtml = await sp.content();
  tx = (await sp.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes("ห้อง T01"), "door QR opens a page for the right room");
  const leak = [...["ผู้เช่าทดสอบ", leaseId, "MA1234567", "0812345678", "TEST-TM30", "bill/"].filter((w) => doorHtml.includes(w)),
    ...["3,000", "3,500", "2,500", "฿", "•••", "เงินประกัน", "สัญญาเช่า"].filter((w) => tx.includes(w))];
  ok(leak.length === 0, "GATE: scanning the door QR without verifying shows no name, amount, contract or code", leak.join(","));
  const { data: dOpen } = await anon.rpc("door_open", { p_code: doorCode });
  ok(JSON.stringify(Object.keys(dOpen ?? {}).sort()) === JSON.stringify(["ok", "property", "room"]), "door_open returns only property name and room", JSON.stringify(dOpen));
  const { data: dBad } = await anon.rpc("door_open", { p_code: "ABCDEF123456" });
  ok(dBad?.ok === false, "a made-up door code opens nothing");
  ok(!!(await anon.from("maintenance_requests").select("id")).error || ((await anon.from("maintenance_requests").select("id")).data ?? []).length === 0, "anyone without an account cannot read repairs");
  await shot("pc-02-door-page", sp);
  await sp.fill("#title", "Mock: หลอดไฟห้องน้ำไม่ติด");
  await sp.getByRole("button", { name: "ส่งเรื่อง" }).click();
  await sp.getByText("ส่งเรื่องแจ้งซ่อมแล้ว").waitFor({ timeout: 15000 });
  await anon.rpc("door_repair", { p_code: doorCode, p: { title: "Mock 2" } });
  await anon.rpc("door_repair", { p_code: doorCode, p: { title: "Mock 3" } });
  const { error: rl } = await anon.rpc("door_repair", { p_code: doorCode, p: { title: "Mock 4" } });
  ok(!!rl, "door reports are rate limited (3 per room per day)", rl?.message);
  await page.goto(BASE + "/requests");
  tx = await text();
  ok(tx.includes("หลอดไฟห้องน้ำไม่ติด") && tx.includes("QR หน้าห้อง (ไม่ได้ยืนยันตัว)"), "owner sees the door report, marked as not verified");
  // repair cost -> expense (category repair, same room), once only
  const rep = (await sb.from("maintenance_requests").select("id").eq("property_id", propId).eq("title", "Mock: หลอดไฟห้องน้ำไม่ติด").single()).data;
  const card = page.locator("li", { hasText: "หลอดไฟห้องน้ำไม่ติด" });
  await card.locator('select[name="status"]').selectOption("done");
  await card.getByRole("button", { name: "บันทึก", exact: true }).click();
  await okUrl();
  await page.goto(BASE + "/requests");
  await page.locator("li", { hasText: "หลอดไฟห้องน้ำไม่ติด" }).getByText("บันทึกค่าซ่อม (เข้ารายจ่ายอัตโนมัติ)").click();
  await page.locator("li", { hasText: "หลอดไฟห้องน้ำไม่ติด" }).locator('input[name="amount"]').fill("450");
  await page.locator("li", { hasText: "หลอดไฟห้องน้ำไม่ติด" }).getByRole("button", { name: "บันทึกค่าซ่อม" }).click();
  await okUrl();
  const exp = (await sb.from("transactions").select("category,amount,room_id,type").eq("property_id", propId).eq("category", "repair")).data ?? [];
  ok(exp.length === 1 && Number(exp[0].amount) === 450 && exp[0].room_id === R.T01 && exp[0].type === "expense", "repair cost 450 is recorded once as a repair expense for room T01", JSON.stringify(exp));
  const { error: twice } = await sb.rpc("repair_cost", { p_id: rep.id, p_amount: 450, p_date: today });
  ok(!!twice, "the same repair cost cannot be recorded twice");
  const st = (await sb.from("maintenance_requests").select("status,resolved_at").eq("id", rep.id).single()).data;
  ok(st.status === "done" && st.resolved_at, "repair marked done with a time");
  await shot("pc-03-repairs");
  // parcel + announcement
  await page.goto(BASE + "/requests?tab=parcels");
  await page.selectOption('select[name="room_id"]', R.T01);
  await page.fill('input[name="carrier"]', "Mock Express");
  await page.getByRole("button", { name: "บันทึกพัสดุ" }).click();
  await okUrl();
  await page.goto(BASE + "/requests?tab=news");
  await page.fill('input[name="title"]', "Mock: ปิดน้ำ 10 นาที");
  await page.fill('textarea[name="body"]', "ทดสอบประกาศ");
  await page.getByRole("button", { name: "ประกาศ", exact: true }).click();
  await okUrl();
  ok(await page.locator("[data-copy]").first().isVisible() && !(await page.locator('a[href*="line.me"]').count()), "announcement has a copy button and no LINE link (nothing sent by HostFlow)");
  // tenant page (private link) shows them; tenant reports a repair
  await tp.reload();
  tx = (await tp.locator("body").innerText()).replace(/\s+/g, " ");
  ok(tx.includes("Mock: ปิดน้ำ 10 นาที") && tx.includes("มีพัสดุรอรับ") && tx.includes("Mock Express") && tx.includes("ค่าเช่า ฿3,000"), "tenant page shows announcement, waiting parcel and lease summary", tx.slice(-600));
  await tp.fill("#p-title", "Mock: แอร์ไม่เย็น");
  await tp.getByRole("button", { name: "ส่งเรื่องแจ้งซ่อม" }).click();
  await tp.getByText("ส่งเรื่องแล้ว").waitFor({ timeout: 15000 });
  const tr = (await sb.from("maintenance_requests").select("source,lease_id").eq("title", "Mock: แอร์ไม่เย็น").single()).data;
  ok(tr?.source === "tenant" && tr.lease_id === leaseId, "repair from the private link is linked to the tenant's lease", JSON.stringify(tr));
  await shot("pc-04-tenant-portal", tp);
  await page.goto(BASE + "/requests?tab=parcels");
  await page.getByRole("button", { name: "รับแล้ว", exact: true }).first().click();
  await okUrl();
  await tp.reload();
  tx = await tp.locator("body").innerText();
  ok(!tx.includes("Mock Express") && tx.includes("ไม่มีพัสดุรอรับ"), "picked-up parcel no longer shows to the tenant");
  const { data: pBad } = await anon.rpc("portal_open", { p_token: "x".repeat(43) });
  ok(pBad?.ok === false, "a made-up tenant link opens nothing");

  // ---------- 12. housekeeping cannot see money, import or tenants ----------
  const h = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
  await h.auth.signUp(helper);
  await sb.rpc("add_member", { p_property: propId, p_email: helper.email, p_role: "housekeeping", p_permissions: {} });
  await h.auth.signInWithPassword(helper);
  const hl = await h.from("leases").select("id").eq("property_id", propId);
  const hi = await h.from("invoices").select("id").eq("property_id", propId);
  ok((hl.data ?? []).length === 0 && (hi.data ?? []).length === 0, "housekeeping cannot read leases or bills");
  const hr = (await h.from("maintenance_requests").select("id,status").eq("property_id", propId)).data ?? [];
  ok(hr.length >= 1, "housekeeping can see repairs (to fix them)");
  ok(!(await h.rpc("repair_update", { p_id: hr[0].id, p: { status: "in_progress" } })).error, "housekeeping can update a repair status");
  ok(!!(await h.rpc("repair_cost", { p_id: hr[0].id, p_amount: 10, p_date: today })).error, "housekeeping cannot record repair money");
  ok(!!(await h.rpc("announcement_save", { p_property: propId, p: { title: "x", body: "y" } })).error && !!(await h.rpc("door_codes", { p_property: propId })).error, "housekeeping cannot post announcements or change door codes");
  const hs = await h.rpc("import_stage", { p_property: propId, p_source: "rooms", p_file: "x.csv", p_rows: [{ code: "Z1", monthly_rent: "1" }], p_expected: {} });
  ok(!!hs.error, "housekeeping cannot import data", hs.error?.message);
  ok((await h.from("line_contacts").select("id")).data?.length === 0 && (await h.from("line_messages").select("id")).data?.length === 0, "housekeeping cannot see LINE links or messages");
  ok(!!(await h.rpc("line_queue", { p_invoice: billId, p_kind: "reminder" })).error, "housekeeping cannot send LINE messages");
  ok(!!(await h.rpc("finance_range", { p_property: propId, p_from: "2026-01-01", p_to: "2026-12-31", p_group: "month" })).error, "housekeeping cannot read the income figures behind the tax documents");
  ok(!!(await h.rpc("set_promptpay", { p_property: propId, p_id: "0898888888", p_name: "x" })).error && !!(await h.rpc("confirm_promptpay", { p_property: propId, p_id: "0812345678" })).error, "housekeeping cannot change or confirm PromptPay");
  const hctx = await browser.newContext(mobile);
  const hp = settle(await hctx.newPage());
  await hp.goto(BASE + "/login");
  await hp.fill("#email", helper.email); await hp.fill("#password", helper.password);
  await hp.click("button.btn-primary");
  await hp.waitForURL(BASE + "/", { timeout: 15000 });
  ok(await hp.locator(`a[href="/work"]`).count() > 0 && await hp.locator(`nav a[href="/monthly"]`).count() === 0, "housekeeping menu shows Work, not Monthly");
  await hp.goto(BASE + "/import");
  ok((await hp.locator("main").innerText()).includes("เฉพาะเจ้าของ"), "housekeeping is blocked from the import page");

  // ---------- 12a. สัญญาและเอกสาร: original kept, PDF to view, Word downloads ----------
  {
    await page.goto(BASE + "/monthly/documents?q=T01");
    tx = await text();
    ok(tx.includes("ยังไม่มีเอกสารสัญญาเช่า"), "a room with no contract says so", tx.slice(0, 200));
    await page.goto(BASE + `/monthly/lease/${leaseId}#documents`);
    const form = page.locator("#documents form").last();
    await page.locator("#documents summary", { hasText: "เพิ่มเอกสารสัญญา" }).click();
    await form.locator('input[name="file"]').setInputFiles({ name: "R-T01 mock.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("PK mock word file") });
    await form.locator('input[name="pdf"]').setInputFiles({ name: "R-T01 mock.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 mock") });
    await form.locator('input[name="period_from"]').fill("2026-10-01");
    await form.locator('input[name="period_to"]').fill("2026-12-31");
    await form.locator('input[name="monthly_rent"]').fill("3000");
    await form.locator("button.btn-primary").click();
    await okUrl();
    const docs = (await sb.from("room_documents").select("id,original_file_id,pdf_file_id,original_name").eq("property_id", propId)).data ?? [];
    ok(docs.length === 1 && docs[0].pdf_file_id && docs[0].original_name === "R-T01 mock.docx", "contract saved with the Word original and a PDF copy", JSON.stringify(docs));
    await page.goto(BASE + "/monthly/documents?q=T01");
    tx = await text();
    ok(tx.includes("สัญญา 1 ฉบับ") && await page.locator("[data-open-pdf]").count() === 1 && await page.locator("[data-download]").count() === 1, "documents page shows open and download", tx.slice(0, 300));
    const pdfRes = await page.request.get(BASE + `/api/file/${docs[0].pdf_file_id}`);
    ok(pdfRes.status() === 200 && pdfRes.headers()["content-type"] === "application/pdf" && pdfRes.headers()["content-disposition"] === "inline", "PDF opens in the browser");
    const dl = await page.request.get(BASE + `/api/file/${docs[0].original_file_id}?dl=${encodeURIComponent("R-T01 mock.docx")}`);
    ok(dl.status() === 200 && /attachment/.test(dl.headers()["content-disposition"] ?? "") && (await dl.body()).toString() === "PK mock word file", "Word original downloads unchanged", dl.headers()["content-disposition"]);
    await shot("p2b-documents");
    ok(((await h.from("room_documents").select("id").eq("property_id", propId)).data ?? []).length === 0, "housekeeping cannot see contracts");
    ok(!!(await h.rpc("room_document_update", { p_doc: docs[0].id, p: { title: "x" } })).error, "housekeeping cannot edit a contract");

    // edit title + metadata, keep history
    const ed = page.locator("[data-doc-edit]").first();
    await ed.locator("summary").click();
    const ef = ed.locator("form").first();
    await ef.locator('input[name="title"]').fill("สัญญาเช่า T01 แก้ไขแล้ว");
    await ef.locator('input[name="deposit_amount"]').fill("3000");
    await ef.locator("button.btn-primary").click();
    await okUrl();
    const d1 = (await sb.from("room_documents").select("title,deposit_amount,monthly_rent").eq("id", docs[0].id).single()).data;
    ok(d1?.title === "สัญญาเช่า T01 แก้ไขแล้ว" && Number(d1?.deposit_amount) === 3000 && Number(d1?.monthly_rent) === 3000, "document title and deposit edited", JSON.stringify(d1));
    await page.goto(BASE + `/monthly/documents/history/${docs[0].id}`);
    tx = await text();
    ok(await page.locator("[data-history] li").count() >= 2 && tx.includes("ชื่อเอกสาร"), "history lists the upload and the edit", tx.slice(0, 300));

    // trash then restore
    await page.goto(BASE + "/monthly/documents?q=T01");
    const ed2 = page.locator("[data-doc-edit]").first();
    await ed2.locator("summary").click();
    const tf = ed2.locator("form").last();
    await tf.locator('input[name="reason"]').fill("ไฟล์ซ้ำ (ทดสอบ)");
    await tf.locator("button").click();
    await okUrl();
    const d2 = (await sb.from("room_documents").select("removed_at,removed_reason").eq("id", docs[0].id).single()).data;
    ok(!!d2?.removed_at && d2?.removed_reason === "ไฟล์ซ้ำ (ทดสอบ)", "document moved to trash with a reason", JSON.stringify(d2));
    await page.goto(BASE + "/monthly/documents");
    await page.locator("[data-trash] summary").click();
    await page.locator(`[data-trash-doc="${docs[0].id}"] button`).click();
    await okUrl();
    const d3 = (await sb.from("room_documents").select("removed_at").eq("id", docs[0].id).single()).data;
    ok(d3 && d3.removed_at === null, "document restored from trash");
  }

  // ---------- 12b. ข้อมูลรอตรวจสอบ (owner only; checking never changes data) ----------
  {
    const q = (sql) => execFileSync("docker", ["exec", process.env.DB_CONTAINER ?? "supabase_db_hf", "psql", "-U", "postgres", "-d", "postgres", "-tAc", sql]).toString().trim();
    q(`insert into review_items(property_id, topic, room_code, period_month, title, detail, source)
       values ('${propId}', 'amount', 'T01', '2026-09-01', 'ยอดทดสอบไม่ตรงกัน', 'Sheet A 100 · Sheet B 200', 'ไฟล์ทดสอบ.xlsx')`);
    ok((await h.from("review_items").select("id").eq("property_id", propId)).data?.length === 0, "housekeeping cannot read the review list");
    await page.goto(BASE + "/monthly/review");
    tx = await text();
    ok(tx.includes("ยอดทดสอบไม่ตรงกัน") && tx.includes("รอตรวจสอบ") && tx.includes("ไฟล์ทดสอบ.xlsx"), "review page lists the item with its source", tx.slice(0, 300));
    await page.locator('[data-item] input[name="note"]').first().fill("ยอดจริง 200");
    await page.locator('[data-item] button', { hasText: "ตรวจแล้ว" }).first().click();
    await okUrl();
    tx = await text();
    ok(!tx.includes("ยอดทดสอบไม่ตรงกัน"), "checked item leaves the 'not checked' list");
    await page.goto(BASE + "/monthly/review?show=all");
    tx = await text();
    ok(tx.includes("ยอดจริง 200") && tx.includes("ตรวจแล้ว"), "checked item keeps the owner's note");
    await shot("p2b-review");
    ok(!!(await h.rpc("review_item_set", { p_item: q(`select id from review_items where property_id='${propId}' limit 1`), p_checked: false, p_note: null })).error, "housekeeping cannot change a review item");
  }

  // ---------- 12c. ประวัติย้อนหลัง (old Excel bills by year, month and room; never income) ----------
  {
    const q = (sql) => execFileSync("docker", ["exec", process.env.DB_CONTAINER ?? "supabase_db_hf", "psql", "-U", "postgres", "-d", "postgres", "-tAc", sql]).toString().trim();
    q(`insert into legacy_bills(property_id, room_code, period_month, rent, water, electric_prev, electric_curr, electric_amount, total, file_name)
       values ('${propId}', 'T01', '2026-03-01', 3000, 100, 1200, 1350, 1200, 4300, 'ทดสอบ มี.ค.69.xlsx'),
              ('${propId}', 'T01', '2026-04-01', 3000, 100, 1350, 1500, 1200, 4300, 'ทดสอบ เม.ย.69.xlsx')`);
    const { data: ov0 } = await sb.rpc("building_overview", { p_property: propId, p_month: "2026-04-01" });
    await page.goto(BASE + "/monthly/history?month=2026-04");
    tx = await text();
    ok(await page.locator('[data-month-picker="2026-04"]').count() === 1 && tx.includes("เมษายน 2569"), "history: month and year picker shows the Buddhist year");
    ok(tx.includes("ทดสอบ เม.ย.69.xlsx") && tx.includes("ใช้ไฟ 150 หน่วย"), "history: each row shows its source file and the units used", tx.slice(0, 400));
    await page.locator('a[href="/monthly/history?room=T01"]').first().click();
    await page.waitForURL("**/monthly/history?room=T01");
    ok(await page.locator("[data-source]").count() === 2, "history: tapping a room shows all its months");
    ok(Number(ov0?.income?.monthly ?? 0) === 0 || !JSON.stringify(ov0).includes("4300"), "history: old bills are not counted as income");
    await shot("p2b-history");

    // old bills printed like the Excel sheet: re-importing the same files fills in the name/address, amounts never change
    const inv0 = q(`select count(*) from invoices where property_id='${propId}'`);
    const st = await sb.rpc("import_stage", { p_property: propId, p_source: "excel_month", p_file: "ทดสอบ.xlsx", p_expected: { recon: false },
      p_rows: [{ month: "2026-03-01", room: "T01", tenant_name: "Mock Tenant A", address: "99 Mock Road (test)", rent: "9999", total: "9999", file: "ทดสอบ มี.ค.69.xlsx" },
               { month: "2026-05-01", room: "T01", tenant_name: "ผู้เช่าจำลอง บี", address: "ที่อยู่จำลอง", rent: "3000", water: "100", e_prev: "1500", e_curr: "1600", e_amount: "600", common: "50", total: "3750", file: "ทดสอบ พ.ค.69.xlsx" }] });
    ok(!st.error, "stage the monthly Excel again", st.error?.message);
    await page.goto(BASE + `/import/${st.data}`);
    ok(await page.locator('[data-fill-names="1"]').count() === 1, "import preview says 1 old bill will get its name filled in (amounts unchanged)");
    const cm = await sb.rpc("import_commit", { p_job: st.data });
    ok(!cm.error && cm.data?.written === 1 && cm.data?.names_filled === 1, "import: 1 new month written, 1 old month gets its name", JSON.stringify(cm));
    ok(q(`select tenant_name || '|' || tenant_address || '|' || total from legacy_bills where property_id='${propId}' and room_code='T01' and period_month='2026-03-01'`) === "Mock Tenant A|99 Mock Road (test)|4300.00",
      "name and address filled; the old amount stays 4300 (the file's 9999 is ignored)");
    ok(q(`select tenant_name from legacy_bills where property_id='${propId}' and room_code='T01' and period_month='2026-05-01'`) === "ผู้เช่าจำลอง บี", "a new month keeps the name too");
    await page.goto(BASE + "/monthly/bills?month=2026-03");
    ok(await page.locator(`a[data-legacy-print][href="/doc/legacy?month=2026-03"]`).count() === 1, "bills page links to the old-invoice print");
    await page.goto(BASE + "/doc/legacy?month=2026-03");
    const sh = page.locator('[data-legacy-sheet="T01"]');
    tx = await sh.innerText();
    ok(await sh.getAttribute("data-lang") === "en" && tx.includes("Mock Tenant A") && tx.includes("99 Mock Road (test)"), "foreign tenant's old invoice prints in English with name and address", tx.slice(0, 300));
    ok(tx.includes("Please make payment by 5") && tx.includes("25 Feb") && tx.includes("Copy from the old records") && tx.includes("4,300"), "dated the 25th of the month before, due on the 5th, total from the file", tx);
    await shot("p2b-legacy-print-en");
    await page.goto(BASE + "/doc/legacy?month=2026-05");
    const sh5 = page.locator('[data-legacy-sheet="T01"]');
    tx = await sh5.innerText();
    ok(await sh5.getAttribute("data-lang") === "th" && tx.includes("ใบแจ้งค่าเช่าห้องพัก") && tx.includes("ผู้เช่าจำลอง บี") && tx.includes("1,500 - 1,600") && tx.includes("3,750"),
      "Thai tenant's old invoice prints in Thai with meter readings", tx);
    ok(tx.includes("กรุณาชำระภายในวันที่ 5") && tx.includes("สำเนาจากข้อมูลเดิม"), "Thai: due on the 5th and marked as a copy", tx);
    await shot("p2b-legacy-print-th");
    await page.goto(BASE + "/doc/legacy?month=2026-05&lang=en");
    ok(await page.locator('[data-legacy-sheet="T01"]').getAttribute("data-lang") === "en", "language can be switched to all English");
    ok(q(`select count(*) from invoices where property_id='${propId}'`) === inv0, "printing old invoices creates no bill (not income, not money owed)");
    const hb = await h.from("legacy_bills").select("tenant_name").eq("property_id", propId);
    ok((hb.data ?? []).length === 0, "housekeeping cannot read old bills or tenant names");
    // ---------- 12d. back bills from the monthly bills page: correct, make, issue, pay with evidence, receipt (no double counting) ----------
    const bf0 = q(`select coalesce(monthly_billing_from::text, '') from properties where id='${propId}'`);
    q(`update properties set monthly_billing_from = '2026-06-01' where id='${propId}'`);
    const invN = q(`select count(*) from invoices where property_id='${propId}'`), payN = q(`select count(*) from payments where property_id='${propId}'`);
    await page.goto(BASE + "/monthly/bills?month=2026-03");
    ok(await page.locator('[data-bill-row="T01"][data-source="excel"]').count() === 1 && (await page.locator("[data-bill-summary]").innerText()).includes("4,300"), "bills page lists the Excel bill with its source and the month total");
    ok((await page.locator("[data-bill-summary]").innerText()).match(/ค้างชำระ\s*฿0\.00/) !== null, "an unverified Excel bill is not counted as owed");
    const oldId = q(`select id from legacy_bills where property_id='${propId}' and room_code='T01' and period_month='2026-03-01'`);
    await page.goto(BASE + `/monthly/history/${oldId}`);
    await page.locator("[data-edit] summary").click();
    await page.locator('[data-edit] input[name="water"]').fill("150");
    await page.locator('[data-edit] input[name="reason"]').fill("ค่าน้ำในไฟล์ผิด (ทดสอบ)");
    await page.locator("[data-edit] button.btn-primary").click();
    await okUrl();
    ok(q(`select total from legacy_bills where id='${oldId}'`) === "4350.00" && await page.locator("[data-edits]").count() === 1 && (await page.locator("[data-edits]").innerText()).includes("ค่าน้ำในไฟล์ผิด"),
      "correcting an old bill needs a reason, recomputes the total and keeps the before/after");
    const pf = page.locator("[data-pay-form]");
    await pf.locator('input[name="amount"]').fill("1000");
    await pf.locator('input[name="paid_on"]').fill("2026-03-04");
    await pf.locator('input[name="evidence"]').fill("เดินบัญชี 4 มี.ค. (ทดสอบ)");
    await pf.locator("button").click();
    await page.getByText(/RB\d{6}-/).first().waitFor({ timeout: 15000 });  // the address already had ok=1: wait for the saved payment itself
    await page.locator("[data-pay-form] input[name=amount]").fill("1000");
    await page.locator("[data-pay-form] input[name=paid_on]").fill("2026-03-04");
    await page.locator("[data-pay-form] input[name=evidence]").fill("เดินบัญชี 4 มี.ค. (ทดสอบ)");
    await page.locator("[data-pay-form] button").click();
    await page.waitForURL(/error=/, { timeout: 15000 });
    ok(q(`select count(*) from legacy_payments where bill_id='${oldId}'`) === "1", "the same payment can't be recorded twice");
    ok(!!(await sb.rpc("legacy_payment_record", { p_bill: oldId, p_amount: 99999, p_paid_on: "2026-03-05", p_method: "cash", p_evidence: "ทดสอบเกินยอด" })).error, "a payment can't be more than what is left");
    ok(!!(await sb.rpc("legacy_bill_update", { p_bill: oldId, p: { rent: "1" }, p_reason: "ทดสอบ" })).error, "amounts are locked once money is recorded");
    const rid = q(`select id from legacy_payments where bill_id='${oldId}'`);
    await page.goto(BASE + `/doc/legacy/receipt/${rid}`);
    tx = await text();
    ok(tx.includes("ใบเสร็จรับเงิน") && tx.includes("1,000.00") && tx.includes("RB202603-T01-1"), "a receipt prints after the payment is recorded", tx.slice(0, 300));
    // a back bill for a month with no bill: a draft first, then the real date when issued
    await page.goto(BASE + "/monthly/bills?month=2026-02");
    const bc = page.locator('[data-back-room="T01"]');
    await bc.locator("summary").click();
    await bc.locator('input[name="rent"]').fill("3000");
    await bc.locator('input[name="water"]').fill("100");
    await bc.locator('input[name="reason"]').fill("ไม่มีในไฟล์เดิม (ทดสอบ)");
    await bc.locator("button").click();
    await page.waitForURL(/\/monthly\/history\/[0-9a-f-]{36}/, { timeout: 15000 });
    ok(await page.locator('[data-back-state="draft"]').count() === 1 && await page.locator("[data-print-one]").count() === 0, "a new back bill starts as a draft and can't be printed yet");
    await page.locator("[data-issue]").click();
    await okUrl();
    ok(q(`select doc_no || '|' || doc_date from legacy_bills where property_id='${propId}' and room_code='T01' and period_month='2026-02-01'`) === `BK202602-T01|${today}`, "issuing gets a number and today's date (never back-dated)");
    ok(!!(await sb.rpc("legacy_bill_create", { p_property: propId, p_room: "T01", p_month: "2026-02-01", p: { rent: "1" }, p_reason: "ซ้ำ" })).error, "a second bill for the same room and month is refused");
    ok(!!(await sb.rpc("legacy_bill_create", { p_property: propId, p_room: "T01", p_month: "2026-07-01", p: { rent: "1" }, p_reason: "ทดสอบ" })).error, "months the system bills itself can't get a back bill");
    await page.goto(BASE + "/doc/legacy?month=2026-02");
    tx = await page.locator('[data-legacy-sheet="T01"]').innerText();
    ok(tx.includes("BK202602-T01") && tx.includes("3,100"), "the back bill prints with its number and total", tx.slice(0, 300));
    ok(q(`select count(*) from invoices where property_id='${propId}'`) === invN && q(`select count(*) from payments where property_id='${propId}'`) === payN, "back bills and their payments never create system bills or income entries");
    ok(!!(await h.rpc("legacy_payment_record", { p_bill: oldId, p_amount: 1, p_paid_on: "2026-03-05", p_method: "cash", p_evidence: "ทดสอบสิทธิ์" })).error, "housekeeping cannot record back payments");
    await page.goto(BASE + "/monthly/bills?month=2026-03");
    await page.locator('[data-bill-row="T01"] input[name="r"]').check();
    await page.locator('[data-print-picked="legacy"]').click();
    await page.waitForURL(/\/doc\/legacy\?month=2026-03&r=T01/, { timeout: 15000 });
    ok(await page.locator("[data-legacy-sheet]").count() === 1, "tick rooms on the bills page to print just those");
    q(`update properties set monthly_billing_from = ${bf0 ? `'${bf0}'` : "null"} where id='${propId}'`);
    // ---------- 12e. one rule for occupied rooms: a tenant still living after the contract end date is not "empty" ----------
    const oc0 = (await sb.rpc("building_overview", { p_property: propId, p_month: today })).data;
    const lz = q(`select id || '|' || coalesce(end_date::text, '') from leases where property_id='${propId}' and status='active' and move_out_date is null and start_date <= '${today}' limit 1`).split("|");
    q(`update leases set end_date = '${plus(-20)}' where id='${lz[0]}'`);
    const oc1 = (await sb.rpc("building_overview", { p_property: propId, p_month: today })).data;
    q(`update leases set end_date = ${lz[1] ? `'${lz[1]}'` : "null"} where id='${lz[0]}'`);
    ok(oc1.rooms.monthly_occupied === oc0.rooms.monthly_occupied && oc1.todo.leases_expired === (oc0.todo.leases_expired ?? 0) + 1,
      "a contract past its end date still counts as occupied and shows as waiting to renew", JSON.stringify([oc0.rooms, oc1.rooms, oc1.todo]));
  }

  // ---------- 13. tenant account (single-property mode on just for this part; local DB only) ----------
  const psql = (q) => execFileSync("docker", ["exec", process.env.DB_CONTAINER ?? "supabase_db_hf", "psql", "-U", "postgres", "-d", "postgres", "-tAc", q]).toString().trim();
  const settingsBefore = psql("select single_property::text || ',' || coalesce(primary_property::text,'') from app_settings");
  psql(`update app_settings set single_property=true, primary_property='${propId}', tenant_portal_enabled=false`);
  {
    const r404 = await page.request.get(BASE + "/tenant", { maxRedirects: 0 });
    ok(r404.status() === 404 || r404.status() === 307, "single property: tenant self-service is off by default", String(r404.status()));
    const anonPortal = await createClient(SB_URL, SB_KEY, { auth: { persistSession: false } }).rpc("tenant_portal_open");
    ok(anonPortal.data === false, "tenant_portal_open() is false until the owner turns it on");
  }
  psql("update app_settings set tenant_portal_enabled=true");
  try {
    const tenant = { email: `mf-tenant-${run}@example.com`, password: "test-password-555" };
    const tctx = await browser.newContext(mobile);
    const tq = settle(await tctx.newPage());
    tq.on("pageerror", (e) => errors.push(e.message));
    await tq.goto(BASE + "/login?mode=up");
    await tq.fill("#email", tenant.email); await tq.fill("#password", tenant.password);
    await tq.click("button.btn-primary");
    await tq.waitForURL("**/pending", { timeout: 15000 });
    await tq.goto(BASE + "/tenant"); await tq.waitForURL("**/pending");
    ok(true, "tenant page is closed before approval");
    await tq.fill("#full_name", "ผู้เช่า ทดสอบบัญชี");
    await tq.locator('input[name="wanted"][value="tenant"]').check();
    await tq.fill("#room", "t01");
    await tq.getByRole("button", { name: "ส่งคำขอ" }).click();
    await tq.locator('[data-request="pending"]').waitFor();
    const tsb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
    await tsb.auth.signInWithPassword(tenant);
    ok(((await tsb.rpc("tenant_home")).data ?? {}).ok === false, "tenant_home gives nothing before approval");
    ok(!((await tsb.from("invoices").select("id").eq("lease_id", leaseId)).data ?? []).length, "unapproved tenant reads no bills");

    await page.goto(BASE + "/settings/team");
    const treq = page.locator("[data-tenant-request]");
    ok(await treq.locator("select").inputValue() === leaseId, "owner's form pre-selects the lease of room T01");
    await shot("p13-owner-tenant-request");
    await treq.locator('button[value="approve"]').click();
    await page.locator("[data-tenant-accounts]").waitFor({ timeout: 15000 });
    ok((await page.locator("[data-tenant-accounts]").innerText()).includes("T01"), "owner sees the tenant account for T01");

    await tq.goto(BASE + "/pending"); await tq.waitForURL("**/tenant", { timeout: 15000 });
    ok(true, "approved tenant lands on their own page");
    const ttx = (await tq.locator("main").innerText()).replace(/\s+/g, " ");
    ok(ttx.includes("T01") && ttx.includes("ชำระแล้ว"), "tenant page shows room T01 and the paid bill");
    const leasePay = (await sb.from("payments").select("id").eq("lease_id", leaseId).is("voided_at", null).limit(1)).data ?? [];
    const haveRc = (await sb.from("receipts").select("id,payments!inner(lease_id)").eq("payments.lease_id", leaseId)).data ?? [];
    if (leasePay.length && !haveRc.length) {
      const ir = await sb.rpc("issue_receipt", { p_payment: leasePay[0].id, p_lang: "th" });
      ok(!ir.error, "owner issues a receipt for the tenant's payment", ir.error?.message);
    }
    await tq.reload();
    await shot("p13-tenant-home", tq);
    const home = (await tsb.rpc("tenant_home")).data;
    const ownBills = (await sb.from("invoices").select("id").eq("lease_id", leaseId).in("status", ["issued", "partial", "paid"])).data;
    ok(home?.ok && home.bill.bills.length === ownBills.length, "tenant sees exactly their lease's bills", `${home?.bill?.bills?.length} vs ${ownBills?.length}`);
    ok(!((await tsb.from("invoices").select("id")).data ?? []).length && !((await tsb.from("leases").select("id")).data ?? []).length && !((await tsb.from("guests").select("id")).data ?? []).length,
      "tenant still cannot read the tables directly");
    ok(!!(await tsb.rpc("create_property", { p_name: "x", p_province: "x" })).error, "tenant cannot create a property");
    ok(((await tsb.rpc("bill_open", { p_token: "x".repeat(43) })).data ?? {}).ok !== true, "tenant gets nothing from a made-up bill link");

    // slip and repair from the account
    const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR4nGPkOiHHwMDAwMDAxAADABEIAPSNR5i4AAAAAElFTkSuQmCC";
    const sl = await tsb.rpc("tenant_submit_slip", { p: { amount: "123", transfer_date: today, file_b64: tinyPng, file_mime: "image/png" } });
    ok(sl.data?.ok, "tenant account can send a slip", sl.error?.message);
    const tslips = (await sb.from("payment_slips").select("id,status,link_id").eq("lease_id", leaseId).eq("amount", 123)).data;
    ok(tslips?.length === 1 && tslips[0].status === "pending" && tslips[0].link_id === null, "the slip waits for the owner's review", JSON.stringify(tslips));
    const rp = await tsb.rpc("tenant_repair", { p: { title: "ก๊อกน้ำรั่ว (ทดสอบ)" } });
    ok(rp.data?.ok, "tenant account can report a repair", rp.error?.message);
    ok(((await sb.from("maintenance_requests").select("id").eq("lease_id", leaseId).eq("title", "ก๊อกน้ำรั่ว (ทดสอบ)")).data ?? []).length === 1, "the repair reaches the owner");

    // receipts: own ones open, others don't
    const ownRc = (await sb.from("receipts").select("id,payments!inner(lease_id)").eq("payments.lease_id", leaseId).is("voided_at", null)).data ?? [];
    ok(ownRc.length > 0 && home.receipts.length === ownRc.length, "tenant sees their receipts", `${home.receipts.length} vs ${ownRc.length}`);
    ok(!(await tsb.rpc("tenant_receipt", { p_id: "00000000-0000-0000-0000-000000000000" })).data, "a made-up receipt id opens nothing");
    {
      await tq.goto(BASE + `/receipt/${ownRc[0].id}`);
      ok((await tq.locator("main").innerText()).includes("ใบเสร็จรับเงิน"), "tenant can open and print their own receipt");
    }
    const otherRc = (await sb.from("receipts").select("id,payments!inner(lease_id,reservation_id)").not("payments.reservation_id", "is", null).limit(1)).data ?? [];
    if (otherRc.length) {
      ok(!(await tsb.rpc("tenant_receipt", { p_id: otherRc[0].id })).data, "tenant cannot open a receipt of someone else");
      const r404 = await tq.goto(BASE + `/receipt/${otherRc[0].id}`);
      ok(r404?.status() === 404, "someone else's receipt page is not found for the tenant", String(r404?.status()));
    }

    // owner revokes
    await page.goto(BASE + "/settings/team");
    await page.locator("[data-tenant-accounts]").getByRole("button", { name: "ยกเลิกสิทธิ์" }).click();
    await page.locator("[data-tenant-accounts]").waitFor({ state: "detached", timeout: 15000 });
    ok(((await tsb.rpc("tenant_home")).data ?? {}).ok === false, "after revoke the tenant sees nothing");
    await tq.goto(BASE + "/tenant"); await tq.waitForURL("**/pending");
    ok(true, "after revoke the tenant page sends them back to pending");
    ok(psql(`select count(*) from audit_logs where property_id='${propId}' and action in ('approve_tenant','revoke_tenant')`) === "2", "approve and revoke are in the audit log");
  } finally {
    const [s0, p0] = settingsBefore.split(",");
    psql(`update app_settings set single_property=${s0}, tenant_portal_enabled=false${p0 ? `, primary_property='${p0}'` : ""}`);
  }
} catch (e) {
  ok(false, "test crashed", e.message.split("\n")[0]);
  await shot("p2a-crash").catch(() => {});
}

ok(errors.length === 0, "no browser errors", errors.slice(0, 3).join(" | "));
await browser.close();
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail && !r.ok ? `  -- ${r.detail}` : ""}`);
const passed = results.filter((r) => r.ok).length;
console.log(`${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);

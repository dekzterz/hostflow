// Single-property lock and join-by-approval, on a LOCAL Supabase stack only (it toggles app_settings through docker psql).
// All accounts and names are test data. Usage: same env as setup-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const DB = process.env.DB_CONTAINER ?? "supabase_db_hf";
const run = Date.now();
const pw = "test-password-123";
const owner = { email: `ac-owner-${run}@example.com`, password: pw };
const staff = { email: `ac-staff-${run}@example.com`, password: pw };
const admin = { email: `ac-admin-${run}@example.com`, password: pw };
const stranger = { email: `ac-stranger-${run}@example.com`, password: pw };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const sql = (q) => execFileSync("docker", ["exec", DB, "psql", "-U", "postgres", "-d", "postgres", "-tAc", q]).toString().trim();
const client = () => createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const errors = [];
const newPage = async () => {
  const ctx = await browser.newContext(mobile);
  const p = settle(await ctx.newPage());
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const shot = (n, p) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });
const register = async (p, who) => {
  await p.goto(BASE + "/login?mode=up");
  await p.fill("#email", who.email); await p.fill("#password", who.password);
  await p.click("button.btn-primary");
};

const before = sql("select single_property::text || ',' || coalesce(primary_property::text,'') from app_settings");
try {
  // 0. A fresh owner with a property made by the wizard (lock off just for this), then that property becomes the only one.
  sql("update app_settings set single_property=false");
  const op = await newPage();
  await register(op, owner);
  await op.waitForURL("**/setup", { timeout: 15000 });
  for (const next of ["2. ห้องพัก", "3. Locker และจักรยาน", "4. ของ Welcome Set", "5. ตรวจสอบและเปิดใช้งาน"]) {
    await op.click("button.btn-primary"); await op.getByText(next).waitFor({ timeout: 15000 });
  }
  await op.click("button.btn-primary");
  await op.waitForURL(BASE + "/", { timeout: 15000 });
  const osb = client(); await osb.auth.signInWithPassword(owner);
  const propId = (await osb.rpc("my_properties")).data[0].property_id;
  sql(`update app_settings set single_property=true, primary_property='${propId}'`);

  // 1. Login page: brand, four menus, footer
  const lp = await newPage();
  await lp.goto(BASE + "/login");
  ok(await lp.locator("[data-site-brand]").getByText("บ้านริมน้ำอพาร์ทเม้นท์").isVisible(), "login shows the Thai name");
  ok(await lp.locator("[data-site-brand]").getByText("Ban Rim Nam Apartment").isVisible(), "login shows the English name");
  ok(await lp.locator("[data-site-brand]").getByText("ระบบจัดการห้องพักรายวันและรายเดือน").isVisible(), "login shows the tagline");
  ok(await lp.locator('[data-mode="in"]').isVisible() && await lp.locator('[data-mode="up"]').isVisible(), "sign in and register tabs");
  ok(await lp.getByRole("link", { name: "ขอลิงก์ทางอีเมล" }).isVisible(), "forgot password link");
  ok(!(await lp.locator("[data-contact-admin], [data-line-login]").count()) && !(await lp.locator("body").innerText()).includes("LINE"), "login has no LINE button or LINE contact link");
  ok(await lp.getByText(`© ${new Date().getFullYear()} บ้านริมน้ำอพาร์ทเม้นท์ | พัฒนาโดย นางสาวพิชชาภา ปั้นตระกูล — สงวนลิขสิทธิ์`).isVisible(), "footer text");
  ok(!(await lp.getByText(/สร้างบัญชีเจ้าของ|สร้างที่พัก/).count()), "no create-owner or create-property option");
  await shot("ac1-login", lp);
  await lp.goto(BASE + "/forgot");
  ok(await lp.locator("#email").isVisible(), "forgot page opens without signing in");
  await shot("ac1-forgot", lp);

  // 2. Anonymous visitor
  const anon = client();
  const logo = await anon.rpc("brand_image", { p_slot: "logo" });
  ok(!logo.error || logo.error.code === "P0002", "anon may ask for the logo (this test property has none, so not found)", logo.error?.message);
  const room = await anon.rpc("brand_image", { p_slot: "room:x" });
  ok(!!room.error || !room.data, "anon cannot load other image slots");
  ok(((await anon.from("access_requests").select("id")).data ?? []).length === 0, "anon sees no join requests");
  ok(((await anon.from("app_settings").select("*")).data ?? []).length === 0, "anon cannot read app settings");
  ok(((await anon.from("rooms").select("id")).data ?? []).length === 0, "anon sees no rooms");

  // 3. New registrations land on /pending with no data
  const sp = await newPage();
  await register(sp, staff);
  await sp.waitForURL("**/pending", { timeout: 15000 });
  ok(true, "new registration goes to the pending page");
  await sp.goto(BASE + "/setup"); await sp.waitForURL("**/pending");
  ok(true, "the setup wizard is closed to a new account");
  await sp.goto(BASE + "/"); await sp.waitForURL("**/pending");
  ok(true, "the app home sends a new account back to pending");
  const ssb = client(); await ssb.auth.signInWithPassword(staff);
  for (const tbl of ["rooms", "leases", "lease_occupants", "invoices", "reservations", "payments", "transactions", "lockers", "guests"]) {
    const r = await ssb.from(tbl).select("*").limit(5);
    ok(!r.data?.length, `new account reads 0 rows from ${tbl}`, r.error?.message ?? "");
  }
  const cp = await ssb.rpc("create_property", { p_name: "แอบสร้าง", p_province: "ทดสอบ" });
  ok(!!cp.error && /single property/.test(cp.error.message), "create_property is refused by the database", cp.error?.message);
  ok((await ssb.rpc("can_create_property")).data === false, "can_create_property says no");
  const dec = await ssb.rpc("decide_access_request", { p_id: "00000000-0000-0000-0000-000000000000", p_approve: true, p_role: "admin", p_permissions: {} });
  ok(!!dec.error, "a non-owner cannot approve requests");
  await shot("ac2-pending-form", sp);
  await sp.fill("#full_name", "แม่บ้าน ทดสอบ"); await sp.fill("#phone", "0000000000");
  await sp.locator('input[name="wanted"][value="housekeeping"]').check();
  await sp.getByRole("button", { name: "ส่งคำขอ" }).click();
  await sp.locator('[data-request="pending"]').waitFor();
  ok(true, "staff request sent and shows as waiting");
  await shot("ac3-pending-wait", sp);

  const ap = await newPage();
  await register(ap, admin);
  await ap.waitForURL("**/pending");
  await ap.fill("#full_name", "ผู้ดูแล ทดสอบ");
  await ap.locator('input[name="wanted"][value="admin"]').check();
  await ap.getByRole("button", { name: "ส่งคำขอ" }).click();
  await ap.locator('[data-request="pending"]').waitFor();

  const xp = await newPage();
  await register(xp, stranger);
  await xp.waitForURL("**/pending");
  await xp.fill("#full_name", "คนแปลกหน้า ทดสอบ");
  await xp.locator('input[name="wanted"][value="housekeeping"]').check();
  await xp.getByRole("button", { name: "ส่งคำขอ" }).click();
  ok(await xp.getByText("ผู้เช่ากรุณาใส่เลขห้อง").count() === 0, "staff request needs no room number");
  await xp.locator('[data-request="pending"]').waitFor();
  ok(true, "stranger request sent");
  const xsb = client(); await xsb.auth.signInWithPassword(stranger);
  const noRoom = await xsb.rpc("request_access", { p_full_name: "x", p_phone: null, p_wanted: "tenant", p_note: null, p_room: null });
  ok(!!noRoom.error && /room is required/.test(noRoom.error.message), "a tenant request needs a room number", noRoom.error?.message);
  ok(((await xsb.from("access_requests").select("full_name")).data ?? []).length === 1, "an applicant sees only their own request");

  // 4. Owner approves staff as housekeeping, admin as admin without money, turns down the stranger
  await op.goto(BASE + "/settings/team");
  const card = (name) => op.locator("[data-access-request]", { hasText: name });
  ok(await card("แม่บ้าน ทดสอบ").isVisible() && await card("ผู้ดูแล ทดสอบ").isVisible() && await card("คนแปลกหน้า ทดสอบ").isVisible(), "owner sees the three requests");
  await shot("ac4-team-requests", op);
  await card("แม่บ้าน ทดสอบ").locator('input[name="role"][value="housekeeping"]').check();
  await card("แม่บ้าน ทดสอบ").locator('button[value="approve"]').click();
  await card("แม่บ้าน ทดสอบ").waitFor({ state: "detached", timeout: 15000 });
  await card("ผู้ดูแล ทดสอบ").locator('input[name="role"][value="admin"]').check();
  const perms = card("ผู้ดูแล ทดสอบ").locator('input[name="perm"]');
  for (let i = 0; i < await perms.count(); i++) await perms.nth(i).uncheck();
  await card("ผู้ดูแล ทดสอบ").locator('button[value="approve"]').click();
  await card("ผู้ดูแล ทดสอบ").waitFor({ state: "detached", timeout: 15000 });
  await card("คนแปลกหน้า ทดสอบ").locator('button[value="reject"]').click();
  await card("คนแปลกหน้า ทดสอบ").waitFor({ state: "detached", timeout: 15000 });
  await op.goto(BASE + "/settings/team");
  ok(!(await op.locator("[data-access-request]").count()), "no requests left waiting");
  const team = sql(`select string_agg(role::text, ',' order by role) from memberships where property_id='${propId}'`);
  ok(team === "owner,admin,housekeeping", "team is owner + admin + housekeeping", team);
  ok(sql(`select count(*) from audit_logs where property_id='${propId}' and action in ('approve_access','reject_access')`) === "3", "each decision is in the audit log");

  // 5. Staff after approval: in the app, no money
  await sp.goto(BASE + "/pending"); await sp.waitForURL(BASE + "/");
  ok(true, "approved staff reaches the app");
  await sp.goto(BASE + "/money");
  ok(!(await sp.getByText(/รายรับ|กำไร/).count()) || /\/money/.test(sp.url()) === false, "staff cannot open money", sp.url());
  await shot("ac5-staff-money", sp);
  for (const tbl of ["invoices", "payments", "transactions"]) {
    const r = await ssb.from(tbl).select("*").eq("property_id", propId).limit(5);
    ok(!r.data?.length, `staff reads 0 rows from ${tbl}`, r.error?.message ?? "");
  }
  ok((await ssb.rpc("create_property", { p_name: "แอบสร้าง", p_province: "ทดสอบ" })).error, "staff still cannot create a property");

  // 6. Admin without money permission
  await ap.goto(BASE + "/pending"); await ap.waitForURL(BASE + "/");
  const asb = client(); await asb.auth.signInWithPassword(admin);
  ok(!((await asb.from("invoices").select("*").eq("property_id", propId).limit(5)).data ?? []).length, "admin without money permission reads 0 invoices");
  ok(!!(await asb.rpc("decide_access_request", { p_id: "00000000-0000-0000-0000-000000000000", p_approve: true, p_role: "admin", p_permissions: {} })).error, "an admin cannot approve requests");

  // 7. Turned-down applicant
  await xp.goto(BASE + "/pending");
  ok(await xp.locator('[data-request="rejected"]').isVisible(), "turned-down applicant sees the notice and can ask again");
  ok(!((await xsb.from("rooms").select("id")).data ?? []).length, "turned-down applicant still reads no rooms");
  await shot("ac6-rejected", xp);

  // 8. Owner cannot add a second property either
  const cp2 = await osb.rpc("create_property", { p_name: "ที่สอง", p_province: "ทดสอบ" });
  ok(!!cp2.error && /single property/.test(cp2.error.message), "even the owner cannot create a second property", cp2.error?.message);
  await op.goto(BASE + "/setup");
  ok(!/\/setup$/.test(new URL(op.url()).pathname) || !(await op.getByText("1. ข้อมูลที่พัก").count()), "owner is not shown the setup wizard", op.url());
} finally {
  const [s, p] = before.split(",");
  sql(`update app_settings set single_property=${s}${p ? `, primary_property='${p}'` : ""}`);
  await browser.close();
}

ok(!errors.length, "no page errors", errors.join(" | "));
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

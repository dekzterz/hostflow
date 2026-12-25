// End-to-end check of Phase 1B/1C against a LOCAL Supabase stack (sample accounts only).
// Usage: BASE_URL=http://localhost:3000 SUPABASE_URL=http://127.0.0.1:54321 SUPABASE_KEY=<local publishable key> node tests/e2e/setup-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const run = Date.now();
const owner = { email: `owner-${run}@example.com`, password: "test-password-123" };
const other = { email: `other-${run}@example.com`, password: "test-password-456" };

const results = [];
const ok = (cond, name, detail = "") => { results.push({ ok: !!cond, name, detail }); };

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = settle(await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });

// 1. Unauthenticated -> login, demo banner visible
await page.goto(BASE + "/");
ok(page.url().endsWith("/login"), "signed-out user is sent to the login page");
ok(await page.getByText("โหมดทดลอง (Demo)").isVisible(), "demo banner is visible in the Development environment");
await shot("01-login");

// wrong password shows an error, not a crash
await page.fill("#email", "nobody@example.com"); await page.fill("#password", "wrong-password");
await page.click("button.btn-primary");
await page.getByText("ชื่อผู้ใช้/อีเมล หรือรหัสผ่านไม่ถูกต้อง").waitFor({ timeout: 10000 });
ok(true, "wrong password shows a clear error");

// 2. Create owner account -> setup wizard
await page.click('[data-mode="up"]');
await page.fill("#email", owner.email); await page.fill("#password", owner.password);
await page.click("button.btn-primary");
await page.waitForURL("**/setup", { timeout: 15000 });
ok(await page.getByText("1. ข้อมูลที่พัก").isVisible(), "new owner lands on wizard step 1");
ok(await page.inputValue('input[name="name"]') === "Ban Rim Nam Apartment", "step 1 is prefilled with the real property name");
await shot("02-step1");
await page.click("button.btn-primary");
await page.getByText("2. ห้องพัก").waitFor();
ok(true, "step 1 saved -> step 2 rooms");
await shot("03-step2");
await page.click("button.btn-primary");
await page.getByText("3. Locker และจักรยาน").waitFor();
ok(true, "rooms 101/103 saved -> step 3");
await page.click("button.btn-primary");
await page.getByText("4. ของ Welcome Set").waitFor();
ok(true, "lockers A,B,C and 2 bikes saved -> step 4");
await shot("04-step4");
await page.click("button.btn-primary");
await page.getByText("5. ตรวจสอบและเปิดใช้งาน").waitFor();
const summary = await page.locator("form ul").innerText();
ok(summary.includes("101 (สูงสุด 2)") && summary.includes("103 (สูงสุด 2)"), "summary shows rooms 101 and 103 (max 2)", summary.replace(/\n/g, " | "));
ok(summary.includes("A, B, C") && summary.includes("จักรยาน: 2"), "summary shows lockers A, B, C and 2 bicycles");
ok(summary.includes("ของ Welcome Set: 5"), "summary shows 5 Welcome Set items");
await shot("05-step5");
await page.click("button.btn-primary");
await page.waitForURL(BASE + "/", { timeout: 15000 });
await page.getByRole("heading", { name: "ภาพรวม", exact: true }).waitFor();
ok(true, "go live -> home page (ภาพรวม)");
ok(await page.getByText("ยังไม่ได้ยืนยันยอดสต๊อกตั้งต้น").isVisible(), "home warns that opening stock is not confirmed");
await shot("06-home");
await page.goto(BASE + "/overview");
await page.getByRole("heading", { name: "สต๊อก Welcome Set" }).waitFor();
ok(await page.locator("[data-stock] li").count() === 5, "overview lists 5 stock items (all 0, no fake numbers)");

// 3. Wizard cannot be re-run after go-live
await page.goto(BASE + "/setup");
ok(page.url() === BASE + "/", "setup page redirects home once the property is live");

// 3b. Settings sub-pages (owner)
const helper = { email: `helper-${run}@example.com`, password: "test-password-789" };
{
  const sbHelper = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
  const { error } = await sbHelper.auth.signUp(helper);
  ok(!error, "helper test account created", error?.message);
}
await page.goto(BASE + "/settings/welcome");
await page.locator('input[name="qty"]').first().fill("3");
await page.getByRole("button", { name: "บันทึกกฎ" }).click();
await page.getByText("บันทึกแล้ว").waitFor();
ok(await page.locator('input[name="qty"]').first().inputValue() === "3", "owner edits a Welcome Set rule (water 2 -> 3) without code");
await shot("08-rules");
await page.goto(BASE + "/settings/receipt");
await page.fill("#legal_name", "TEST NAME (mock)");
await page.fill("#receipt_prefix", "bad prefix!");
await page.getByRole("button", { name: "บันทึก" }).click();
await page.getByText("ตัวนำหน้าเลขใบเสร็จใช้").waitFor();
ok(true, "invalid receipt prefix is rejected with a clear message");
await page.fill("#legal_name", "TEST NAME (mock)");
await page.fill("#receipt_prefix", "RN");
await page.getByRole("button", { name: "บันทึก" }).click();
await page.getByText("บันทึกแล้ว").waitFor();
ok(await page.inputValue("#legal_name") === "TEST NAME (mock)", "receipt header saves");
await page.goto(BASE + "/settings/team");
const openAdd = () => page.getByText("เพิ่มคนที่มีบัญชีอีเมลอยู่แล้ว").click();
await openAdd();
await page.fill("#email", "nobody-here@example.com");
await page.getByRole("button", { name: "เพิ่มเข้าทีม" }).click();
await page.getByText("ยังไม่มีบัญชีที่ใช้อีเมลนี้").waitFor();
ok(true, "adding an unknown email gives a clear message");
await openAdd();
await page.fill("#email", helper.email);
await page.locator('form:has(#email) input[value="housekeeping"]').check();
await page.getByRole("button", { name: "เพิ่มเข้าทีม" }).click();
await page.getByText("บันทึกแล้ว").waitFor();
ok(await page.getByText(helper.email).isVisible(), "owner adds the helper as Housekeeping");
await shot("09-team");
{
  const sbHelper = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
  await sbHelper.auth.signInWithPassword(helper);
  const { data: hp } = await sbHelper.rpc("my_properties");
  ok(hp?.length === 1 && hp[0].role === "housekeeping", "helper now belongs to the property as Housekeeping");
  const { data: hm } = await sbHelper.rpc("list_members", { p_property: hp?.[0]?.property_id });
  ok((hm ?? []).length === 0, "housekeeping cannot list team emails");
  const { error: up } = await sbHelper.from("welcome_rules").update({ qty: 99 }).eq("property_id", hp?.[0]?.property_id).select();
  const { data: rq } = await sbHelper.from("welcome_rules").select("qty").eq("property_id", hp?.[0]?.property_id);
  ok(!(rq ?? []).some((r) => Number(r.qty) === 99), "housekeeping cannot change Welcome Set rules", up?.message);
  const { error: rp } = await sbHelper.from("properties").update({ legal_name: "hacked" }).eq("id", hp?.[0]?.property_id).select();
  const { data: pn } = await sbHelper.from("properties").select("legal_name").eq("id", hp?.[0]?.property_id).single();
  ok(pn?.legal_name === "TEST NAME (mock)", "housekeeping cannot change the receipt header", rp?.message);
  const { error: selfPromote } = await sbHelper.rpc("update_member", { p_property: hp?.[0]?.property_id, p_user: hp?.[0] && (await sbHelper.auth.getUser()).data.user.id, p_role: "admin", p_permissions: { settings: true } });
  ok(selfPromote, "housekeeping cannot give itself more rights", selfPromote?.message);
}

// 4. Settings: English + dark mode, then sign out
await page.goto(BASE + "/settings");
await page.locator("button", { hasText: "English" }).click();
await page.getByRole("heading", { name: "Settings" }).waitFor();
await page.getByRole("button", { name: "Dark" }).click();
await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
ok(true, "language switches to English and theme to dark");
await shot("07-settings-en-dark");
await page.getByRole("button", { name: "Sign out" }).click();
await page.waitForURL("**/login");
ok(true, "sign out returns to login");

// 5. Database-level checks with a second, unrelated account
const sbOwner = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
await sbOwner.auth.signInWithPassword(owner);
const { data: mine } = await sbOwner.rpc("my_properties");
const propId = mine?.[0]?.property_id;
ok(mine?.length === 1 && mine[0].is_demo === false && mine[0].role === "owner", "owner has exactly one real (non-demo) property");
const { error: dupErr } = await sbOwner.rpc("create_property", { p_name: "Second", p_province: "" });
ok(dupErr, "an owner cannot create a second property in Phase 1", dupErr?.message);

const sbOther = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
const { error: suErr } = await sbOther.auth.signUp(other);
ok(!suErr, "second test account created", suErr?.message);
const { data: seenProps } = await sbOther.from("properties").select("id");
ok((seenProps ?? []).length === 0, "another account sees no properties of Ban Rim Nam");
const { data: seenRooms } = await sbOther.from("rooms").select("id").eq("property_id", propId);
ok((seenRooms ?? []).length === 0, "another account sees no rooms of Ban Rim Nam");
const { error: hijack } = await sbOther.rpc("complete_setup", { p_property: propId, p_go_live: null });
ok(hijack, "another account cannot change Ban Rim Nam setup", hijack?.message);
const { error: insErr } = await sbOther.from("rooms").insert({ property_id: propId, code: "999", max_guests: 2 });
ok(insErr, "another account cannot add rooms to Ban Rim Nam", insErr?.message);
const anon = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
const { data: anonRows } = await anon.from("rooms").select("id");
ok((anonRows ?? []).length === 0, "signed-out visitors can read nothing");

ok(errors.length === 0, "no errors in the browser console", errors.join(" | "));
await browser.close();

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

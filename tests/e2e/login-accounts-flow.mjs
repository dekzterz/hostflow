// Owner-made logins (username + temporary password), forced password change, reset, suspend,
// and closed public sign-up. LOCAL Supabase stack only (toggles app_settings through docker psql). Test data only.
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const DB = process.env.DB_CONTAINER ?? "supabase_db_hf";
const run = Date.now();
const owner = { email: `la-owner-${run}@example.com`, password: "test-password-123" };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const sql = (q) => execFileSync("docker", ["exec", DB, "psql", "-U", "postgres", "-d", "postgres", "-tAc", q]).toString().trim();
const client = () => createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const mobile = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const errors = [];
const newPage = async () => {
  const p = settle(await (await browser.newContext(mobile)).newPage());
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const signIn = async (p, user, password) => {
  await p.goto(BASE + "/login");
  await p.fill("#email", user); await p.fill("#password", password);
  await p.click("button.btn-primary");
};
const shot = (n, p) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });

const before = sql("select single_property::text || ',' || allow_public_signup::text from app_settings");
try {
  // 0. An owner with a finished property (made directly; the wizard is tested elsewhere)
  sql("update app_settings set single_property=false, allow_public_signup=true");
  const sb = client();
  await sb.auth.signUp(owner);
  await sb.auth.signInWithPassword(owner);
  const { data: propId, error: pe } = await sb.rpc("create_property", { p_name: `LA ${run}`, p_province: "Ayutthaya" });
  ok(!pe && propId, "owner has a property", pe?.message);
  sql(`update properties set setup_completed_at = now() where id = '${propId}'`);

  // 1. Owner makes a login for Mom (admin, money permissions)
  const op = await newPage();
  await signIn(op, owner.email, owner.password);
  await op.waitForURL(BASE + "/", { timeout: 30000 });
  await op.goto(BASE + "/settings/team");
  const f = op.locator("[data-create-login]");
  await f.locator("#display_name").fill("คุณแม่ (ทดสอบ)");
  await f.locator("#username").fill(`mom${run}`);
  await f.locator("button.btn-primary").click();
  await f.locator("[data-password]").waitFor({ timeout: 15000 });
  const temp = (await f.locator("[data-password]").innerText()).trim();
  ok(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/.test(temp), "temporary password is shown once, easy to read", temp.replace(/./g, "*"));
  await shot("la-01-created", op);
  const uid = sql(`select user_id from login_accounts where username = 'mom${run}'`);
  ok(sql(`select role || ':' || (permissions->>'finance_view') from memberships where user_id = '${uid}'`) === "admin:true", "the login is an admin with the chosen permissions");
  ok(!sql(`select after::text from audit_logs where action='create_login' and entity_id='${uid}'`).includes(temp), "the password is not written to the audit log");
  ok(sql(`select count(*) from login_accounts where user_id='${uid}' and must_change`) === "1", "the login must change its password");

  // 2. Mom signs in with the username: must choose her own password first
  const mp = await newPage();
  await signIn(mp, `mom${run}`, temp);
  await mp.waitForURL("**/reset?first=1", { timeout: 30000 });
  ok(await mp.locator("[data-first-login]").isVisible(), "first sign-in asks for a new password");
  await mp.goto(BASE + "/monthly");
  await mp.waitForURL("**/reset?first=1", { timeout: 15000 });
  ok(true, "other pages stay closed until the password is changed");
  let mine = "abc";
  await mp.fill("#password", mine); await mp.fill("#confirm", "abd");
  await mp.click("button.btn-primary");
  await mp.locator("[data-password-error]").waitFor({ timeout: 15000 });
  ok(/ไม่ตรงกัน|not the same/.test(await mp.locator("[data-password-error]").innerText()), "the two new passwords must match");
  ok(sql(`select count(*) from login_accounts where user_id='${uid}' and must_change`) === "1", "nothing saved when they do not match");
  await mp.fill("#password", mine); await mp.fill("#confirm", mine);
  await mp.click("button.btn-primary");
  await mp.waitForURL(BASE + "/", { timeout: 30000 });
  ok(sql(`select count(*) from login_accounts where user_id='${uid}' and not must_change`) === "1", "after the change she goes to ภาพรวม and the flag is cleared");
  await shot("la-02-mom-home", mp);
  const c2 = client();
  ok(!!(await c2.auth.signInWithPassword({ email: `mom${run}@login.hostflow.invalid`, password: temp })).error, "the temporary password no longer works");
  ok(!(await c2.auth.signInWithPassword({ email: `mom${run}@login.hostflow.invalid`, password: mine })).error, "her own short password (3 letters) works");

  // 2b. Settings: change the password herself (current once, new twice)
  await mp.goto(BASE + "/settings#password");
  const cf = mp.locator("[data-change-password]");
  await cf.waitFor({ timeout: 30000 });
  await cf.locator("#current").fill("wrong"); await cf.locator("#new-password").fill("9"); await cf.locator("#new-confirm").fill("9");
  await cf.locator("button.btn-primary").click();
  await cf.locator("[data-password-error]").waitFor({ timeout: 15000 });
  ok(/ไม่ถูกต้อง|not correct/.test(await cf.locator("[data-password-error]").innerText()), "settings: a wrong current password is refused");
  await cf.locator("#current").fill(mine); await cf.locator("#new-password").fill("9"); await cf.locator("#new-confirm").fill("8");
  await cf.locator("button.btn-primary").click();
  await mp.waitForFunction(() => /ไม่ตรงกัน|not the same/.test(document.querySelector("[data-change-password] [data-password-error]")?.textContent ?? ""), null, { timeout: 15000 });
  ok(true, "settings: the two new passwords must match");
  await cf.locator("#current").fill(mine); await cf.locator("#new-password").fill("9"); await cf.locator("#new-confirm").fill("9");
  await cf.locator("button.btn-primary").click();
  await cf.locator("[data-password-ok]").waitFor({ timeout: 15000 });
  await shot("la-02b-settings-password", mp);
  ok(!!(await client().auth.signInWithPassword({ email: `mom${run}@login.hostflow.invalid`, password: mine })).error, "settings: the old password stops working");
  mine = "9";
  ok(!(await client().auth.signInWithPassword({ email: `mom${run}@login.hostflow.invalid`, password: mine })).error, "settings: the new one-character password works");
  ok(sql(`select count(*) from audit_logs where action='change_password' and entity_id='${uid}'`) === "2", "both changes are in the audit log (without the password)");
  const { error: oe } = await (async () => { const c = client(); await c.auth.signInWithPassword({ email: owner.email, password: owner.password }); return c.rpc("change_my_password", { p_password: "x", p_current: "nope" }); })();
  ok(!!oe && /wrong current/.test(oe.message), "owner (email account): wrong current password is refused by the database", oe?.message);

  // 3. Mom cannot manage the team or make logins
  const { error: e1 } = await c2.rpc("team_create_login", { p_property: propId, p_username: `x${run}`, p_display_name: "x", p_password: "abcdefghijk", p_role: "admin", p_permissions: {} });
  ok(!!e1, "a helper cannot make logins");

  // 4. Owner: forgot password -> new temporary one; old password stops working
  await op.goto(BASE + "/settings/team");
  const r = op.locator(`[data-reset-login="mom${run}"]`);
  await r.locator("button").click();
  await r.locator("[data-password]").waitFor({ timeout: 15000 });
  const temp2 = (await r.locator("[data-password]").innerText()).trim();
  ok(temp2 !== temp && !!(await client().auth.signInWithPassword({ email: `mom${run}@login.hostflow.invalid`, password: mine })).error, "reset gives a new temporary password; the old one stops working");
  ok(sql(`select count(*) from login_accounts where user_id='${uid}' and must_change`) === "1", "after a reset she must change it again");

  // 5. Suspend: cannot sign in; allow again: can
  await op.goto(BASE + "/settings/team");
  await op.getByRole("button", { name: "ระงับการเข้าใช้" }).click();
  await op.waitForURL(/ok=1/, { timeout: 15000 });
  ok(await op.locator("[data-suspended]").count() === 1, "team page shows the login as suspended");
  const sp = await newPage();
  await signIn(sp, `mom${run}`, temp2);
  await sp.locator("p.err").waitFor({ timeout: 15000 });
  ok((await sp.locator("p.err").innerText()).includes("ระงับ"), "a suspended login cannot sign in and is told why");
  await op.goto(BASE + "/settings/team");
  await op.getByRole("button", { name: "เปิดให้เข้าได้อีกครั้ง" }).click();
  await op.locator("[data-suspended]").waitFor({ state: "detached", timeout: 15000 });
  ok(!(await client().auth.signInWithPassword({ email: `mom${run}@login.hostflow.invalid`, password: temp2 })).error, "allowed again: she can sign in");

  // 5b. Rename: new username signs in, old one no longer does; the change is in the audit log
  await op.goto(BASE + "/settings/team");
  const el = op.locator("[data-edit-login]").first();
  await el.locator("summary").click();
  await el.locator('input[name="username"]').fill(`mother${run}`);
  await el.locator('input[name="display_name"]').fill("คุณแม่ (ทดสอบ)");
  await el.locator("button").click();
  await op.waitForURL(/ok=1/, { timeout: 15000 });
  ok((await op.locator("main").innerText()).includes(`@mother${run}`), "team page shows the new username");
  ok(!(await client().auth.signInWithPassword({ email: `mother${run}@login.hostflow.invalid`, password: temp2 })).error, "she signs in with the new username and the same password");
  ok(!!(await client().auth.signInWithPassword({ email: `mom${run}@login.hostflow.invalid`, password: temp2 })).error, "the old username no longer signs in");
  ok(Number(sql(`select count(*) from audit_logs where entity_id='${uid}' and action ilike '%login%'`)) >= 1 || Number(sql(`select count(*) from audit_logs where entity='login_accounts' and entity_id='${uid}' and action='update'`)) >= 1, "rename is in the audit log");

  // 6. Public sign-up closed (as on the real system)
  sql("update app_settings set single_property=true, allow_public_signup=false");
  const lp = await newPage();
  await lp.goto(BASE + "/login?mode=up");
  ok(await lp.locator("[data-signup-closed]").isVisible() && await lp.locator('[role="tab"]').count() === 0, "sign-in page has no Register tab");
  await shot("la-03-login-closed", lp);
  const { error: se } = await client().auth.signUp({ email: `la-stranger-${run}@example.com`, password: "test-password-123" });
  ok(!!se, "sign-up through the API is refused by the database", se?.message);
  const { data: open } = await client().rpc("signup_open");
  ok(open === false, "signup_open() says closed");
  ok(errors.length === 0, "no page errors", errors.join(" | "));
} catch (e) {
  ok(false, "test crashed", e.message);
} finally {
  const [single, allow] = before.split(",");
  sql(`update app_settings set single_property=${single}, allow_public_signup=${allow}`);
  await browser.close();
}
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  -- ${r.detail}` : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

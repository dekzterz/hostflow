// AI meter-sheet photo reading, on a LOCAL Supabase stack with a MOCK AI server (no real API key, no real data).
// The dev server must be started with ANTHROPIC_API_KEY=<any fake value> ANTHROPIC_BASE_URL=http://127.0.0.1:4599
// Usage: same env as access-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const DB = process.env.DB_CONTAINER ?? "supabase_db_hf";
const run = Date.now();
const owner = { email: `mp-owner-${run}@example.com`, password: "test-password-123" };
const helper = { email: `mp-helper-${run}@example.com`, password: "test-password-789" };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const sql = (q) => execFileSync("docker", ["exec", DB, "psql", "-U", "postgres", "-d", "postgres", "-tAc", q]).toString().trim();

// ---- mock AI: remembers each request, answers with numbers for the room codes it was given ----
const calls = [];
let answer = (codes) => ({ readings: [{ room: codes[0], value: "1,234" }, { room: "999", value: "5" }] });
const mock = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const j = JSON.parse(body || "{}");
    calls.push({ url: req.url, key: req.headers["x-api-key"] ?? req.headers.authorization, beta: req.headers["anthropic-beta"], body: j });
    const txt = j.messages?.[0]?.content?.find((c) => c.type === "text")?.text ?? "";
    const codes = (/The rooms are: (.*)\./.exec(txt)?.[1] ?? "").split(", ");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "msg_mock", type: "message", role: "assistant", model: j.model,
      content: [{ type: "text", text: JSON.stringify(answer(codes)) }],
      stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 },
    }));
  });
});
await new Promise((r) => mock.listen(4599, "127.0.0.1", r));

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const desk = { viewport: { width: 1280, height: 900 } };
const errors = [];
const newPage = async () => {
  const p = settle(await (await browser.newContext(desk)).newPage());
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const shot = (n, p) => p.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });
const month = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date()).slice(0, 7);

const before = sql("select single_property::text || ',' || coalesce(primary_property::text,'') from app_settings");
try {
  sql("update app_settings set single_property=false");
  const op = await newPage();
  await op.goto(BASE + "/login?mode=up");
  await op.fill("#email", owner.email); await op.fill("#password", owner.password);
  await op.click("button.btn-primary");
  await op.waitForURL("**/setup", { timeout: 15000 });
  for (const next of ["2. ห้องพัก", "3. Locker และจักรยาน", "4. ของ Welcome Set", "5. ตรวจสอบและเปิดใช้งาน"]) {
    await op.click("button.btn-primary"); await op.getByText(next).waitFor({ timeout: 15000 });
  }
  await op.click("button.btn-primary");
  await op.waitForURL(BASE + "/", { timeout: 15000 });
  const osb = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
  await osb.auth.signInWithPassword(owner);
  const propId = (await osb.rpc("my_properties")).data[0].property_id;

  // A photo to upload (any picture works with the mock)
  const pic = await op.screenshot({ type: "png" });

  await op.goto(`${BASE}/monthly/meters/sheet?month=${month}`);
  const codes = (await op.locator("tbody th").allInnerTexts()).map((t) => t.split("\n")[0].trim());
  ok(codes.length >= 2, "sheet lists rooms", codes.join(","));
  ok(await op.locator("[data-meter-photo]").isVisible(), "owner sees the photo button when the AI key is set");
  if (!(await op.locator("[data-meter-photo]").isVisible())) throw new Error("no photo button: start the dev server with ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL (see top of this file)");

  await op.locator("[data-meter-photo-input]").setInputFiles({ name: "sheet.png", mimeType: "image/png", buffer: pic });
  await op.locator("[data-meter-photo-result]").waitFor({ timeout: 30000 });
  const res = await op.locator("[data-meter-photo-result]").innerText();
  ok(/เติมเลขให้ 1 ห้อง/.test(res) && res.includes("999"), "result says 1 room filled and the unknown room is ignored", res);
  const first = op.getByLabel(`ห้อง ${codes[0]}`, { exact: true });
  ok(await first.inputValue() === "1234", "the number is filled in (commas removed)", await first.inputValue());
  ok(await op.locator('tr[data-ai="true"]').count() === 1, "the filled row is marked 'from photo: check'");
  const save = op.getByRole("button", { name: "บันทึกทั้งหมด" });
  ok(await save.isDisabled(), "Save is locked until the 'checked' box is ticked");
  const saved0 = sql(`select count(*) from meter_readings where property_id='${propId}'`);
  ok(saved0 === "0", "nothing is saved by the AI", saved0);
  await shot("mp-01-filled", op);

  // What was sent to the AI
  const c = calls.at(-1);
  const parts = c.body.messages[0].content.map((x) => x.type).sort().join(",");
  ok(c.url.startsWith("/v1/messages") && /test-key-not-real$/.test(c.key ?? ""), "request goes to the AI with the server-side key", c.url);
  ok(parts === "image,text" && c.body.messages.length === 1, "only one photo and one text go to the AI", parts);
  ok(c.body.model === "claude-opus-5-5" && c.body.output_config?.format?.type === "json_schema", "model and strict JSON answer are set");
  ok(!JSON.stringify(c.body).includes(owner.email) && !/tenant|ผู้เช่า|phone/i.test(c.body.messages[0].content.find((x) => x.type === "text").text), "no personal data in the text sent");

  await op.locator("[data-ai-checked]").check();
  ok(await save.isEnabled(), "Save unlocks after ticking 'checked'");
  await save.click();
  await op.getByText("บันทึกแล้ว 1 ห้อง").waitFor({ timeout: 15000 });
  const r1 = sql(`select reading::text from meter_readings where property_id='${propId}'`);
  ok(r1 === "1234" || r1 === "1234.00", "after ticking and saving, the number is stored", r1);

  // Sheet columns, filters, per-row photo, print button
  const head = await op.locator("thead").first().innerText();
  ok(["ประเภทห้อง", "ผู้เช่า", "เลขก่อนหน้า", "เลขล่าสุด", "หน่วย", "ค่าไฟ", "รูป", "สถานะ"].every((w) => head.includes(w)), "sheet has type, tenant, electricity, photo and status columns", head);
  ok(await op.locator("[data-print-sheet]").count() === 1, "print meter sheet button is there");
  await op.locator('[data-filter="done"]').click();
  const doneCodes = (await op.locator("tbody th").allInnerTexts()).map((t) => t.split("\n")[0].trim());
  ok(doneCodes.length === 1 && doneCodes[0] === codes[0], "'read' filter shows only the saved room", doneCodes.join(","));
  await op.locator('[data-filter="todo"]').click();
  ok(!(await op.locator("tbody th").allInnerTexts()).some((t) => t.startsWith(codes[0])), "'not read' filter hides the saved room");
  await op.locator('[data-filter="all"]').click();
  const jpg = await op.screenshot({ type: "jpeg", quality: 60 });
  await op.locator(`[data-row-photo="${codes[1]}"]`).setInputFiles({ name: "m.jpg", mimeType: "image/jpeg", buffer: jpg });
  await op.getByLabel(`ห้อง ${codes[1]}`, { exact: true }).fill("50");
  await op.getByRole("button", { name: "บันทึกทั้งหมด" }).click();
  await op.getByText("บันทึกแล้ว 1 ห้อง").waitFor({ timeout: 15000 });
  const ph = sql(`select count(*) from meter_photos where property_id='${propId}'`);
  ok(ph === "1", "row photo is stored with the reading", ph);

  // Second read: saved room is not overwritten
  answer = (cs) => ({ readings: [{ room: cs[0], value: "9999" }, { room: cs[1], value: "" }] });
  await op.reload();
  await op.locator("[data-meter-photo-input]").setInputFiles({ name: "sheet.png", mimeType: "image/png", buffer: pic });
  await op.locator("[data-meter-photo-result]").waitFor({ timeout: 30000 });
  const res2 = await op.locator("[data-meter-photo-result]").innerText();
  ok(/เติมเลขให้ 0 ห้อง/.test(res2) && res2.includes(codes[0]) && res2.includes("บันทึกไว้แล้ว"), "saved rooms are left alone", res2);
  ok(await op.getByLabel(`ห้อง ${codes[0]}`, { exact: true }).inputValue() !== "9999", "saved number was not replaced");

  // AI answer that is not usable
  answer = () => ({ nothing: true });
  await op.locator("[data-meter-photo-input]").setInputFiles({ name: "sheet.png", mimeType: "image/png", buffer: pic });
  await op.getByText("AI อ่านเลขจากรูปนี้ไม่ได้").waitFor({ timeout: 30000 });
  ok(true, "unusable AI answer shows a clear message");

  // Housekeeping helper: can open the sheet but gets no photo button (each read costs money)
  const h = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
  await h.auth.signUp(helper);
  const am = await osb.rpc("add_member", { p_property: propId, p_email: helper.email, p_role: "housekeeping", p_permissions: {} });
  ok(!am.error, "housekeeping helper added", am.error?.message);
  const hp = await newPage();
  await hp.goto(BASE + "/login");
  await hp.fill("#email", helper.email); await hp.fill("#password", helper.password);
  await hp.click("button.btn-primary");
  await hp.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
  await hp.goto(`${BASE}/monthly/meters/sheet?month=${month}`);
  await hp.waitForLoadState("networkidle");
  ok(await hp.locator("[data-meter-photo]").count() === 0, "housekeeping does not see the photo button");
  const n = calls.length;
  ok(n === 3, "the AI was called exactly once per photo", String(n));
} catch (e) {
  ok(false, "flow stopped", e.message);
} finally {
  const [s, p] = before.split(",");
  sql(`update app_settings set single_property=${s}${p ? `, primary_property='${p}'` : ""}`);
  await browser.close();
  mock.close();
}

ok(!errors.length, "no page errors", errors.join(" | "));
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

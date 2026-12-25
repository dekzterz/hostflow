// In-app backup file and restore of missing rows, on a LOCAL Supabase stack only (it removes rows through docker psql
// to simulate data loss). Usage: OWNER_EMAIL=<test owner> OWNER_PASSWORD=<test password> CHROME=... node tests/e2e/backup-flow.mjs
import { settle } from "./settle.mjs";
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const DB = process.env.DB_CONTAINER ?? "supabase_db_hf";
const owner = { email: process.env.OWNER_EMAIL, password: process.env.OWNER_PASSWORD };
const sql = (q) => execFileSync("docker", ["exec", DB, "psql", "-U", "postgres", "-d", "postgres", "-tAc", q]).toString().trim();
const results = [];
const ok = (c, name, d = "") => results.push({ ok: !!c, name, d });
const dir = mkdtempSync(join(tmpdir(), "hf-backup-"));

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const p = settle(await (await browser.newContext()).newPage());
try {
  await p.goto(BASE + "/login");
  await p.fill("#email", owner.email); await p.fill("#password", owner.password);
  await p.click("button.btn-primary"); await p.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 90000 });
  await p.goto(BASE + "/export");
  ok(await p.locator("[data-backup-download]").isVisible(), "owner sees the backup download");

  const res = await p.request.get(BASE + "/export/backup");
  const body = await res.json();
  ok(res.status() === 200 && body.data?.format === "hostflow-backup-1" && /^[0-9a-f]{64}$/.test(body.checksum), "backup file has format and checksum");
  ok(!JSON.stringify(body).includes("address_enc"), "encrypted address is not in the file");
  const good = join(dir, "good.json"); writeFileSync(good, JSON.stringify(body));
  const bad = join(dir, "bad.json"); const t = structuredClone(body); t.data.property_name = "edited"; writeFileSync(bad, JSON.stringify(t));
  const pid = body.data.property_id;

  const run = async (file, mode, confirm) => {
    await p.goto(BASE + "/export");
    await p.setInputFiles("[data-restore-file]", file);
    if (confirm) await p.check("[data-restore-confirm]");
    await p.click(mode === "apply" ? "[data-restore-apply]" : "[data-restore-check]");
    await p.locator("[data-restore-result],[data-restore-error]").first().waitFor({ timeout: 30000 });
  };

  await run(bad, "check");
  ok(await p.locator("[data-restore-error]").textContent().then((x) => x.includes("รหัสตรวจสอบไม่ตรง")), "edited file is refused");

  await run(good, "check");
  ok(await p.locator('[data-restore-result="checked"]').isVisible(), "good file checks out");
  ok((await p.locator('[data-restore-row="rooms"] td').nth(2).textContent()) === "0", "nothing missing before the loss");

  const before = sql(`select count(*) from lease_occupants where property_id='${pid}'`);
  sql(`delete from lease_occupants where property_id='${pid}'`);
  await run(good, "check");
  ok((await p.locator('[data-restore-row="lease_occupants"] td').nth(2).textContent()) === before, "check finds the missing occupants", before);
  ok(sql(`select count(*) from lease_occupants where property_id='${pid}'`) === "0", "check alone changes nothing");

  await run(good, "apply", false);
  ok(await p.locator("[data-restore-error]").isVisible(), "restore needs the confirm tick");

  await run(good, "apply", true);
  ok(await p.locator('[data-restore-result="applied"]').isVisible(), "restore runs with the tick");
  ok(sql(`select count(*) from lease_occupants where property_id='${pid}'`) === before, "missing occupants are back", before);
  ok(sql(`select count(*) from audit_logs where property_id='${pid}' and action='backup_restore'`) !== "0", "restore is in the change history");

  await run(good, "apply", true);
  ok((await p.locator('[data-restore-row="lease_occupants"] td').nth(3).textContent()) === "0", "a second restore adds nothing (no duplicates)");
} catch (e) { ok(false, "unexpected error", e.message); }
await browser.close();
for (const r of results) console.log(r.ok ? "PASS" : "FAIL", r.name, r.d);
const fail = results.filter((r) => !r.ok).length;
console.log(`${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);

// End-to-end check of the guest document files (passport + TM.30 result) on a LOCAL Supabase stack. All values are test data.
import { settle } from "./settle.mjs";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SB_URL = process.env.SUPABASE_URL, SB_KEY = process.env.SUPABASE_KEY;
const SHOTS = process.env.SHOTS_DIR ?? "/tmp/hf-shots";
const run = Date.now();
const owner = { email: `gd-owner-${run}@example.com`, password: "test-password-123" };
const results = [];
const ok = (cond, name, detail = "") => results.push({ ok: !!cond, name, detail });
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
const plus = (n) => new Date(Date.parse(today + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome" });
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true });
// mock files, drawn here: a passport page and a result that covers two chosen people and one stranger
const art = await browser.newPage({ viewport: { width: 800, height: 1000 } });
await art.setContent(`<body style="margin:0;font:28px sans-serif;background:#eef"><h1 style="padding:40px">MOCK PASSPORT<br>TEST ONLY</h1><p style="padding:40px">ALPHA&lt;&lt;ANNA&lt;&lt;&lt;</p></body>`);
const passportPng = await art.screenshot();
const row = (y, s) => `<div style="position:absolute;top:${y}px;left:40px;width:720px;height:80px;background:#ffd34d">${s}</div>`;
await art.setContent(`<body style="margin:0;font:28px sans-serif;background:#fff"><h2 style="padding:40px;margin:0">MOCK TM.30 RESULT (TEST) ACCEPTED</h2>${row(200, "ANNA ALPHA P1111")}${row(400, "BEN BETA P2222")}${row(600, "STRANGER P9999")}</body>`);
const resultPng = await art.screenshot();
const resultPdf = await art.pdf({ width: "800px", height: "1000px", printBackground: true });
await art.close();

const page = settle(await ctx.newPage());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error" && !/404/.test(m.text())) errors.push(m.text()); });
const outside = [];
page.on("request", (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && !["localhost", "127.0.0.1"].includes(u.hostname)) outside.push(u.host); });
const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png`, fullPage: true, caret: "initial" });
const main = async () => (await page.locator("main").innerText()).replace(/\s+/g, " ");
const status = () => page.locator("[data-doc-status]").getAttribute("data-doc-status");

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
const prop = (await sb.rpc("my_properties")).data[0].property_id;
const room = (await sb.from("rooms").select("id").eq("property_id", prop).eq("code", "103").single()).data.id;
const { data: rid } = await sb.rpc("save_reservation", { p_property: prop, p: { channel: "airbnb", external_uid: "HMMOCK01", room_id: room, check_in_date: today, check_out_date: plus(2),
  adults: 1, primary_guest: { full_name: "Anna Alpha (ทดสอบ)", nationality: "DEU" } } });
await sb.rpc("add_co_guest", { p_reservation: rid, p_full_name: "Ben Beta (ทดสอบ)", p_nationality: "JPN" });
await sb.rpc("add_co_guest", { p_reservation: rid, p_full_name: "Somchai Thai (ทดสอบ)", p_nationality: "THA" });
const ppl = (await sb.rpc("guest_docs_search", { p_property: prop, p: { q: "HMMOCK01" } })).data.rows;
const anna = ppl.find((x) => x.full_name.startsWith("Anna")).guest_id, ben = ppl.find((x) => x.full_name.startsWith("Ben")).guest_id;
const thai = ppl.find((x) => x.full_name.startsWith("Somchai")).guest_id;
await sb.rpc("save_tm30_info", { p_reservation: rid, p_guest: anna, p: { first_name: "Anna", last_name: "Alpha", gender: "F", birth_date: "1990-01-01", nationality: "DEU", passport_no: "PX0001111", entry_date: plus(-1) } });
await page.goto(`${BASE}/bookings/${rid}`);
await page.getByRole("button", { name: "✓ เช็กอินแล้ว (บันทึกเวลาจริง)" }).click();
await page.waitForURL(/ok=1/);

// 1. Dashboard and the person's page
await page.goto(BASE + "/tm30/documents");
let txt = await main();
ok(/รอ Passport 2/.test(txt) && /ไม่ต้องแจ้ง ตม\.30 1/.test(txt), "counts: two wait for a passport, the Thai guest needs no TM.30");
ok(txt.includes("Anna Alpha") && txt.includes("Ben Beta") && !txt.includes("Somchai"), "the list shows each foreign guest on their own row");
await page.getByText("Anna Alpha").click();
await page.waitForURL(new RegExp(`/tm30/${rid}/${anna}`));
ok(await status() === "wait_passport" && await page.getByRole("button", { name: "รวมเอกสาร Passport + TM.30" }).isDisabled(), "no files yet: waiting for the passport and the PDF button is off");
await page.setInputFiles("#add-passport", { name: "p.png", mimeType: "image/png", buffer: passportPng });
await page.locator('[data-doc-status="wait_report"]').waitFor({ timeout: 15000 });
ok(true, "adding the passport photo moves the person to 'TM.30 to report'");

// 2. Reported, the file comes later
await page.getByText("แจ้งแล้ว แต่ยังไม่มีไฟล์").click();
await page.locator('form:has(#reported_at) button').click();
await page.waitForURL(/ok=1/);
ok(await status() === "wait_result", "reported without a file: waiting for the file, not complete");
await page.goto(BASE + "/");
ok((await main()).includes("แจ้ง ตม.30 แล้ว รอแนบหลักฐาน 1 คน"), "home reminds that a file is missing");
await page.goto(BASE + "/tm30");
ok((await main()).includes("แจ้งแล้ว รอแนบหลักฐาน (1)"), "the TM.30 page lists it apart from 'reported'");

// 3. One result for two people, with a stranger on it
await page.goto(`${BASE}/tm30/attach?stay=${rid}&guest=${anna}`);
ok(await page.locator('input[type=checkbox]:checked').count() === 1, "the person is already chosen when coming from their page");
await page.getByText("Ben Beta").click();
await page.setInputFiles("#result-file", { name: "r.pdf", mimeType: "application/pdf", buffer: resultPdf });
await page.locator("[data-result-page] img").waitFor({ timeout: 20000 });
await page.getByText("ในไฟล์มีชื่อคนอื่นที่ไม่ได้เลือกด้วย").click();
await page.check("#is_result"); await page.check("#is_theirs");
const saveBtn = page.getByRole("button", { name: "บันทึก แจ้งสำเร็จแล้ว" });
ok(await saveBtn.isDisabled(), "cannot save until every person on the file is marked");
const mark = async (y0, y1) => {
  await page.locator("[data-result-page]").evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 60));
  const b = await page.locator("[data-result-page]").boundingBox();
  await page.mouse.move(b.x + b.width * 0.04, b.y + b.height * y0); await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * ((y0 + y1) / 2)); await page.mouse.move(b.x + b.width * 0.96, b.y + b.height * y1); await page.mouse.up();
};
await mark(0.195, 0.285); await mark(0.395, 0.485); await mark(0.595, 0.685);
ok(await page.locator("[data-box]").count() === 3, "three boxes drawn, one per person");
await shot("gd1-attach");
await saveBtn.click();
await page.waitForURL(/\/tm30\/documents\?ok=1/, { timeout: 20000 });
txt = await main();
ok(/เอกสารครบถ้วน 1/.test(txt) && /รอ Passport 1/.test(txt), "Anna is complete; Ben still needs a passport photo");
await shot("gd2-documents");

// 4. Side by side, then the combined PDF
await page.goto(`${BASE}/tm30/${rid}/${anna}`);
ok(await status() === "complete", "the page says complete");
await page.getByRole("button", { name: "เปิดดูเอกสารคู่กัน" }).click();
await page.locator('[data-pane="result"] img').waitFor({ timeout: 20000 });
const [pa, pb] = [await page.locator('[data-pane="passport"] img').boundingBox(), await page.locator('[data-pane="result"] img').boundingBox()];
ok(pa && pb && Math.abs(pa.y - pb.y) < 5 && pb.x > pa.x + pa.width - 1, "passport and result are side by side on a phone");
await shot("gd3-pair");
await page.getByRole("button", { name: "รวมเอกสาร Passport + TM.30" }).click();
await page.locator("[data-pdf-ready]").waitFor({ timeout: 20000 });
await shot("gd4-pdf");
const [dl] = await Promise.all([page.waitForEvent("download"), page.locator("[data-pdf-download]").click()]);
const file = readFileSync(await dl.path());
if (process.env.SHOTS_DIR) await dl.saveAs(`${SHOTS}/gd-combined.pdf`);
const look = await page.evaluate(async (b64) => {
  const lib = await import("/pdfjs/pdf.min.mjs"); lib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  const doc = await lib.getDocument({ data: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) }).promise;
  const p = await doc.getPage(2), v = p.getViewport({ scale: 1 }), c = document.createElement("canvas");
  c.width = v.width; c.height = v.height;
  await p.render({ canvas: c, canvasContext: c.getContext("2d"), viewport: v }).promise;
  const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let yellow = 0, black = 0;
  for (let i = 0; i < d.length; i += 4) { if (d[i] > 230 && d[i + 1] > 180 && d[i + 2] < 130) yellow++; if (d[i] + d[i + 1] + d[i + 2] < 30) black++; }
  let text = ""; for (let i = 1; i <= doc.numPages; i++) text += (await (await doc.getPage(i)).getTextContent()).items.map((x) => x.str).join("");
  return { pages: doc.numPages, yellow, black, text };
}, file.toString("base64"));
ok(look.pages === 2, "the PDF has two pages: passport, then the result", String(look.pages));
ok(look.yellow > 5000 && look.black > look.yellow * 1.6 && look.black < look.yellow * 3, "page 2: Anna's row is visible, the two other rows are black", JSON.stringify(look));
ok(look.text === "" && !file.includes("STRANGER") && !file.includes("BETA"), "no hidden text of other people is left in the PDF");
ok(/Anna-Alpha/.test(dl.suggestedFilename()) && dl.suggestedFilename().endsWith("Passport-TM30.pdf"), "the file name says whose it is", dl.suggestedFilename());
await page.waitForTimeout(500);
const { data: log } = await sb.from("audit_logs").select("action").eq("property_id", prop).in("action", ["guest_doc_view", "guest_doc_pdf", "guest_pdf_download"]);
ok(log.filter((x) => x.action === "guest_doc_view").length === 2 && log.filter((x) => x.action === "guest_doc_pdf").length === 2 && log.some((x) => x.action === "guest_pdf_download"), "viewing, combining and downloading are all logged", JSON.stringify(log));
await page.goto(BASE + "/settings/audit?e=stay_documents");
ok((await main()).includes("ดาวน์โหลด PDF"), "the owner reads it in the change history");

// 5. The other person, the Thai guest, a wrong file
await page.goto(`${BASE}/tm30/${rid}/${ben}`);
await page.setInputFiles("#add-passport", { name: "p.png", mimeType: "image/png", buffer: passportPng });
await page.locator('[data-doc-status="complete"]').waitFor({ timeout: 15000 });
ok(true, "Ben's passport photo completes his own file");
await page.goto(`${BASE}/tm30/${rid}/${thai}`);
ok(await status() === "not_required" && await page.locator("[data-doc-pair]").count() === 0, "the Thai guest's page asks for no passport and no TM.30");
const { data: rid2 } = await sb.rpc("save_reservation", { p_property: prop, p: { channel: "direct", room_id: room, check_in_date: plus(-40), check_out_date: plus(-38), adults: 1, primary_guest: { full_name: "Anna Alpha (ทดสอบ)", nationality: "DEU" } } });
const again = (await sb.from("reservation_guests").select("guest_id").eq("reservation_id", rid2).single()).data.guest_id;
await sb.rpc("save_tm30_info", { p_reservation: rid2, p_guest: again, p: { nationality: "DEU", passport_no: "PX0001111", entry_date: plus(-41) } });
await page.goto(`${BASE}/tm30/attach?stay=${rid2}&guest=${again}`);
await page.setInputFiles("#result-file", { name: "r.pdf", mimeType: "application/pdf", buffer: resultPdf });
await page.locator("[data-result-page] img").waitFor({ timeout: 20000 });
await page.check("#is_result"); await page.check("#is_theirs");
await saveBtn.click();
await page.locator("main .err").waitFor();
ok((await main()).includes("เคยแนบให้คนอื่นหรือรอบพักอื่นแล้ว"), "a file already used for another stay is refused in plain Thai");
await page.setInputFiles("#result-file", { name: "r.png", mimeType: "image/png", buffer: resultPng });
await page.locator("[data-result-page] img").waitFor({ timeout: 20000 });
ok(!(await page.locator("#is_result").isChecked()) && !(await page.locator("#is_theirs").isChecked()), "choosing another file clears both confirmations");
await page.goto(`${BASE}/tm30/${rid2}/${again}`);
ok((await page.locator("[data-other-stays]").innerText()).includes("(1)") && await status() === "wait_passport", "a returning guest: own empty file for this stay, the other stay is linked");

// 6. Search
const names = async (qs) => { await page.goto(`${BASE}/tm30/documents?${qs}`); return page.locator("[data-doc-list] li").count(); };
ok(await names("q=anna") === 2 && await names("q=HMMOCK01") === 3 && await names("room=101") === 0 && await names("q=anna&status=complete") === 1 && await names(`day=${today}`) === 2 && await names(`day=${plus(-39)}`) === 1
  && await names(`month=${plus(-39).slice(0, 7)}`) === 1, "search by name, booking, room, status, day and month");

// 7. Owner removes a wrong result; retention setting; signed-out
await page.goto(`${BASE}/tm30/${rid}/${anna}`);
await page.getByText("เพิ่มหรือเปลี่ยนเอกสาร").click(); await page.getByText("ลบไฟล์ที่แนบผิด").click();
await page.selectOption('select[name="doc"]', { label: "หลักฐาน ตม.30" }); await page.fill('input[name="reason"]', "ทดสอบลบ");
await page.getByRole("button", { name: "ลบไฟล์นี้" }).click();
await page.waitForURL(/ok=1/);
ok(await status() === "wait_result", "without its result the status goes back to 'file needed'");
await page.goto(BASE + "/tm30/documents");
await page.getByText("ระยะเวลาเก็บเอกสาร").click(); await page.fill("#photo_days", "45");
await page.getByRole("button", { name: "บันทึกระยะเวลา" }).click();
await page.waitForURL(/ok=1/);
ok((await sb.rpc("id_photo_status", { p_property: prop })).data.photo_days === 45, "the owner can change how long photos are kept");
const { data: link } = await sb.rpc("create_checkin_link", { p_kind: "daily", p_stay: rid, p_guests: 1, p_days: 2 });
await page.goto(`${BASE}/checkin/${link.token}`);
ok((await page.locator("body").innerText()).includes("ภายใน 75 วันหลังเช็กเอาต์"), "the guest's privacy notice follows the setting (45 + 30 days of backups)");
const doc = (await sb.from("stay_documents").select("id,file_id").eq("guest_id", ben).eq("kind", "passport").single()).data;
const anon = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });
ok((await anon.rpc("guest_doc_open", { p_doc: doc.id, p_purpose: "view" })).error && (await fetch(`${BASE}/api/file/${doc.file_id}`, { redirect: "manual" })).status !== 200, "signed out, no document opens");
ok(outside.length === 0, "nothing was sent to an outside site", [...new Set(outside)].join(","));
ok(errors.length === 0, "no browser errors", errors.slice(0, 3).join(" | "));

await browser.close();
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok || !r.detail ? "" : ` [${r.detail}]`}`);
console.log(`${results.filter((r) => r.ok).length}/${results.length} passed`);
process.exit(results.every((r) => r.ok) ? 0 : 1);

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readXlsx } from "../../src/lib/xlsx.ts";
import { parseMonthLabel, readMonthlyWorkbook } from "../../src/lib/excel-monthly.ts";

const buf = readFileSync(new URL("../fixtures/mock-month.xlsx", import.meta.url));

test("reads sheets, hidden flag and cell values from a mock workbook", () => {
  const sheets = readXlsx(buf);
  assert.deepEqual(sheets.map((s) => s.name), ["PRINT", "ฐานข้อมูลผู้เช่า", "Sheet5"]);
  assert.equal(sheets[2].hidden, true);
  const t = sheets[1];
  assert.equal(t.rows[3][0], "ห้อง");
  assert.equal(t.rows[5][2], "ผู้เช่าทดสอบ & หนึ่ง");   // XML entities decoded
  assert.equal(t.rows[5][11], "หมายเหตุ <ทดสอบ>");
  assert.equal(t.rows[4][6], 1000);
});

test("Thai / English month labels", () => {
  assert.equal(parseMonthLabel("ธันวาคม 2569"), "2026-12-01");
  assert.equal(parseMonthLabel("มกราคม 2569.xlsx"), "2026-01-01");
  assert.equal(parseMonthLabel("December 2026"), "2026-12-01");
  assert.equal(parseMonthLabel("สรุป"), null);
});

test("maps the tenant sheet to import rows (name and address only for the owner-only old-bill copy)", () => {
  const r = readMonthlyWorkbook(readXlsx(buf), "ธันวาคม 2569.xlsx");
  assert.equal(r.month, "2026-12-01");
  assert.deepEqual(r.problems, []);
  assert.equal(r.rows.length, 3);
  const [a, b, c] = r.rows;
  assert.equal(a.room, "101"); assert.equal(a.tenant_name, undefined); assert.equal(a.e_curr, "1080");
  assert.equal(b.rent, "3100"); assert.equal(b.total, undefined);          // formula with no saved value -> empty, never guessed
  assert.equal(typeof (b.address ?? ""), "string");                         // kept for printing old bills (legacy_bills, owner only)
  assert.equal(c.total, "3410");
  assert.equal(r.fileTotal, 3410);
});

test("file name month that disagrees with the sheet is reported", () => {
  const r = readMonthlyWorkbook(readXlsx(buf), "พฤศจิกายน 2569.xlsx");
  assert.equal(r.month, "2026-12-01");
  assert.equal(r.problems.length, 1);
});

test("rejects a file that is not xlsx", () => {
  assert.throws(() => readXlsx(Buffer.from("hello")), /not an xlsx/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { bahtText, parseMoney, toCsv } from "../../src/lib/money.ts";

test("Thai amount in words", () => {
  assert.equal(bahtText(0), "ศูนย์บาทถ้วน");
  assert.equal(bahtText(1), "หนึ่งบาทถ้วน");
  assert.equal(bahtText(11), "สิบเอ็ดบาทถ้วน");
  assert.equal(bahtText(21), "ยี่สิบเอ็ดบาทถ้วน");
  assert.equal(bahtText(101), "หนึ่งร้อยเอ็ดบาทถ้วน");
  assert.equal(bahtText(1250.5), "หนึ่งพันสองร้อยห้าสิบบาทห้าสิบสตางค์");
  assert.equal(bahtText("3492.07"), "สามพันสี่ร้อยเก้าสิบสองบาทเจ็ดสตางค์");
  assert.equal(bahtText(0.25), "ยี่สิบห้าสตางค์");
  assert.equal(bahtText(1000001), "หนึ่งล้านเอ็ดบาทถ้วน");
  assert.equal(bahtText(21000000), "ยี่สิบเอ็ดล้านบาทถ้วน");
});

test("money input", () => {
  assert.equal(parseMoney("1,250.50"), "1250.50");
  assert.equal(parseMoney("฿ 300"), "300");
  assert.equal(parseMoney("10.555"), null);
  assert.equal(parseMoney("0"), null);
  assert.equal(parseMoney("-5"), null);
  assert.equal(parseMoney("abc"), null);
});

test("CSV for Excel", () => {
  const csv = toCsv([["a", "b,c"], ["=cmd()", -12.5, null]]);
  assert.ok(csv.startsWith("\uFEFF"));
  assert.ok(csv.includes('"b,c"'));
  assert.ok(csv.includes("'=cmd()"));
  assert.ok(csv.includes(",-12.5,"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDigit, findMrzLines, parseMrz, splitGiven } from "../../src/lib/mrz.ts";

// ICAO 9303 specimen (fictional person, country "UTO")
const L1 = "P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<";
const L2 = "L898902C36UTO7408122F1204159ZE184226B<<<<<10";
const now = new Date("2026-12-21T00:00:00Z");

test("check digits follow ICAO 7-3-1", () => {
  assert.equal(checkDigit("L898902C3"), 6);
  assert.equal(checkDigit("740812"), 2);
  assert.equal(checkDigit("120415"), 9);
});

test("parses the ICAO specimen", () => {
  const r = parseMrz(L1, L2, now)!;
  assert.equal(r.surname, "ERIKSSON");
  assert.equal(r.given, "ANNA MARIA");
  assert.deepEqual(r.passport_no, { value: "L898902C3", ok: true });
  assert.deepEqual(r.nationality, { value: "UTO", ok: true });
  assert.deepEqual(r.birth_date, { value: "1974-08-12", ok: true });
  assert.deepEqual(r.expiry_date, { value: "2012-04-15", ok: true });
  assert.deepEqual(r.gender, { value: "F", ok: true });
  assert.equal(r.all_ok, true);
  assert.deepEqual(splitGiven(r.given), { first: "ANNA", middle: "MARIA" });
});

test("fixes OCR look-alikes in digit fields and flags a wrong check digit", () => {
  const noisy = L2.replace("740812", "74O8I2");
  assert.equal(parseMrz(L1, noisy, now)!.birth_date.value, "1974-08-12");
  const bad = parseMrz(L1, L2.replace("7408122", "7408123"), now)!;
  assert.equal(bad.birth_date.ok, false);
  assert.equal(bad.all_ok, false);
});

test("Germany D<< becomes DEU; non-passport is refused", () => {
  const de = parseMrz("P<D<<MUSTERMANN<<ERIKA<<<<<<<<<<<<<<<<<<<<<<", "C01X00T478D<<6408125F2702283<<<<<<<<<<<<<<<4", now)!;
  assert.equal(de.nationality.value, "DEU");
  assert.equal(de.issuing_country.value, "DEU");
  assert.equal(parseMrz("I" + L1.slice(1), L2, now), null);
});

test("finds the two lines inside noisy OCR text", () => {
  const text = `PASSPORT\nsome words here\n${L1.slice(0, 20)} ${L1.slice(20)}\n${L2}\n`;
  assert.deepEqual(findMrzLines(text), [L1, L2]);
  assert.equal(findMrzLines("nothing here"), null);
});

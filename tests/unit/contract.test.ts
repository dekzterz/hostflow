import { test } from "node:test";
import assert from "node:assert/strict";
import { contractClauses, type ContractData } from "../../src/lib/contract-template.ts";

const base: ContractData = {
  lang: "th", renewal: false, room: "999", floor: 9, tenant: "Test Tenant", tenantAddress: null, coTenants: [],
  landlord: null, landlordAddress: null, buildingName: "Test Building", buildingAddress: null, place: null,
  termMonths: null, start: "2026-10-01", end: "2026-12-31", rent: 3200, deposit: 3200, dueDay: 5,
  waterMode: "per_person", waterFlat: null, waterPerPerson: 100, electric: 6, common: null,
  utilityNoticeDay: 25, noticeDays: 30, earlyExitForfeit: true, signedOn: "2026-10-01",
};
const text = (d: ContractData) => contractClauses(d).flatMap((c) => c.body).join("\n");

test("confirmed facts print as written: due day 5, water 100 per person", () => {
  const s = text(base);
  assert.match(s, /วันที่ 5 ของทุกเดือน/);
  assert.match(s, /คนละ 100 บาท/);
  assert.match(s, /3,200 บาท/);
});

test("unconfirmed start date and deposit print as blanks, never as a guess or 0", () => {
  const s = text({ ...base, start: null, deposit: null, signedOn: null });
  assert.doesNotMatch(s, /1 ตุลาคม/);
  assert.doesNotMatch(s, /เงินประกันจำนวน 0 บาท/);
  assert.match(s, /เงินประกันจำนวน …+ บาท/);
  const en = text({ ...base, lang: "en", start: null, deposit: null, signedOn: null });
  assert.match(en, /security deposit of …+ baht/);
});

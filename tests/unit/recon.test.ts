import { test } from "node:test";
import assert from "node:assert/strict";
import { normName, openIssues, roomIssues, samePerson, summary, type ReconRow } from "../../src/lib/recon.ts";

const base = (o: Partial<ReconRow> = {}): ReconRow => ({
  room: "301", room_id: "r", floor: 3, rental_mode: "monthly", room_status: "active", room_rent: 3500,
  lease: { id: "l", lease_no: "L1", status: "active", tenant_name: "นางสาวทดสอบ หนึ่ง", monthly_rent: "3500.00", start_date: "2026-08-01",
    end_date: null, occupants: null, people: 1, deposit_amount: "0.00", deposit_received: 0, pending: ["start_date", "deposit_amount", "deposit_received", "occupants"] },
  meter: null, excel: null, contracts: [], decisions: [], ...o,
});
const fields = (r: ReconRow) => roomIssues(r, "2026-12-19").map((i) => i.field);

test("names match without titles and spaces", () => {
  assert.equal(normName("นางสาว ทดสอบ  หนึ่ง"), "ทดสอบหนึ่ง");
  assert.ok(samePerson("น.ส.ทดสอบ หนึ่ง", "นางสาวทดสอบ หนึ่ง"));
  assert.ok(!samePerson("ทดสอบ หนึ่ง", "ทดสอบ สอง"));
  assert.ok(!samePerson("", "ทดสอบ"));
});

test("imported lease with no evidence: start date, occupants, deposit stay pending (never guessed)", () => {
  const i = roomIssues(base(), "2026-12-19");
  const s = i.find((x) => x.field === "start_date")!;
  assert.equal(s.suggest, undefined);
  assert.deepEqual(fields(base()).sort(), ["deposit_amount", "deposit_received", "occupants", "start_date"]);
});

test("Excel with another tenant and another rent", () => {
  const r = base({ excel: { ref: "dec.xlsx", as_of: "2026-12-01", tenant_name: "นายคนใหม่ ทดสอบ", monthly_rent: 3600, meter_curr: 29699 } });
  const i = roomIssues(r, "2026-12-19");
  assert.ok(i.some((x) => x.field === "tenant" && x.excel === "นายคนใหม่ ทดสอบ"));
  const rent = i.find((x) => x.field === "monthly_rent")!;
  assert.deepEqual(rent.suggest, { choice: "excel", value: "3600" });
  assert.ok(i.some((x) => x.field === "meter"));
});

test("contract of the current tenant gives suggestions; expired contract is flagged", () => {
  const r = base({
    excel: { ref: "dec.xlsx", as_of: "2026-12-01", tenant_name: "ทดสอบ หนึ่ง", monthly_rent: 3500 },
    contracts: [{ ref: "R301.doc", as_of: "2026-06-01", tenant_name: "น.ส.ทดสอบ หนึ่ง", start_date: "2026-06-01", end_date: "2026-08-31", monthly_rent: 3500, deposit_amount: 3500 }],
  });
  const i = roomIssues(r, "2026-12-19");
  assert.deepEqual(i.find((x) => x.field === "start_date")!.suggest, { choice: "contract", value: "2026-06-01" });
  assert.deepEqual(i.find((x) => x.field === "deposit_amount")!.suggest, { choice: "contract", value: "3500" });
  assert.ok(i.some((x) => x.field === "end_date" && x.th.includes("หมดอายุ")));
  assert.ok(!i.some((x) => x.field === "tenant"));
});

test("newest contract for someone else is reported, not used", () => {
  const r = base({ contracts: [{ ref: "R301-old.doc", as_of: "2026-10-01", tenant_name: "คนอื่น ทดสอบ", start_date: "2026-10-01", deposit_amount: 3600 }] });
  const i = roomIssues(r, "2026-12-19");
  assert.ok(i.some((x) => x.field === "tenant" && x.contract?.includes("R301-old.doc")));
  assert.equal(i.find((x) => x.field === "start_date")!.suggest, undefined);
});

test("vacant room with rent in Excel (e.g. storage) is a room-status question", () => {
  const r = base({ lease: null, rental_mode: "storage", room_status: "inactive", excel: { ref: "dec.xlsx", as_of: "2026-12-01", monthly_rent: 2600, meter_curr: 7274 } });
  assert.ok(fields(r).includes("room_status"));
});

test("decided fields are closed; summary counts rooms", () => {
  const r = base({ decisions: [{ id: "d", field: "occupants", choice: "custom", value: "2", note: null, applied_at: null, decided_at: "x" }] });
  assert.ok(!openIssues(r, "2026-12-19").some((x) => x.field === "occupants"));
  const ok = base({ lease: { ...base().lease!, occupants: 1, pending: [], deposit_received: 3500 } });
  const s = summary([r, ok, base({ lease: null })], "2026-12-19");
  assert.deepEqual(s, { rooms: 3, ok: 1, confirm: 1, vacant: 1, storage: 0, other: 0, items: 3 });
});

test("storage and daily rooms are never counted as vacant", () => {
  const store = base({ lease: null, rental_mode: "storage", room_status: "inactive" });
  const daily = base({ lease: null, rental_mode: "daily", room_status: "active" });
  const s = summary([store, daily], "2026-12-19");
  assert.equal(s.vacant, 0);
  assert.equal(s.storage, 1);
  assert.equal(s.other, 1);
});

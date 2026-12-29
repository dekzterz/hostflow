import { test } from "node:test";
import assert from "node:assert/strict";
import { costRate, cycleStep, meterFlag, nextRoom, photoStats, photoWarning, unitCost, unitsUsed, type RoundRoom } from "../../src/lib/meter.ts";

const L = { high_factor: 2, low_factor: 0.3, max_units: 2000 };

test("units: normal month and meter replacement", () => {
  assert.equal(unitsUsed(1300, 1350, null), 50);
  assert.equal(unitsUsed(1300, 40, { old_final: 1320, new_start: 0 }), 60);
  assert.equal(unitsUsed(66, 146, null), 80);
  assert.equal(unitsUsed(null, 100, null), null);
  assert.equal(unitsUsed(1300, null, null), null);
  assert.equal(unitsUsed(1300, 1250, null), -50);
});

test("flags match the database rules", () => {
  assert.equal(meterFlag(-50, 100, true, L), "lower");
  assert.equal(meterFlag(0, 100, true, L), "zero");
  assert.equal(meterFlag(0, null, false, L), null);
  assert.equal(meterFlag(300, 100, true, L), "high");
  assert.equal(meterFlag(10, 100, true, L), "low");
  assert.equal(meterFlag(50, 100, true, L), null);
  assert.equal(meterFlag(2500, null, true, L), "high");
  assert.equal(meterFlag(1500, null, true, L), null);
});

test("photo check: dark and blurry", () => {
  const flat = new Array(100).fill(20);
  assert.equal(photoWarning(...Object.values(photoStats(flat, 10, 10)) as [number, number]), "dark");
  const grey = new Array(100).fill(150);
  assert.equal(photoWarning(...Object.values(photoStats(grey, 10, 10)) as [number, number]), "blurry");
  const sharp = Array.from({ length: 100 }, (_, i) => ((i + Math.floor(i / 10)) % 2 ? 250 : 60));
  assert.equal(photoWarning(...Object.values(photoStats(sharp, 10, 10)) as [number, number]), null);
});

test("next room: after the current one, wraps around, skips done and vacant", () => {
  const r = (code: string, required: boolean, done: boolean) => ({ code, required, reading_id: done ? "x" : null }) as RoundRoom;
  const rooms = [r("102", true, true), r("104", true, false), r("105", false, false), r("201", true, false)];
  assert.equal(nextRoom(rooms, "104")?.code, "201");
  assert.equal(nextRoom(rooms, "201")?.code, "104");
  assert.equal(nextRoom(rooms, null)?.code, "104");
  assert.equal(nextRoom([r("102", true, true)], null), null);
});

test("cycle: read on 24, bill on 25, due on 5", () => {
  const c = { read_day: 24, bill_day: 25, due_day: 5 };
  assert.equal(cycleStep(24, c), "read");
  assert.equal(cycleStep(27, c), "bill");
  assert.equal(cycleStep(3, c), "due");
  assert.equal(cycleStep(15, c), null);
});

test("groups and billing readiness: daily / storage rooms never block bills", async () => {
  const { groupOf, billingReady } = await import("../../src/lib/meter.ts");
  assert.equal(groupOf("flex"), "monthly");
  assert.equal(groupOf("daily"), "daily");
  assert.equal(groupOf("storage"), "storage");
  assert.equal(billingReady({ billing_required: 23, billing_done: 23 }), true);
  assert.equal(billingReady({ billing_required: 23, billing_done: 22 }), false);
  assert.equal(billingReady({ billing_required: 0, billing_done: 0 }), false);
});

test("owner's cost per unit: this month's bill, then the estimate, then the newest earlier bill", () => {
  const bills = [{ period_month: "2026-11-01", units: "1000", amount: "4000" }, { period_month: "2026-12-01", units: 3000, amount: 13500 }, { period_month: "2027-02-01", units: 1, amount: 99 }];
  assert.deepEqual(costRate("2026-12", bills, 5), { rate: 4.5, from: "bill", month: "2026-12" });
  assert.deepEqual(costRate("2027-01", bills, "5"), { rate: 5, from: "estimate", month: "2027-01" });
  const r = costRate("2027-01", bills, null);
  assert.deepEqual(r, { rate: 4.5, from: "last_bill", month: "2026-12" });
  assert.equal(costRate("2027-01", [], null), null);
  assert.equal(costRate("2027-01", [{ period_month: "2026-12-01", units: 0, amount: 10 }], null), null);
  assert.equal(unitCost(66, r), 297);
  assert.equal(unitCost(0, r), 0);
  assert.equal(unitCost(null, r), null);
  assert.equal(unitCost(-3, r), null);
  assert.equal(unitCost(66, null), null);
});

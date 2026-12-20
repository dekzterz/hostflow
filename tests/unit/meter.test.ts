import { test } from "node:test";
import assert from "node:assert/strict";
import { cycleStep, meterFlag, nextRoom, photoStats, photoWarning, unitsUsed, type RoundRoom } from "../../src/lib/meter.ts";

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

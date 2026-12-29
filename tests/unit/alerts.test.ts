import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAlerts, dueState, sortAlerts, tm30Due, bangkokLocal } from "../../src/lib/alerts.ts";

const round = { required: 23, done: 18, read_day: 24, bill_day: 25, due_day: 5, draft_bills: 0, billing_ready: false };

test("TM.30 is due 24 hours after arrival, in Bangkok time", () => {
  assert.equal(tm30Due({ check_in: "2026-12-20", arrived_at: "2026-12-20T07:30:00Z" }), "2026-12-21T14:30");
  assert.equal(tm30Due({ check_in: "2026-12-20", arrived_at: null }), "2026-12-21T14:00");
  assert.equal(bangkokLocal(new Date("2026-12-31T17:05:00Z")), "2027-01-01T00:05");
});

test("meter alert appears from the reading day while rooms are left, due that day", () => {
  assert.equal(buildAlerts({ today: "2026-12-23", round, openingStockConfirmed: true }).length, 0);
  const a = buildAlerts({ today: "2026-12-24", round, openingStockConfirmed: true });
  assert.equal(a[0].key, "meter:2026-12");
  assert.equal(a[0].due, "2026-12-24T23:59");
  assert.equal(buildAlerts({ today: "2026-12-24", round: { ...round, done: 23 }, openingStockConfirmed: true }).length, 0);
});

test("TM.30 late is red and comes first", () => {
  const a = buildAlerts({ today: "2026-12-24", round, openingStockConfirmed: false,
    tm30: [{ check_in: "2026-12-22", arrived_at: null, status: "overdue" }] });
  const s = sortAlerts(a, "2026-12-24T10:00");
  assert.equal(s[0].tone, "bad");
  assert.equal(s[0].due, "2026-12-23T14:00");
  assert.equal(s.at(-1)!.key, "opening-stock");
});

test("payment-due alert only up to the due day and only when money is owed", () => {
  const ov = { slips: 0, checkins: 0, drafts: 0, leases_ending: 0, receivable_monthly: 4490 };
  assert.ok(buildAlerts({ today: "2026-12-05", round, overview: ov, openingStockConfirmed: true }).some((x) => x.key === "due:2026-12"));
  assert.ok(!buildAlerts({ today: "2026-12-06", round, overview: ov, openingStockConfirmed: true }).some((x) => x.key === "due:2026-12"));
  assert.ok(!buildAlerts({ today: "2026-12-05", round, overview: { ...ov, receivable_monthly: 0 }, openingStockConfirmed: true }).length);
});

test("keys change when the count changes, so a new slip shows again", () => {
  const ov = { slips: 2, checkins: 0, drafts: 0, leases_ending: 0, receivable_monthly: 0 };
  const k1 = buildAlerts({ today: "2026-12-10", overview: ov, openingStockConfirmed: true })[0].key;
  const k2 = buildAlerts({ today: "2026-12-10", overview: { ...ov, slips: 3 }, openingStockConfirmed: true })[0].key;
  assert.notEqual(k1, k2);
  assert.match(k1, /^[a-z0-9][a-z0-9:_-]{0,79}$/);
});

test("due state", () => {
  assert.equal(dueState(null, "2026-12-24T10:00"), "none");
  assert.equal(dueState("2026-12-24T09:00", "2026-12-24T10:00"), "overdue");
  assert.equal(dueState("2026-12-24T23:59", "2026-12-24T10:00"), "today");
  assert.equal(dueState("2026-12-25T23:59", "2026-12-24T10:00"), "later");
});

test("nationality unknown is its own alert, never a TM.30 alert", () => {
  const a = buildAlerts({ today: "2026-12-21", nationalityUnknown: 23, tm30: [], openingStockConfirmed: true });
  assert.equal(a.length, 1);
  assert.equal(a[0].href, "/tm30#nationality");
  assert.equal(a[0].tone, "info");
  assert.ok(!a.some((x) => x.key.startsWith("tm30:")));
  assert.equal(buildAlerts({ today: "2026-12-21", nationalityUnknown: 0, openingStockConfirmed: true }).length, 0);
});

test("Excel cycle: on the 24th the meter alert is for next month's bills", () => {
  const a = buildAlerts({ today: "2026-12-24", round: { ...round, month: "2027-01" }, openingStockConfirmed: true });
  assert.equal(a[0].key, "meter:2027-01");
  assert.equal(a[0].due, "2026-12-24T23:59");
  const b = buildAlerts({ today: "2026-12-25", round: { ...round, month: "2027-01", done: 23, draft_bills: 23, billing_ready: true }, openingStockConfirmed: true });
  assert.equal(b[0].href, "/monthly/bills?month=2027-01");
});

test("TM.30 reported without a file has its own reminder", () => {
  const list = buildAlerts({ today: "2026-12-29", tm30: [], tm30Waiting: 2, round: null, overview: null, openingStockConfirmed: true });
  assert.equal(list.length, 1);
  assert.equal(list[0].href, "/tm30/attach");
  assert.match(list[0].title[0], /รอแนบหลักฐาน 2 คน/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { cashIncome, depositNet, earned, isEmpty, netCash, operatingCash, periodEnd, presets, validDate } from "../../src/lib/finance-range.ts";

const f = { cash_airbnb: "2040", cash_direct: 0, cash_monthly: "5851.61", refunds: 100, expenses: "250.5",
  deposits_in: 6200, deposits_out: 2900, airbnb_gross: 2400, airbnb_fee: 360, monthly_billed: "5851.61", other_income: 300 };

test("cash and earned stay apart; deposits are in net cash only", () => {
  assert.equal(cashIncome(f), 7891.61);
  assert.equal(operatingCash(f), 7541.11);
  assert.equal(depositNet(f), 3300);
  assert.equal(netCash(f), 10841.11);
  assert.equal(earned(f), 8191.61);           // 2,040 Airbnb net + 5,851.61 billed + 300 cleaning charge
});

test("empty periods are recognised", () => {
  assert.equal(isEmpty({}), true);
  assert.equal(isEmpty({ expenses: "0.00" }), true);
  assert.equal(isEmpty({ expenses: "1" }), false);
});

test("period end: week ends Sunday, month/year end, clipped to the range end", () => {
  assert.equal(periodEnd("2026-12-03", "week", "2026-12-31"), "2026-12-06");   // Thursday -> Sunday
  assert.equal(periodEnd("2026-12-07", "week", "2026-12-31"), "2026-12-13");   // Monday -> Sunday
  assert.equal(periodEnd("2026-12-28", "week", "2026-12-31"), "2026-12-31");   // clipped
  assert.equal(periodEnd("2027-02-01", "month", "2027-12-31"), "2027-02-28");
  assert.equal(periodEnd("2026-06-15", "year", "2030-01-01"), "2026-12-31");
  assert.equal(periodEnd("2026-12-20", "day", "2026-12-31"), "2026-12-20");
});

test("quick ranges and date checks", () => {
  const p = Object.fromEntries(presets("2027-01-15").map((x) => [x.key, x]));
  assert.deepEqual([p["7d"].from, p["7d"].to], ["2027-01-09", "2027-01-15"]);
  assert.deepEqual([p.last_month.from, p.last_month.to], ["2026-12-01", "2026-12-31"]);
  assert.deepEqual([p.last_year.from, p.last_year.to], ["2026-01-01", "2026-12-31"]);
  assert.equal(validDate("2026-02-28"), true);
  assert.equal(validDate("2026-02-30"), false);
  assert.equal(validDate("2026-1-5"), false);
  assert.equal(validDate(undefined), false);
});

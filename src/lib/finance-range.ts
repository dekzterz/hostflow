// Date-range financial report: shared types and small helpers (pure, unit-tested).
import { addDays } from "./booking.ts";

export type Group = "day" | "week" | "month" | "year";
export const GROUPS: Group[] = ["day", "week", "month", "year"];

/** One period (or the totals). Missing keys mean 0. Cash and earned numbers are never mixed. */
export type Fig = Partial<Record<
  | "cash_airbnb" | "cash_direct" | "cash_monthly" | "cash_other" | "refunds" | "deposits_in" | "deposits_out" | "expenses"
  | "airbnb_gross" | "airbnb_fee" | "direct_gross" | "monthly_billed" | "other_income", number | string>>;
export type RangeReport = { from: string; to: string; group: Group; rows: (Fig & { start: string })[]; totals: Fig; missing_price: number };

export const v = (f: Fig, k: keyof Fig) => Number(f[k] ?? 0);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Money in from rent, bookings and other cash income (deposits not included). */
export const cashIncome = (f: Fig) => r2(v(f, "cash_airbnb") + v(f, "cash_direct") + v(f, "cash_monthly") + v(f, "cash_other"));
/** Income minus refunds and expenses: what the business itself made in cash. */
export const operatingCash = (f: Fig) => r2(cashIncome(f) - v(f, "refunds") - v(f, "expenses"));
/** Deposits held for tenants: in minus out (owed back, not income). */
export const depositNet = (f: Fig) => r2(v(f, "deposits_in") - v(f, "deposits_out"));
/** All cash that really moved in the period, deposits included. */
export const netCash = (f: Fig) => r2(operatingCash(f) + depositNet(f));
/** Earned by bookings (by night) + billed to monthly tenants + other income. Not cash. */
export const earned = (f: Fig) => r2(v(f, "airbnb_gross") - v(f, "airbnb_fee") + v(f, "direct_gross") + v(f, "monthly_billed") + v(f, "other_income"));
export const isEmpty = (f: Fig) =>
  (Object.keys(f) as (keyof Fig | "start")[]).every((k) => k === "start" || Number(f[k as keyof Fig] ?? 0) === 0);

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const validDate = (s: unknown): s is string => {
  if (typeof s !== "string" || !ISO.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;   // 2026-02-30 is not a date
};

/** Last day of the period that starts at `start` (never after `to`). */
export function periodEnd(start: string, group: Group, to: string): string {
  const d = new Date(`${start}T00:00:00Z`);
  let end: string;
  if (group === "day") end = start;
  else if (group === "week") end = addDays(start, (7 - ((d.getUTCDay() + 6) % 7)) - 1);
  else if (group === "month") end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  else end = `${d.getUTCFullYear()}-12-31`;
  return end > to ? to : end;
}

/** Quick ranges, counted in Bangkok dates. */
export function presets(today: string): { key: string; th: string; en: string; from: string; to: string; group: Group }[] {
  const [y, m] = today.split("-").map(Number);
  const iso = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm - 1, dd)).toISOString().slice(0, 10);
  return [
    { key: "7d", th: "7 วันล่าสุด", en: "Last 7 days", from: addDays(today, -6), to: today, group: "day" },
    { key: "month", th: "เดือนนี้", en: "This month", from: iso(y, m, 1), to: today, group: "day" },
    { key: "last_month", th: "เดือนที่แล้ว", en: "Last month", from: iso(y, m - 1, 1), to: iso(y, m, 0), group: "week" },
    { key: "year", th: "ปีนี้", en: "This year", from: iso(y, 1, 1), to: today, group: "month" },
    { key: "last_year", th: "ปีที่แล้ว", en: "Last year", from: iso(y - 1, 1, 1), to: iso(y - 1, 12, 31), group: "month" },
  ];
}

// Income figures for the tax summary and the income letter (server only). Read-only: nothing is stored.
import type { SupabaseClient } from "@supabase/supabase-js";
import { v, type RangeReport } from "./finance-range.ts";

export type IncomeMonth = {
  month: string;          // YYYY-MM
  monthly: number;        // rent and bills really paid by monthly tenants (cash, by the day received)
  legacy: number;         // old Excel bills the owner confirmed as paid (only rows marked "confirmed paid")
  airbnb: number;         // Airbnb bookings, price before Airbnb's fee, by the nights stayed
  airbnbFee: number;      // Airbnb's fee on those nights
  direct: number;         // direct / other bookings, money really received
  other: number;          // other income entered as cash
  refunds: number;        // money given back to guests / tenants (not deposits)
  expenses: number;       // expenses recorded in the system (shown for reference, not taken off the total)
  total: number;          // monthly + legacy + airbnb + direct + other - refunds  (Airbnb fee NOT taken off)
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Month-by-month income between two dates (inclusive). Deposits are never income and are left out. */
export async function incomeMonths(supabase: SupabaseClient, propertyId: string, from: string, to: string, withLegacy: boolean): Promise<IncomeMonth[]> {
  const [{ data, error }, legacy] = await Promise.all([
    supabase.rpc("finance_range", { p_property: propertyId, p_from: from, p_to: to, p_group: "month" }),
    withLegacy
      ? supabase.from("legacy_bills").select("period_month,total").eq("property_id", propertyId).eq("status", "confirmed_paid")
          .gte("period_month", `${from.slice(0, 7)}-01`).lte("period_month", to)
      : Promise.resolve({ data: [] as { period_month: string; total: number | null }[] }),
  ]);
  if (error) throw new Error(error.message);
  const leg = new Map<string, number>();
  for (const r of legacy.data ?? []) leg.set(r.period_month.slice(0, 7), (leg.get(r.period_month.slice(0, 7)) ?? 0) + Number(r.total ?? 0));
  return ((data as RangeReport | null)?.rows ?? []).map((f) => {
    const month = f.start.slice(0, 7);
    const m = {
      month, monthly: v(f, "cash_monthly"), legacy: r2(leg.get(month) ?? 0), airbnb: v(f, "airbnb_gross"), airbnbFee: v(f, "airbnb_fee"),
      direct: v(f, "cash_direct"), other: v(f, "cash_other"), refunds: v(f, "refunds"), expenses: v(f, "expenses"), total: 0,
    };
    m.total = r2(m.monthly + m.legacy + m.airbnb + m.direct + m.other - m.refunds);
    return m;
  });
}

export const sumBy = (rows: IncomeMonth[], k: keyof Omit<IncomeMonth, "month">) => r2(rows.reduce((a, r) => a + r[k], 0));

import { requireUser } from "@/lib/session";
import { can } from "@/lib/perm";
import { toCsv } from "@/lib/money";
import { GROUPS, cashIncome, depositNet, earned, netCash, operatingCash, periodEnd, v, validDate, type Group, type RangeReport } from "@/lib/finance-range";

/** Date-range report as CSV for Excel. Numbers and dates only: no guest or tenant names. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const group = url.searchParams.get("group") as Group;
  if (!validDate(from) || !validDate(to) || !GROUPS.includes(group)) return new Response("bad request", { status: 400 });
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!prop || !can(prop, "finance_view")) return new Response("forbidden", { status: 403 });
  const { data, error } = await supabase.rpc("finance_range", { p_property: prop.property_id, p_from: from, p_to: to, p_group: group });
  if (error) return new Response(error.message, { status: 400 });
  const r = data as RangeReport;
  const head = ["period_start", "period_end",
    "cash_airbnb", "cash_direct", "cash_monthly", "cash_other", "cash_income_total", "refunds", "expenses", "operating_cash",
    "deposits_in", "deposits_out", "deposits_net", "net_cash_flow",
    "booked_airbnb_gross", "booked_airbnb_fee", "booked_direct", "billed_monthly", "other_income", "booked_and_billed_total"];
  const n = (x: number) => x.toFixed(2);
  const line = (start: string, end: string, f: RangeReport["totals"]) => [start, end,
    n(v(f, "cash_airbnb")), n(v(f, "cash_direct")), n(v(f, "cash_monthly")), n(v(f, "cash_other")), n(cashIncome(f)), n(v(f, "refunds")), n(v(f, "expenses")), n(operatingCash(f)),
    n(v(f, "deposits_in")), n(v(f, "deposits_out")), n(depositNet(f)), n(netCash(f)),
    n(v(f, "airbnb_gross")), n(v(f, "airbnb_fee")), n(v(f, "direct_gross")), n(v(f, "monthly_billed")), n(v(f, "other_income")), n(earned(f))];
  const rows = [head, ...r.rows.map((x) => line(x.start, periodEnd(x.start, group, to), x)), line("TOTAL", "", r.totals)];
  return new Response(toCsv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="hostflow-report-${from}-to-${to}-${group}.csv"`,
      "cache-control": "no-store",
    },
  });
}

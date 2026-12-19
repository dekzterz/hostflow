import { requireUser } from "@/lib/session";
import { can } from "@/lib/perm";
import { toCsv } from "@/lib/csv";

type Rel<T> = T | null;
const room = (x: unknown) => (x as Rel<{ rooms: Rel<{ code: string }> }>)?.rooms?.code ?? "";
const n2 = (v: unknown) => (v === null || v === undefined ? "" : Number(v).toFixed(2));

/** Monthly-side CSV exports for Excel or an accountant. Numbers, dates and room codes only: no names, phones or ID numbers. */
export async function GET(req: Request) {
  const kind = new URL(req.url).searchParams.get("kind") ?? "";
  if (!["rooms", "leases", "invoices", "lease_payments", "deposits"].includes(kind)) return new Response("bad request", { status: 400 });
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!prop || !can(prop, "finance_view")) return new Response("forbidden", { status: 403 });
  const P = prop.property_id;
  let head: string[] = [], rows: unknown[][] = [];

  if (kind === "rooms") {
    const { data, error } = await supabase.from("rooms").select("code,rental_mode,floor,monthly_rent,max_guests,status").eq("property_id", P).order("sort_order");
    if (error) return new Response(error.message, { status: 500 });
    head = ["room", "rental_mode", "floor", "monthly_rent_thb", "max_guests", "status"];
    rows = (data ?? []).map((r) => [r.code, r.rental_mode, r.floor, n2(r.monthly_rent), r.max_guests, r.status]);
  } else if (kind === "leases") {
    const { data, error } = await supabase.from("leases")
      .select("lease_no,status,start_date,end_date,move_out_date,monthly_rent,deposit_amount,due_day,water_mode,rooms(code)").eq("property_id", P).order("start_date");
    if (error) return new Response(error.message, { status: 500 });
    head = ["lease_no", "room", "status", "start", "end", "move_out", "monthly_rent_thb", "deposit_agreed_thb", "due_day", "water_mode"];
    rows = (data ?? []).map((l) => [l.lease_no, room(l), l.status, l.start_date, l.end_date, l.move_out_date, n2(l.monthly_rent), n2(l.deposit_amount), l.due_day, l.water_mode]);
  } else if (kind === "invoices") {
    const { data, error } = await supabase.from("invoices")
      .select("invoice_no,kind,status,period_month,issue_date,due_date,total,paid,source,needs_review,void_reason,leases(lease_no,rooms(code)),reservation_id")
      .eq("property_id", P).order("period_month", { ascending: true, nullsFirst: false }).limit(5000);
    if (error) return new Response(error.message, { status: 500 });
    head = ["invoice_no", "kind", "status", "room", "lease_no", "booking_ref", "period", "issue_date", "due_date", "total_thb", "paid_thb", "owed_thb", "source", "needs_review", "void_reason"];
    rows = (data ?? []).map((i) => {
      const l = i.leases as unknown as Rel<{ lease_no: string; rooms: Rel<{ code: string }> }>;
      const owed = i.status === "issued" || i.status === "partial" ? Number(i.total) - Number(i.paid) : 0;
      return [i.invoice_no ?? "(draft)", i.kind, i.status, l?.rooms?.code ?? "", l?.lease_no ?? "", i.reservation_id?.slice(0, 8) ?? "", i.period_month, i.issue_date, i.due_date,
        n2(i.total), n2(i.paid), n2(owed), i.source, i.needs_review ? "yes" : "", i.void_reason];
    });
  } else if (kind === "lease_payments") {
    const { data, error } = await supabase.from("payments")
      .select("received_on,kind,method,amount,deposit_offset,reference,voided_at,void_reason,leases(lease_no,rooms(code)),receipts(number,voided_at)")
      .eq("property_id", P).not("lease_id", "is", null).order("received_on").limit(5000);
    if (error) return new Response(error.message, { status: 500 });
    head = ["date", "room", "lease_no", "type", "method", "amount_thb", "from_deposit", "cash_in_thb", "reference", "receipt_no", "voided", "void_reason"];
    rows = (data ?? []).map((p) => {
      const l = p.leases as unknown as Rel<{ lease_no: string; rooms: Rel<{ code: string }> }>;
      const rc = (p.receipts as unknown as { number: string; voided_at: string | null }[]).find((x) => !x.voided_at);
      const cash = p.voided_at || p.deposit_offset ? 0 : (p.kind === "refund" ? -1 : 1) * Number(p.amount);
      return [p.received_on, l?.rooms?.code ?? "", l?.lease_no ?? "", p.kind, p.method, n2(p.amount), p.deposit_offset ? "yes" : "", n2(cash), p.reference, rc?.number ?? "", p.voided_at ? "yes" : "", p.void_reason];
    });
  } else {
    const { data, error } = await supabase.from("deposit_ledger")
      .select("entry_date,kind,entry,delta,note,leases(lease_no,rooms(code))").eq("property_id", P).order("entry_date").limit(5000);
    if (error) return new Response(error.message, { status: 500 });
    head = ["date", "room", "lease_no", "deposit_kind", "entry", "change_thb", "note"];
    rows = (data ?? []).map((d) => {
      const l = d.leases as unknown as Rel<{ lease_no: string; rooms: Rel<{ code: string }> }>;
      return [d.entry_date, l?.rooms?.code ?? "", l?.lease_no ?? "", d.kind, d.entry, n2(d.delta), d.note];
    });
  }
  return new Response(toCsv(head, rows), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="hostflow-${kind}.csv"`, "cache-control": "no-store" },
  });
}

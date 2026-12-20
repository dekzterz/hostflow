import { requireUser } from "@/lib/session";
import { can } from "@/lib/perm";
import { toCsv } from "@/lib/money";

const addMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 10);
};

/** Monthly CSV for Excel. Numbers and dates only: no guest names, phones or documents. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const month = url.searchParams.get("month") ?? "";
  const kind = url.searchParams.get("kind") ?? "";
  if (!/^\d{4}-\d{2}$/.test(month) || !["payments", "expenses", "bookings"].includes(kind)) return new Response("bad request", { status: 400 });
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!prop || !can(prop, "finance_view")) return new Response("forbidden", { status: 403 });
  const m0 = `${month}-01`;
  const m1 = addMonth(month);
  let rows: (string | number | null)[][] = [];

  if (kind === "payments") {
    const { data, error } = await supabase.from("payments")
      .select("received_on,kind,method,amount,deposit_offset,reference,voided_at,void_reason,leases(lease_no,rooms(code)),reservations(channel,check_in_date,check_out_date,reservation_rooms(rooms(code))),receipts(number,voided_at)")
      .eq("property_id", prop.property_id).gte("received_on", m0).lt("received_on", m1).order("received_on");
    if (error) return new Response(error.message, { status: 500 });
    rows = [["date", "type", "method", "amount_thb", "signed_amount_thb", "reference", "receipt_no", "room", "check_in", "check_out", "channel", "voided", "void_reason", "lease_no", "from_deposit"]];
    for (const p of data ?? []) {
      const l = p.leases as unknown as { lease_no: string; rooms: { code: string } | null } | null;
      const r = p.reservations as unknown as { channel: string; check_in_date: string; check_out_date: string; reservation_rooms: { rooms: { code: string } | null }[] } | null;
      const rc = (p.receipts as unknown as { number: string; voided_at: string | null }[]).find((x) => !x.voided_at);
      rows.push([p.received_on, p.kind, p.method, Number(p.amount).toFixed(2), p.voided_at || p.deposit_offset ? "0.00" : ((p.kind === "refund" ? -1 : 1) * Number(p.amount)).toFixed(2),
        p.reference, rc?.number ?? null, r?.reservation_rooms.map((x) => x.rooms?.code).join(" ") ?? l?.rooms?.code ?? null, r?.check_in_date ?? null, r?.check_out_date ?? null,
        r?.channel ?? (l ? "monthly" : null), p.voided_at ? "yes" : "", p.void_reason, l?.lease_no ?? null, p.deposit_offset ? "yes" : ""]);
    }
  } else if (kind === "expenses") {
    const { data, error } = await supabase.from("transactions").select("occurred_on,category,amount,note,purchase_id,voided_at,void_reason")
      .eq("property_id", prop.property_id).eq("type", "expense").gte("occurred_on", m0).lt("occurred_on", m1).order("occurred_on");
    if (error) return new Response(error.message, { status: 500 });
    rows = [["date", "category", "amount_thb", "note", "from_stock_purchase", "voided", "void_reason"]];
    for (const e of data ?? []) rows.push([e.occurred_on, e.category, Number(e.amount).toFixed(2), e.note, e.purchase_id ? "yes" : "", e.voided_at ? "yes" : "", e.void_reason]);
  } else {
    const { data, error } = await supabase.from("reservations")
      .select("id,channel,status,check_in_date,check_out_date,adults,children,gross_amount,channel_fee,expected_net,reservation_rooms(rooms(code))")
      .eq("property_id", prop.property_id).lt("check_in_date", m1).gt("check_out_date", m0).order("check_in_date");
    if (error) return new Response(error.message, { status: 500 });
    const ids = (data ?? []).map((b) => b.id);
    const { data: bal } = ids.length ? await supabase.from("reservation_balances").select("reservation_id,received,outstanding").in("reservation_id", ids) : { data: [] };
    const bm = new Map((bal ?? []).map((x) => [x.reservation_id as string, x]));
    rows = [["booking_ref", "channel", "status", "room", "check_in", "check_out", "nights", "guests", "guest_price_thb", "airbnb_fee_thb", "expected_net_thb", "received_thb", "outstanding_thb"]];
    for (const b of data ?? []) {
      const n = Math.round((Date.parse(b.check_out_date) - Date.parse(b.check_in_date)) / 86400000);
      const x = bm.get(b.id);
      rows.push([b.id.slice(0, 8), b.channel, b.status, (b.reservation_rooms as unknown as { rooms: { code: string } | null }[]).map((r) => r.rooms?.code).join(" "),
        b.check_in_date, b.check_out_date, n, b.adults + b.children, b.gross_amount === null ? "" : Number(b.gross_amount).toFixed(2),
        Number(b.channel_fee).toFixed(2), b.gross_amount === null ? "" : Number(b.expected_net).toFixed(2),
        x ? Number(x.received).toFixed(2) : "0.00", b.gross_amount === null || !x ? "" : Number(x.outstanding).toFixed(2)]);
    }
  }

  return new Response(toCsv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="hostflow-${kind}-${month}.csv"`,
      "cache-control": "no-store",
    },
  });
}

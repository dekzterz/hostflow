"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser, todayInBangkok } from "@/lib/session";
import { lineBillText, lineConfigured, lineLive, linePush } from "@/lib/line";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Q = { ok: boolean; why?: string; message_id: string; to: string; lease_id: string; room: string; period_month: string | null; due_date: string; balance: number; property: string };

/**
 * Send this month's open bills (or reminders) on LINE to every linked tenant.
 * Live only in production with LINE_SEND=on: then each tenant gets a fresh private bill link (their old link stops working).
 * Otherwise nothing leaves and no link is touched: each send is recorded as "simulated".
 */
export async function lineSendAction(f: FormData) {
  const month = /^\d{4}-\d{2}$/.test(s(f, "month")) ? s(f, "month") : todayInBangkok().slice(0, 7);
  const kind = s(f, "kind") === "reminder" ? "reminder" : "bill";
  const back = `/monthly/bills?month=${month}`;
  if (!lineConfigured()) redirect(`${back}&error=line_off`);
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  const only = UUID.test(s(f, "invoice")) ? s(f, "invoice") : null;
  let q = supabase.from("invoices").select("id").eq("property_id", prop.property_id).eq("kind", "monthly")
    .eq("period_month", `${month}-01`).in("status", ["issued", "partial"]);
  if (only) q = q.eq("id", only);
  const { data: bills, error } = await q;
  if (error) redirect(`${back}&error=${encodeURIComponent(error.message)}`);
  const live = lineLive();
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const origin = `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`;
  const today = todayInBangkok();
  const n = { sent: 0, sim: 0, failed: 0, skipped: 0 };
  for (const b of bills ?? []) {
    const { data, error: qe } = await supabase.rpc("line_queue", { p_invoice: b.id, p_kind: kind });
    const m = data as Q | null;
    if (qe || !m?.ok) { n.skipped++; continue; }
    let link = "(ลิงก์บิลส่วนตัว · โหมดทดสอบ ไม่ได้สร้างลิงก์จริง)";
    if (live) {
      const { data: l, error: le } = await supabase.rpc("create_bill_link", { p_lease: m.lease_id, p_days: 120 });
      if (le || !l?.token) { await supabase.rpc("line_done", { p_message: m.message_id, p_status: "failed", p_error: le?.message ?? "link" }); n.failed++; continue; }
      link = `${origin}/bill/${l.token}`;
    }
    const text = lineBillText(kind, { ...m, balance: Number(m.balance) }, link, today);
    if (!live) { await supabase.rpc("line_done", { p_message: m.message_id, p_status: "simulated" }); n.sim++; continue; }
    const r = await linePush(m.to, [{ type: "text", text }]);
    await supabase.rpc("line_done", { p_message: m.message_id, p_status: r.ok ? "sent" : "failed", p_error: r.error ?? null });
    if (r.ok) n.sent++; else n.failed++;
  }
  revalidatePath("/monthly/bills");
  redirect(`${back}&line=${kind}.${n.sent}.${n.sim}.${n.failed}.${n.skipped}`);
}

export async function lineUnlinkAction(f: FormData) {
  const lease = UUID.test(s(f, "lease")) ? s(f, "lease") : "00000000-0000-0000-0000-000000000000";
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("line_unlink", { p_lease: lease });
  revalidatePath(`/monthly/lease/${lease}`);
  redirect(`/monthly/lease/${lease}?${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}`);
}

"use server";
import { requireUser } from "@/lib/session";
import { can } from "@/lib/perm";
import { promptPayPng } from "@/lib/promptpay-qr";
import { maskPromptPayId } from "@/lib/promptpay";
import { monthName } from "@/lib/rent";
import type { BillPic } from "@/lib/bill-image";
import type { Snap } from "@/app/doc/invoice/InvoiceSheet";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const dl = (v: string, lang: "th" | "en") =>
  new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));

/** What the bill picture needs, from the bill as it was issued. Nothing is saved or sent: the owner shares the picture
 *  from their own phone. Only issued bills (never drafts or voided ones). */
export async function billPicAction(invoiceId: string, lang: "th" | "en"): Promise<{ pic?: BillPic; error?: string }> {
  if (!UUID.test(invoiceId)) return { error: "not found" };
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return { error: "forbidden" };
  const [{ data: inv }, { data: pp }] = await Promise.all([
    supabase.from("invoices").select("id,status,snapshot,paid,total").eq("id", invoiceId).eq("property_id", prop.property_id).maybeSingle(),
    supabase.from("properties").select("promptpay_id,promptpay_name,promptpay_confirmed_at").eq("id", prop.property_id).single(),
  ]);
  if (!inv || !inv.snapshot) return { error: "not found" };
  if (inv.status !== "issued" && inv.status !== "partial" && inv.status !== "paid") return { error: "not issued" };
  const s = inv.snapshot as Snap;
  const balance = Math.round((Number(inv.total) - Number(inv.paid)) * 100) / 100;
  const owing = inv.status !== "paid" && balance > 0;
  const ppReady = !!(pp?.promptpay_id && pp.promptpay_confirmed_at);
  const qr = owing && ppReady ? await promptPayPng(pp!.promptpay_id!, balance).catch(() => null) : null;
  return {
    pic: {
      lang,
      property: s.property.legal_name ?? s.property.name,
      phone: s.property.phone,
      number: s.number,
      room: s.room ?? "-",
      customer: s.customer,
      month: s.period_month ? monthName(s.period_month.slice(0, 7), lang) : null,
      issued: dl(s.issue_date, lang),
      due: dl(s.due_date, lang),
      lines: s.lines.map((l) => ({
        text: l.description,
        meter: l.prev !== null ? `${l.prev} → ${l.curr} = ${l.quantity} ${lang === "en" ? "units" : "หน่วย"}` : null,
        amount: Number(l.amount),
      })),
      total: Number(s.total),
      paid: Number(inv.paid),
      balance: owing ? balance : 0,
      qr,
      ppName: qr ? pp?.promptpay_name ?? null : null,
      ppMasked: qr ? maskPromptPayId(pp!.promptpay_id!) : null,
      payTo: (s.pay_to ?? []).map((p) => `${p.bank} ${p.account_no} ${p.account_name}`),
    },
  };
}

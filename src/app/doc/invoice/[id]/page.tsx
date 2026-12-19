import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { fmtMoney } from "@/lib/booking";
import { bahtText } from "@/lib/money";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";

type Snap = {
  number: string; issue_date: string; due_date: string; kind: string; period_month: string | null; customer: string | null; room: string | null;
  note: string | null; total: number; currency: string; backdated: boolean;
  property: { name: string; legal_name: string | null; address: string | null; phone: string | null; tax_id: string | null };
  pay_to: { bank: string; account_name: string; account_no: string }[];
  stay: { check_in: string; check_out: string } | null;
  lines: { description: string; quantity: number; unit_price: number; amount: number; prev: number | null; curr: number | null }[];
};
const d = (v: string, lang: "th" | "en") =>
  new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));

/** Printable bill (daily or monthly), from the snapshot frozen when it was issued. Print → Save as PDF. */
export default async function InvoiceDoc({ params, searchParams }: PageProps<"/doc/invoice/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : "th";
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const { supabase } = await requireUser();
  const { data: inv } = await supabase.from("invoices").select("id,status,snapshot,void_reason,voided_at,paid,total").eq("id", id).maybeSingle();
  if (!inv || !inv.snapshot) notFound();
  const s = inv.snapshot as Snap;
  const mname = s.period_month ? new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${s.period_month}T00:00:00Z`)) : null;

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-4 print:max-w-none print:p-0">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/bill/${inv.id}`} className="text-sm text-sage">← {t("กลับ", "Back")}</Link>
        <div className="ml-auto flex gap-2">
          <Link href={`/doc/invoice/${inv.id}?lang=${lang === "en" ? "th" : "en"}`} className="btn">{lang === "en" ? "ภาษาไทย" : "English"}</Link>
          <PrintButton label={t("พิมพ์ / บันทึกเป็น PDF", "Print / Save as PDF")} />
        </div>
        <p className="w-full text-xs text-mute">{t("กดพิมพ์ แล้วเลือก \"บันทึกเป็น PDF\" (iPhone: แชร์ → บันทึกไปยังไฟล์)", "Press Print, then choose \"Save as PDF\".")}</p>
      </div>
      <article className="relative overflow-hidden rounded-2xl bg-white p-6 text-[#222] shadow-sm print:rounded-none print:p-8 print:shadow-none">
        {(inv.voided_at || appEnv === "demo") && (
          <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="-rotate-12 text-5xl font-bold text-red-600/25">{inv.voided_at ? t("ยกเลิกแล้ว", "VOID") : t("ตัวอย่าง (ทดลอง)", "SAMPLE (DEMO)")}</span>
          </div>
        )}
        <header className="flex justify-between gap-4 border-b border-[#ddd] pb-4">
          <div>
            <div className="text-lg font-semibold">{s.property.legal_name ?? s.property.name}</div>
            {s.property.address && <div className="whitespace-pre-line text-sm">{s.property.address}</div>}
            {s.property.phone && <div className="text-sm">{t("โทร", "Tel")} {s.property.phone}</div>}
            {s.property.tax_id && <div className="text-sm">{t("เลขประจำตัวผู้เสียภาษี", "Tax ID")} {s.property.tax_id}</div>}
          </div>
          <div className="text-right">
            <h1 className="text-xl font-semibold">{t("ใบแจ้งหนี้", "INVOICE")}</h1>
            <div className="whitespace-nowrap text-sm">{t("เลขที่", "No.")} <b>{s.number}</b></div>
            <div className="whitespace-nowrap text-sm">{t("วันที่", "Date")} {d(s.issue_date, lang)}</div>
            <div className="whitespace-nowrap text-sm">{t("ครบกำหนด", "Due")} {d(s.due_date, lang)}</div>
          </div>
        </header>
        <section className="py-4 text-sm">
          <div>{t("ลูกค้า", "Bill to")}: <b>{s.customer ?? "-"}</b></div>
          <div>{t("ห้อง", "Room")} {s.room ?? "-"}{mname ? ` · ${t("ประจำเดือน", "for")} ${mname}` : ""}{s.stay ? ` · ${d(s.stay.check_in, lang)} – ${d(s.stay.check_out, lang)}` : ""}</div>
        </section>
        <table className="w-full text-sm">
          <thead><tr className="border-y border-[#ddd] text-left"><th className="py-2">{t("รายการ", "Description")}</th><th className="py-2 text-right">{t("จำนวนเงิน", "Amount")} ({s.currency})</th></tr></thead>
          <tbody>
            {s.lines.map((l, i) => (
              <tr key={i} className="border-b border-[#eee]">
                <td className="py-2 pr-2">{l.description}{l.prev !== null ? <span className="block text-xs text-[#666]">{t("มิเตอร์", "Meter")} {l.prev} → {l.curr} = {l.quantity} {t("หน่วย", "units")} × {fmtMoney(l.unit_price)}</span> : null}</td>
                <td className="py-2 text-right">{fmtMoney(l.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td className="py-2 text-right font-semibold">{t("รวมทั้งสิ้น", "Total")}</td><td className="py-2 text-right font-semibold">{fmtMoney(s.total)}</td></tr></tfoot>
        </table>
        {lang === "th" && <p className="text-right text-sm">({bahtText(s.total)})</p>}
        {s.pay_to?.length > 0 && (
          <section className="mt-4 text-sm">
            <div className="font-semibold">{t("ชำระโดยโอนเข้าบัญชี", "Please pay to")}</div>
            {s.pay_to.map((p, i) => <div key={i}>{p.bank} {p.account_no} {p.account_name}</div>)}
          </section>
        )}
        {s.note && <p className="mt-3 whitespace-pre-line text-sm">{s.note}</p>}
        {inv.voided_at && <p className="mt-4 text-sm text-red-700">{t("ยกเลิกแล้ว", "Voided")}: {inv.void_reason}</p>}
      </article>
    </main>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { fmtMoney } from "@/lib/booking";
import { bahtText } from "@/lib/money";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { promptPaySvg } from "@/lib/promptpay-qr";

/** Print Studio: one bill, four paper styles. Thermal rolls use a narrow single-column layout. */
const SIZES = {
  a4: { th: "A4", en: "A4", page: "@page { size: A4; margin: 12mm; }", box: "max-w-2xl", thermal: false },
  a5: { th: "A5 (ครึ่ง A4)", en: "A5 (half A4)", page: "@page { size: A5; margin: 8mm; }", box: "max-w-md", thermal: false },
  "80": { th: "สลิป 80 มม.", en: "80 mm roll", page: "@page { size: 80mm 297mm; margin: 3mm; }", box: "w-[74mm] max-w-full", thermal: true },
  "58": { th: "สลิป 58 มม.", en: "58 mm roll", page: "@page { size: 58mm 297mm; margin: 2mm; }", box: "w-[54mm] max-w-full", thermal: true },
} as const;
type Size = keyof typeof SIZES;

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
  const size: Size = typeof sp.size === "string" && sp.size in SIZES ? (sp.size as Size) : "a4";
  const Z = SIZES[size];
  const th = Z.thermal;
  const { supabase, properties } = await requireUser();
  const [{ data: inv }, { data: pp }] = await Promise.all([
    supabase.from("invoices").select("id,status,snapshot,void_reason,voided_at,paid,total").eq("id", id).maybeSingle(),
    supabase.from("properties").select("promptpay_id,promptpay_name,promptpay_confirmed_at").eq("id", properties[0].property_id).single(),
  ]);
  if (!inv || !inv.snapshot) notFound();
  const balance = Math.round((Number(inv.total) - Number(inv.paid)) * 100) / 100;
  const qr = (inv.status === "issued" || inv.status === "partial") && balance > 0 && pp?.promptpay_id && pp.promptpay_confirmed_at
    ? await promptPaySvg(pp.promptpay_id, balance).catch(() => null) : null;
  const q = (k: string, v: string) => `/doc/invoice/${id}?lang=${k === "lang" ? v : lang}&size=${k === "size" ? v : size}`;
  const s = inv.snapshot as Snap;
  const mname = s.period_month ? new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${s.period_month}T00:00:00Z`)) : null;

  return (
    <main className={`mx-auto w-full flex-1 p-4 print:p-0 ${th ? "max-w-2xl" : `${Z.box} print:max-w-none`}`}>
      <style>{Z.page}</style>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/bill/${inv.id}`} className="text-sm text-sage">← {t("กลับ", "Back")}</Link>
        <div className="ml-auto flex gap-2">
          <Link href={q("lang", lang === "en" ? "th" : "en")} className="btn">{lang === "en" ? "ภาษาไทย" : "English"}</Link>
          <PrintButton label={t("พิมพ์ / บันทึกเป็น PDF", "Print / Save as PDF")} />
        </div>
        <nav className="flex w-full flex-wrap gap-2" aria-label={t("ขนาดกระดาษ", "Paper size")}>
          {(Object.keys(SIZES) as Size[]).map((k) => (
            <Link key={k} href={q("size", k)} aria-current={k === size ? "page" : undefined}
              className={`btn min-h-9 px-3 text-xs ${k === size ? "border-sage bg-sage2 font-semibold text-sage-ink" : ""}`}>{lang === "en" ? SIZES[k].en : SIZES[k].th}</Link>
          ))}
        </nav>
        <p className="w-full text-xs text-mute">{th
          ? t("เครื่องพิมพ์สลิป: เลือกเครื่องพิมพ์และขนาดกระดาษม้วนในหน้าต่างพิมพ์ ตั้งระยะขอบเป็น \"ไม่มี\" ถ้ามี", "Receipt printer: choose it and its roll size in the print dialog; set margins to None if offered.")
          : t("กดพิมพ์ แล้วเลือก \"บันทึกเป็น PDF\" (iPhone: แชร์ → บันทึกไปยังไฟล์)", "Press Print, then choose \"Save as PDF\".")}</p>
      </div>
      <article className={`relative mx-auto overflow-hidden bg-white text-[#222] print:shadow-none ${th
        ? `${Z.box} rounded-md p-2 shadow-sm print:rounded-none print:p-0 ${size === "58" ? "text-[11px] leading-snug" : "text-xs leading-snug"}`
        : "rounded-xl p-6 shadow-sm print:rounded-none print:p-8"}`}>
        {(inv.voided_at || appEnv === "demo") && (
          <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className={`-rotate-12 font-bold text-red-600/25 ${th ? "text-2xl" : "text-5xl"}`}>{inv.voided_at ? t("ยกเลิกแล้ว", "VOID") : t("ตัวอย่าง (ทดลอง)", "SAMPLE (DEMO)")}</span>
          </div>
        )}
        <header className={th ? "space-y-0.5 border-b border-dashed border-[#999] pb-2 text-center" : "flex justify-between gap-4 border-b border-[#ddd] pb-4"}>
          <div>
            <div className={th ? "font-semibold" : "text-lg font-semibold"}>{s.property.legal_name ?? s.property.name}</div>
            {s.property.address && <div className={`whitespace-pre-line ${th ? "" : "text-sm"}`}>{s.property.address}</div>}
            {s.property.phone && <div className={th ? "" : "text-sm"}>{t("โทร", "Tel")} {s.property.phone}</div>}
            {s.property.tax_id && <div className={th ? "" : "text-sm"}>{t("เลขประจำตัวผู้เสียภาษี", "Tax ID")} {s.property.tax_id}</div>}
          </div>
          <div className={th ? "pt-1" : "text-right"}>
            <h1 className={th ? "text-sm font-semibold" : "text-xl font-semibold"}>{t("ใบแจ้งหนี้", "INVOICE")}</h1>
            <div className={th ? "" : "whitespace-nowrap text-sm"}>{t("เลขที่", "No.")} <b>{s.number}</b></div>
            <div className={th ? "" : "whitespace-nowrap text-sm"}>{t("วันที่", "Date")} {d(s.issue_date, lang)}</div>
            <div className={th ? "" : "whitespace-nowrap text-sm"}>{t("ครบกำหนด", "Due")} {d(s.due_date, lang)}</div>
          </div>
        </header>
        <section className={th ? "py-2" : "py-4 text-sm"}>
          <div>{t("ลูกค้า", "Bill to")}: <b>{s.customer ?? "-"}</b></div>
          <div>{t("ห้อง", "Room")} {s.room ?? "-"}{mname ? ` · ${t("ประจำเดือน", "for")} ${mname}` : ""}{s.stay ? ` · ${d(s.stay.check_in, lang)} – ${d(s.stay.check_out, lang)}` : ""}</div>
        </section>
        <table className={th ? "w-full" : "w-full text-sm"}>
          <thead><tr className="border-y border-[#ddd] text-left"><th className={th ? "py-1" : "py-2"}>{t("รายการ", "Description")}</th><th className="py-2 text-right">{t("จำนวนเงิน", "Amount")} ({s.currency})</th></tr></thead>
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
        {lang === "th" && <p className={`text-right ${th ? "" : "text-sm"}`}>({bahtText(s.total)})</p>}
        {Number(inv.paid) > 0 && (
          <div className={`flex justify-between ${th ? "pt-1" : "pt-1 text-sm"}`}><span>{t("ชำระแล้ว", "Paid")} {fmtMoney(inv.paid)}</span><b>{t("คงเหลือ", "Balance")} {fmtMoney(balance)}</b></div>
        )}
        {qr && (
          <section className={`mt-3 flex items-center gap-3 ${th ? "flex-col text-center" : "text-sm"}`}>
            <div className={th ? "w-[34mm]" : "w-32 shrink-0"} dangerouslySetInnerHTML={{ __html: qr }} />
            <div>
              <div className="font-semibold">{t("สแกนจ่ายพร้อมเพย์", "Scan to pay (PromptPay)")} {fmtMoney(balance)} {t("บาท", "THB")}</div>
              <div>{t("ผู้รับ", "To")} {pp?.promptpay_name}</div>
              <div className="text-[#666]">{t("โอนแล้วกรุณาส่งสลิป การสแกน QR ยังไม่ถือว่าชำระ", "Please send the slip after paying. Scanning is not payment.")}</div>
            </div>
          </section>
        )}
        {s.pay_to?.length > 0 && (
          <section className={th ? "mt-2" : "mt-4 text-sm"}>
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

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { fmtMoney } from "@/lib/booking";
import { PAY_KIND, PAY_METHOD, bahtText, label } from "@/lib/money";
import { PrintButton } from "./PrintButton";

type Snap = {
  number: string; issued_on: string; guest_name: string | null; kind: string; method: string; amount: string | number;
  currency: string; received_on: string; reference: string | null;
  property: { name: string; legal_name: string | null; address: string | null; phone: string | null; tax_id: string | null; payee: string | null };
  stay: { rooms: string | null; check_in: string; check_out: string; nights: number } | null;
  lease?: { room: string | null; bills: { number: string; period_month: string | null; amount: number }[] } | null;
  backdated?: boolean;
};

const d = (v: string, lang: "th" | "en") =>
  new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));

/** Printable receipt. Content comes only from the frozen snapshot saved when it was issued. */
export default async function ReceiptPage({ params, searchParams }: PageProps<"/receipt/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : "th";
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const { supabase, properties } = await requireUser();
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  // Team members read the receipt directly; a tenant account gets only receipts of its own lease.
  const { data: staffRc } = properties.length
    ? await supabase.from("receipts").select("id,number,snapshot,voided_at,void_reason,payment_id,backdate_reason,payments(reservation_id,lease_id)").eq("id", id).maybeSingle()
    : { data: null };
  const tenantRc = staffRc ? null : ((await supabase.rpc("tenant_receipt", { p_id: id })).data as { id: string; number: string; snapshot: unknown; voided_at: string | null; void_reason: string | null } | null);
  const rc = staffRc ?? (tenantRc ? { ...tenantRc, payments: null } : null);
  if (!rc) notFound();
  const s = rc.snapshot as Snap;
  const pay = rc.payments as unknown as { reservation_id: string | null; lease_id: string | null } | null;
  const resId = pay?.reservation_id;
  const leaseId = pay?.lease_id;
  const mname = (m: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}T00:00:00Z`));
  const deposit = s.kind === "deposit";
  const what = s.stay
    ? t(`${deposit ? "มัดจำค่า" : "ค่า"}ที่พัก ห้อง ${s.stay.rooms ?? "-"} วันที่ ${d(s.stay.check_in, "th")} ถึง ${d(s.stay.check_out, "th")} (${s.stay.nights} คืน)`,
        `${deposit ? "Deposit for " : ""}Accommodation, room ${s.stay.rooms ?? "-"}, ${d(s.stay.check_in, "en")} – ${d(s.stay.check_out, "en")} (${s.stay.nights} night${s.stay.nights === 1 ? "" : "s"})`)
    : s.lease
      ? (deposit ? t(`เงินประกันการเช่า ห้อง ${s.lease.room ?? "-"}`, `Security deposit, room ${s.lease.room ?? "-"}`)
        : t(`ค่าเช่าและค่าบริการ ห้อง ${s.lease.room ?? "-"}`, `Rent and charges, room ${s.lease.room ?? "-"}`) +
          (s.lease.bills.length ? ` (${s.lease.bills.map((b) => `${b.number}${b.period_month ? ` ${mname(b.period_month)}` : ""}`).join(", ")})` : ""))
      : label(PAY_KIND, s.kind, lang);

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-4 print:max-w-none print:p-0">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        {resId && <Link href={`/bookings/${resId}`} className="text-sm text-sage">← {t("กลับไปที่การจอง", "Back to booking")}</Link>}
        {tenantRc && <Link href="/tenant" className="text-sm text-sage">← {t("กลับไปหน้าห้องของฉัน", "Back to my room")}</Link>}
        {leaseId && <Link href={`/monthly/lease/${leaseId}`} className="text-sm text-sage">← {t("กลับไปที่ผู้เช่า", "Back to tenant")}</Link>}
        <div className="ml-auto flex gap-2">
          <Link href={`/receipt/${rc.id}?lang=${lang === "en" ? "th" : "en"}`} className="btn">{lang === "en" ? "ภาษาไทย" : "English"}</Link>
          <PrintButton label={t("พิมพ์ / บันทึกเป็น PDF", "Print / Save as PDF")} />
        </div>
        <p className="w-full text-xs text-mute">{t("กดปุ่มพิมพ์ แล้วเลือก \"บันทึกเป็น PDF\" (iPhone: แชร์ → บันทึกไปยังไฟล์) เพื่อได้ไฟล์ PDF ส่งให้แขก", "Press Print, then choose \"Save as PDF\" to get a PDF file for the guest.")}</p>
      </div>

      <article className="paper relative overflow-hidden rounded-xl bg-white p-6 text-[#222] shadow-sm print:rounded-none print:p-8 print:shadow-none">
        {(rc.voided_at || appEnv === "demo") && (
          <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="-rotate-12 text-5xl font-bold text-red-600/25">{rc.voided_at ? t("ยกเลิกแล้ว", "VOID") : t("ตัวอย่าง (ทดลอง)", "SAMPLE (DEMO)")}</span>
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
            <h1 className="text-xl font-semibold">{t("ใบเสร็จรับเงิน", "RECEIPT")}</h1>
            <div className="whitespace-nowrap text-sm">{t("เลขที่", "No.")} <b>{s.number}</b></div>
            <div className="whitespace-nowrap text-sm">{t("วันที่", "Date")} {d(s.issued_on, lang)}</div>
          </div>
        </header>

        <section className="py-4 text-sm">
          <div>{t("ได้รับเงินจาก", "Received from")}: <b>{s.guest_name ?? "-"}</b></div>
        </section>

        <table className="w-full text-sm">
          <thead><tr className="border-y border-[#ddd] text-left"><th className="py-2">{t("รายการ", "Description")}</th><th className="py-2 text-right">{t("จำนวนเงิน", "Amount")} ({s.currency})</th></tr></thead>
          <tbody><tr className="border-b border-[#ddd]"><td className="py-3 pr-2">{what}</td><td className="py-3 text-right">{fmtMoney(s.amount)}</td></tr></tbody>
          <tfoot><tr><td className="py-2 text-right font-semibold">{t("รวมทั้งสิ้น", "Total")}</td><td className="py-2 text-right font-semibold">{fmtMoney(s.amount)}</td></tr></tfoot>
        </table>
        {lang === "th" && <p className="text-right text-sm">({bahtText(s.amount)})</p>}

        <section className="mt-4 space-y-1 text-sm">
          <div>{t("ชำระโดย", "Paid by")}: {label(PAY_METHOD, s.method, lang)}{s.reference ? ` · ${t("อ้างอิง", "Ref.")} ${s.reference}` : ""}</div>
          <div>{t("วันที่รับเงิน", "Payment date")}: {d(s.received_on, lang)}</div>
        </section>

        <footer className="mt-12 flex justify-end text-sm">
          <div className="w-56 text-center">
            <div className="border-b border-[#999] pb-1">&nbsp;</div>
            <div className="mt-1">{t("ผู้รับเงิน", "Received by")}{s.property.payee ? ` — ${s.property.payee}` : ""}</div>
          </div>
        </footer>
        {rc.voided_at && <p className="mt-4 text-sm text-red-700">{t("ยกเลิกเมื่อ", "Voided on")} {new Date(rc.voided_at).toLocaleDateString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok" })}: {rc.void_reason}</p>}
      </article>
    </main>
  );
}

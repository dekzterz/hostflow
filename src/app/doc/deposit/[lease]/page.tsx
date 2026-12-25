import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { fmtMoney } from "@/lib/booking";
import { bahtText } from "@/lib/money";
import { enDate, thaiDate } from "@/lib/contract-template";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";

type Doc = {
  lease_no: string; room: string; tenant: string | null; start_date: string; move_out_date: string | null; deposit_amount: number; status: string; balance: number;
  property: { name: string; legal_name: string | null; address: string | null; phone: string | null; payee: string | null };
  entries: { entry: string; kind: string; delta: number; date: string; note: string | null; reversed: boolean }[];
};

/** Deposit refund statement (คืนเงินประกัน), Thai or English, built from the deposit ledger. */
export default async function DepositDoc({ params, searchParams }: PageProps<"/doc/deposit/[lease]">) {
  const { lease } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : "th";
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("deposit_doc", { p_lease: lease });
  if (error || !data) notFound();
  const d = data as Doc;
  const date = lang === "en" ? enDate : thaiDate;
  const live = d.entries.filter((e) => !e.reversed);
  const received = live.filter((e) => e.entry === "received").reduce((a, e) => a + Number(e.delta), 0);
  const deductions = live.filter((e) => e.entry === "deduct" || e.entry === "forfeit");
  const refunds = live.filter((e) => e.entry === "refund");
  const dedTotal = deductions.reduce((a, e) => a - Number(e.delta), 0);
  const refTotal = refunds.reduce((a, e) => a - Number(e.delta), 0);
  const draft = d.status !== "ended" || refunds.length === 0;

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-4 print:max-w-none print:p-0">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/lease/${lease}#deposit`} className="text-sm text-sage">← {t("กลับ", "Back")}</Link>
        <div className="ml-auto flex gap-2">
          <Link href={`/doc/deposit/${lease}?lang=${lang === "en" ? "th" : "en"}`} className="btn">{lang === "en" ? "ภาษาไทย" : "English"}</Link>
          <PrintButton label={t("พิมพ์ / บันทึกเป็น PDF", "Print / Save as PDF")} />
        </div>
        {draft && <p className="w-full rounded-xl bg-warn-bg p-2 text-xs text-warn">{t("ยังไม่ได้บันทึกการคืนเงิน เอกสารนี้เป็นฉบับร่างสำหรับตรวจยอด", "No refund recorded yet: this is a draft for checking")}</p>}
      </div>
      <article className="paper relative overflow-hidden rounded-xl bg-white p-6 text-sm text-[#222] shadow-sm print:rounded-none print:p-8 print:shadow-none">
        {(appEnv === "demo" || draft) && <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center"><span className="-rotate-12 text-5xl font-bold text-red-600/20">{draft ? t("ฉบับร่าง", "DRAFT") : t("ตัวอย่าง (ทดลอง)", "SAMPLE (DEMO)")}</span></div>}
        <header className="border-b border-[#ddd] pb-3 text-center">
          <div className="text-lg font-semibold">{d.property.legal_name ?? d.property.name}</div>
          {d.property.address && <div className="whitespace-pre-line">{d.property.address}</div>}
          {d.property.phone && <div>{t("โทร", "Tel")} {d.property.phone}</div>}
          <h1 className="mt-2 text-xl font-semibold">{t("ใบคืนเงินประกัน", "DEPOSIT REFUND")}</h1>
        </header>
        <section className="space-y-0.5 py-3">
          <div>{t("ผู้เช่า", "Tenant")}: <b>{d.tenant ?? "-"}</b> · {t("ห้อง", "Room")} {d.room} · {d.lease_no}</div>
          <div>{t("เข้าพัก", "Moved in")} {date(d.start_date)}{d.move_out_date ? ` · ${t("ย้ายออก", "Moved out")} ${date(d.move_out_date)}` : ""}</div>
          <div>{t("วันที่เอกสาร", "Date")} {date(todayInBangkok())}</div>
        </section>
        <table className="w-full">
          <tbody>
            <tr className="border-y border-[#ddd]"><td className="py-2">{t("เงินประกันที่รับไว้", "Deposit received")}</td><td className="py-2 text-right">{fmtMoney(received)}</td></tr>
            {deductions.map((e, i) => (
              <tr key={i} className="border-b border-[#eee]"><td className="py-2 pl-4">{t("หัก", "Less")}: {e.note ?? (e.entry === "forfeit" ? t("ยึดเงินประกัน", "Forfeited") : t("ชำระค่าใช้จ่าย", "Charges"))} ({date(e.date)})</td><td className="py-2 text-right">−{fmtMoney(-Number(e.delta))}</td></tr>
            ))}
            <tr className="border-b border-[#ddd]"><td className="py-2 font-semibold">{t("คงเหลือคืนผู้เช่า", "Balance to return")}</td><td className="py-2 text-right font-semibold">{fmtMoney(received - dedTotal)}</td></tr>
            {refunds.map((e, i) => (
              <tr key={`r${i}`}><td className="py-2">{t("คืนแล้ว", "Refunded")} {date(e.date)}{e.note ? ` · ${e.note}` : ""}</td><td className="py-2 text-right">{fmtMoney(-Number(e.delta))}</td></tr>
            ))}
          </tbody>
        </table>
        {lang === "th" && refTotal > 0 && <p className="mt-1 text-right">({bahtText(refTotal)})</p>}
        <div className="mt-12 grid grid-cols-2 gap-8 text-center">
          <div>{t("ลงชื่อ", "Signed")} ……………………………… {t("ผู้คืนเงิน", "Paid by")}<br />({d.property.payee ?? "………………………"})</div>
          <div>{t("ลงชื่อ", "Signed")} ……………………………… {t("ผู้รับเงิน", "Received by")}<br />({d.tenant ?? "………………………"})</div>
        </div>
      </article>
    </main>
  );
}

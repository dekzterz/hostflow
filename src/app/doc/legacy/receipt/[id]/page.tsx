import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { fmtMoney } from "@/lib/booking";
import { bahtText } from "@/lib/money";
import { monthName } from "@/lib/rent";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";

const METHOD: Record<string, [string, string]> = { transfer: ["โอนเงิน", "Bank transfer"], cash: ["เงินสด", "Cash"], promptpay: ["พร้อมเพย์", "PromptPay"], other: ["อื่น ๆ", "Other"] };

/** Receipt for money recorded against a back bill (owner only). Exists only after a real payment was recorded with evidence. */
export default async function LegacyReceipt({ params, searchParams }: PageProps<"/doc/legacy/receipt/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : "th";
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { supabase, properties } = await requireUser();
  if (properties[0]?.role !== "owner") return <p className="card m-4">{t("เฉพาะเจ้าของที่พัก", "Owner only")}</p>;
  const { data: x } = await supabase.from("legacy_payments")
    .select("id,amount,paid_on,method,evidence,receipt_no,recorded_at,voided_at,void_reason,legacy_bills(id,room_code,period_month,tenant_name,total,doc_no,origin)")
    .eq("id", id).maybeSingle();
  if (!x) notFound();
  const b = x.legacy_bills as unknown as { id: string; room_code: string; period_month: string; tenant_name: string | null; total: number; doc_no: string | null; origin: string };
  const { data: p } = await supabase.from("properties").select("name,legal_name,address,phone,tax_id,receipt_payee_name").eq("id", properties[0].property_id).single();
  const d = (v: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "long", timeZone: "Asia/Bangkok" }).format(new Date(v.length === 10 ? `${v}T00:00:00+07:00` : v));
  const name = p?.legal_name ?? p?.name ?? "";
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-4 print:max-w-none print:p-0">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/history/${b.id}`} className="text-sm text-sage">← {t("กลับไปที่บิล", "Back to the bill")}</Link>
        <span className="ml-auto flex gap-2">
          <Link href={`?lang=${lang === "en" ? "th" : "en"}`} className="btn min-h-10">{lang === "en" ? "ภาษาไทย" : "English"}</Link>
          <PrintButton label={t("พิมพ์ / PDF", "Print / PDF")} />
        </span>
      </div>
      <article className="paper relative space-y-4 overflow-hidden rounded-2xl border border-line bg-white p-6 text-[14px] text-[#111] print:rounded-none print:border-0" data-legacy-receipt={x.receipt_no}>
        {(x.voided_at || appEnv === "demo") && (
          <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="-rotate-12 text-5xl font-bold text-red-600/25">{x.voided_at ? t("ยกเลิกแล้ว", "VOID") : t("ตัวอย่าง (ทดลอง)", "SAMPLE (DEMO)")}</span>
          </div>
        )}
        <header className="text-center">
          <h1 className="text-lg font-bold">{t("ใบเสร็จรับเงิน", "Receipt")}</h1>
          <p className="font-semibold">{name}</p>
          {p?.address && <p className="text-[12px]">{p.address.replace(/\s*\n\s*/g, " ")}{p.phone ? ` · ${t("โทร", "Tel.")} ${p.phone}` : ""}</p>}
          {p?.tax_id && <p className="text-[12px]">{t("เลขประจำตัวผู้เสียภาษี", "Tax ID")} {p.tax_id}</p>}
        </header>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <dt>{t("เลขที่", "No.")}</dt><dd className="font-semibold">{x.receipt_no}</dd>
          <dt>{t("วันที่รับเงิน", "Received on")}</dt><dd>{d(x.paid_on)}</dd>
          <dt>{t("วันที่ออกใบเสร็จ", "Receipt made")}</dt><dd>{d(x.recorded_at)}</dd>
          <dt>{t("ได้รับเงินจาก", "Received from")}</dt><dd>{b.tenant_name ?? "-"} · {t("ห้อง", "Room")} {b.room_code}</dd>
          <dt>{t("รายการ", "For")}</dt><dd>{t("ค่าเช่าและค่าบริการ ประจำเดือน", "Rent and charges for")} {monthName(b.period_month.slice(0, 7), lang)}{b.doc_no ? ` (${b.doc_no})` : t(" (บิลจากข้อมูลเดิม)", " (bill from old records)")}</dd>
          <dt>{t("วิธีชำระ", "Method")}</dt><dd>{lang === "en" ? METHOD[x.method]?.[1] : METHOD[x.method]?.[0]}</dd>
        </dl>
        <div className="flex items-center justify-between border-y border-[#333] py-3 text-base">
          <b>{t("จำนวนเงิน", "Amount")}</b><b className="tabular-nums">฿{fmtMoney(x.amount)}</b>
        </div>
        {lang === "th" && <p className="text-right">({bahtText(x.amount)})</p>}
        {x.voided_at && <p className="text-sm text-red-700">{t("ยกเลิกแล้ว", "Voided")}: {x.void_reason}</p>}
        <div className="flex justify-end pt-8">
          <div className="w-56 text-center"><div className="border-t border-[#333] pt-1">{p?.receipt_payee_name ?? t("ผู้รับเงิน", "Received by")}</div></div>
        </div>
      </article>
    </main>
  );
}

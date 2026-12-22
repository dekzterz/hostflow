import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { promptPaySvg } from "@/lib/promptpay-qr";
import { InvoiceSheet, SIZES, pickSize, type Size, type Snap } from "../InvoiceSheet";

/** Printable bill (daily or monthly), from the snapshot frozen when it was issued. Print → Save as PDF. */
export default async function InvoiceDoc({ params, searchParams }: PageProps<"/doc/invoice/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : "th";
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const { supabase, properties } = await requireUser();
  const [{ data: inv }, { data: pp }] = await Promise.all([
    supabase.from("invoices").select("id,status,snapshot,void_reason,voided_at,paid,total").eq("id", id).maybeSingle(),
    supabase.from("properties").select("promptpay_id,promptpay_name,promptpay_confirmed_at,receipt_payee_name").eq("id", properties[0].property_id).single(),
  ]);
  if (!inv || !inv.snapshot) notFound();
  const size = pickSize(sp.size, (inv.snapshot as Snap).kind === "monthly" ? "excel" : "a4");
  const Z = SIZES[size];
  const th = Z.thermal;
  const balance = Math.round((Number(inv.total) - Number(inv.paid)) * 100) / 100;
  const qr = (inv.status === "issued" || inv.status === "partial") && balance > 0 && pp?.promptpay_id && pp.promptpay_confirmed_at
    ? await promptPaySvg(pp.promptpay_id, balance).catch(() => null) : null;
  const q = (k: string, v: string) => `/doc/invoice/${id}?lang=${k === "lang" ? v : lang}&size=${k === "size" ? v : size}`;
  const s = inv.snapshot as Snap;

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
      <InvoiceSheet inv={inv} s={s} qr={qr} ppName={pp?.promptpay_name} ppId={pp?.promptpay_confirmed_at ? pp.promptpay_id : null} payee={pp?.receipt_payee_name} size={size} lang={lang} />
    </main>
  );
}

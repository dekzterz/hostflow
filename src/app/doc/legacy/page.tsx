import Link from "next/link";
import { requireUser } from "@/lib/session";
import { monthName, shiftMonth } from "@/lib/rent";
import { addDays } from "@/lib/booking";
import { MonthPicker } from "@/components/MonthPicker";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { ExcelSheet, SIZES, type Snap } from "../invoice/InvoiceSheet";

type Old = {
  id: string; room_code: string; period_month: string; rent: number | null; water: number | null; electric_prev: number | null; electric_curr: number | null;
  electric_amount: number | null; common_fee: number | null; total: number | null; occupied: boolean; tenant_name?: string | null; tenant_address?: string | null;
  origin: string; bill_state: string; doc_no: string | null; doc_date: string | null; paid: number;
};
const n = (v: number | string | null | undefined) => Number(v ?? 0);
/** A name written only in Latin letters is a foreign tenant: their sheet prints in English (like the ENG sheet in Excel). */
const foreign = (name: string | null | undefined) => !!name && /[A-Za-z]/.test(name) && !/[\u0E00-\u0E7F]/.test(name);

/** Old bills from Excel, printed in the Excel layout: dated the 25th of the month before, due on the 5th of the month.
 *  Owner only. A copy for printing: never income, never money owed, never billed again. */
export default async function LegacyDoc({ searchParams }: PageProps<"/doc/legacy">) {
  const sp = await searchParams;
  const pick = sp.lang === "en" || sp.lang === "th" ? sp.lang : "auto";
  const ui = pick === "en" ? "en" : "th";
  const t = (th: string, en: string) => (ui === "en" ? en : th);
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (prop?.role !== "owner") return <p className="card m-4">{t("เฉพาะเจ้าของที่พัก", "Owner only")}</p>;
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : "";
  const [{ data: rows }, { data: p }] = await Promise.all([
    supabase.from("legacy_bills").select("*").eq("property_id", prop.property_id).eq("period_month", `${month || "1900-01"}-01`).eq("occupied", true).neq("bill_state", "draft"),
    supabase.from("properties").select("name,legal_name,address,phone,tax_id,pay_to,bill_note,currency,promptpay_id,promptpay_confirmed_at,receipt_payee_name").eq("id", prop.property_id).single(),
  ]);
  const all = ((rows ?? []) as Old[]).sort((a, b) => a.room_code.localeCompare(b.room_code, "th", { numeric: true }));
  const picked = new Set((Array.isArray(sp.r) ? sp.r : typeof sp.r === "string" ? [sp.r] : []).map(String).filter((x) => x.length <= 20));
  const list = picked.size ? all.filter((r) => picked.has(r.room_code)) : all;
  const issue = month ? `${shiftMonth(month, -1)}-25` : "";
  const due = month ? `${month}-05` : "";
  const q = (k: string, v: string) => {
    const u = new URLSearchParams({ month, lang: pick });
    u.set(k, v);
    for (const x of picked) u.append("r", x);
    return `/doc/legacy?${u}`;
  };
  const snap = (r: Old): Snap => {
    const units = r.electric_curr !== null && r.electric_prev !== null ? n(r.electric_curr) - n(r.electric_prev) : 0;
    const lines: Snap["lines"] = [
      { kind: "rent", description: "ค่าเช่า · Rental", quantity: 1, unit_price: n(r.rent), amount: n(r.rent), prev: null, curr: null },
      ...(n(r.water) ? [{ kind: "water", description: "ค่าน้ำ · Water Supply", quantity: 1, unit_price: n(r.water), amount: n(r.water), prev: null, curr: null }] : []),
      ...(n(r.common_fee) ? [{ kind: "common", description: "ค่าส่วนกลาง · Common fee charge", quantity: 1, unit_price: n(r.common_fee), amount: n(r.common_fee), prev: null, curr: null }] : []),
      ...(n(r.electric_amount) ? [{ kind: "electric", description: "ค่าไฟฟ้า · Electricity", quantity: units, unit_price: units ? Math.round((n(r.electric_amount) / units) * 100) / 100 : n(r.electric_amount),
        amount: n(r.electric_amount), prev: r.electric_prev, curr: r.electric_curr }] : []),
    ];
    const total = r.total !== null ? n(r.total) : lines.reduce((a, l) => a + l.amount, 0);
    // Excel rows keep the dates their sheet carried; a back bill made in the system shows the real day it was issued.
    const back = r.origin === "manual" && r.doc_date;
    return {
      number: r.doc_no ?? "", issue_date: back ? r.doc_date! : issue, due_date: back ? addDays(r.doc_date!, 10) : due, kind: "monthly", period_month: `${month}-01`, customer: r.tenant_name ?? null, room: r.room_code,
      note: p?.bill_note ?? null, total, currency: p?.currency ?? "THB", backdated: false,
      property: { name: p?.name ?? "", legal_name: p?.legal_name ?? null, address: p?.address ?? null, phone: p?.phone ?? null, tax_id: p?.tax_id ?? null },
      pay_to: (p?.pay_to ?? []) as Snap["pay_to"], stay: null, lines,
    };
  };
  const tab = (on: boolean) => `btn min-h-9 px-3 text-xs ${on ? "border-sage bg-sage font-semibold text-sage-ink" : ""}`;

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-4 print:max-w-none print:p-0">
      <style>{SIZES.excel.page}</style>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/bills?month=${month}`} className="text-sm text-sage">← {t("กลับ", "Back")}</Link>
        <div className="ml-auto flex gap-2">{list.length > 0 && <PrintButton label={t(`พิมพ์ ${list.length} ใบ / PDF`, `Print ${list.length} / PDF`)} />}</div>
        <h1 className="w-full text-xl font-semibold">{t("ใบแจ้งค่าเช่าย้อนหลัง", "Back rent invoices")} · {month ? monthName(month, ui) : "-"}</h1>
        <p className="w-full text-sm text-mute" data-legacy-note>{t(
          "แถว Excel ลงวันที่ตามไฟล์เดิม (25 และครบกำหนด 5) · บิลย้อนหลังที่สร้างในระบบลงวันที่ออกจริง",
          "Excel rows keep their sheet dates (25th, due the 5th) · back bills made in the system show the real issue date")}</p>
        <nav className="flex w-full flex-wrap gap-2" aria-label={t("ภาษา", "Language")}>
          <Link href={q("lang", "auto")} className={tab(pick === "auto")}>{t("อัตโนมัติ (ต่างชาติ = อังกฤษ)", "Auto (foreign = English)")}</Link>
          <Link href={q("lang", "th")} className={tab(pick === "th")}>ไทยทั้งหมด</Link>
          <Link href={q("lang", "en")} className={tab(pick === "en")}>All English</Link>
        </nav>
        {month && (
          <div className="w-full"><MonthPicker month={month} base="/doc/legacy" query={{ lang: pick }} lang={ui} /></div>
        )}
        {all.length > 1 && (
          <form method="get" className="w-full rounded-xl border border-line p-3" data-pick-rooms>
            <input type="hidden" name="month" value={month} /><input type="hidden" name="lang" value={pick} />
            <p className="mb-2 text-sm font-semibold">{t("เลือกห้องที่จะพิมพ์ (ไม่เลือก = ทุกห้อง)", "Choose rooms to print (none = all)")}</p>
            <div className="flex flex-wrap gap-2">
              {all.map((r) => (
                <label key={r.id} className="flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-2 text-sm">
                  <input type="checkbox" name="r" value={r.room_code} defaultChecked={picked.has(r.room_code)} className="size-5" />{r.room_code}
                </label>
              ))}
            </div>
            <button className="btn-primary mt-2 min-h-10">{t("แสดงเฉพาะห้องที่เลือก", "Show chosen rooms")}</button>
          </form>
        )}
        {list.length === 0 && <p className="card w-full text-sm">{t("เดือนนี้ไม่มีบิลจาก Excel", "No Excel bills for this month")}</p>}
      </div>
      <div className="space-y-6 print:space-y-0">
        {list.map((r, i) => {
          const lang = pick === "auto" ? (foreign(r.tenant_name) ? "en" : "th") : pick;
          return (
            <div key={r.id} data-legacy-sheet={r.room_code} data-lang={lang} className={i < list.length - 1 ? "break-after-page" : ""}>
              <ExcelSheet inv={{ voided_at: null, void_reason: null, paid: Number(r.paid ?? 0), total: r.total ?? 0 }} s={snap(r)} qr={null} ppName={null}
                ppId={p?.promptpay_confirmed_at ? p.promptpay_id : null} payee={p?.receipt_payee_name} lang={lang}
                refLabel={r.doc_no ? `${lang === "en" ? "No." : "เลขที่"} ${r.doc_no} · ${lang === "en" ? "back bill" : "บิลย้อนหลัง"}` : lang === "en" ? "Copy from the old records (Excel)" : "สำเนาจากข้อมูลเดิม (Excel)"} address={r.tenant_address} />
            </div>
          );
        })}
      </div>
    </main>
  );
}

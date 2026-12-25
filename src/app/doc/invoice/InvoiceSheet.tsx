import { appEnv } from "@/lib/env";
import { fmtMoney } from "@/lib/booking";
import { bahtText } from "@/lib/money";

/** Print Studio paper styles. Thermal rolls use a narrow single-column layout. */
export const SIZES = {
  excel: { th: "แบบ Excel (A5 แนวนอน)", en: "Excel style (A5 landscape)", page: "@page { size: A5 landscape; margin: 8mm; }", box: "max-w-3xl", thermal: false },
  a4: { th: "A4", en: "A4", page: "@page { size: A4; margin: 12mm; }", box: "max-w-2xl", thermal: false },
  a5: { th: "A5 (ครึ่ง A4)", en: "A5 (half A4)", page: "@page { size: A5; margin: 8mm; }", box: "max-w-md", thermal: false },
  "80": { th: "สลิป 80 มม.", en: "80 mm roll", page: "@page { size: 80mm 297mm; margin: 3mm; }", box: "w-[74mm] max-w-full", thermal: true },
  "58": { th: "สลิป 58 มม.", en: "58 mm roll", page: "@page { size: 58mm 297mm; margin: 2mm; }", box: "w-[54mm] max-w-full", thermal: true },
} as const;
export type Size = keyof typeof SIZES;
/** Monthly bills open in the same layout as the Excel "ใบแจ้งค่าเช่าห้องพัก" sheet unless another paper is chosen. */
export const pickSize = (v: unknown, fallback: Size = "a4"): Size => (typeof v === "string" && v in SIZES ? (v as Size) : fallback);

export type Snap = {
  number: string; issue_date: string; due_date: string; kind: string; period_month: string | null; customer: string | null; room: string | null;
  note: string | null; total: number; currency: string; backdated: boolean;
  property: { name: string; legal_name: string | null; address: string | null; phone: string | null; tax_id: string | null };
  pay_to: { bank: string; account_name: string; account_no: string }[];
  stay: { check_in: string; check_out: string } | null;
  lines: { kind?: string; description: string; quantity: number; unit_price: number; amount: number; prev: number | null; curr: number | null }[];
};
const d = (v: string, lang: "th" | "en") =>
  new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));

type Inv = { voided_at: string | null; void_reason: string | null; paid: number | string; total: number | string };

/** One printable bill, drawn from the snapshot frozen when it was issued. Used by the single-bill page and the whole-building print. */
export function InvoiceSheet({ inv, s, qr, ppName, ppId, payee, size, lang }: {
  inv: Inv; s: Snap; qr: string | null; ppName: string | null | undefined; ppId?: string | null; payee?: string | null; size: Size; lang: "th" | "en";
}) {
  if (size === "excel") return <ExcelSheet inv={inv} s={s} qr={qr} ppName={ppName} ppId={ppId} payee={payee} lang={lang} />;
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const Z = SIZES[size];
  const th = Z.thermal;
  const balance = Math.round((Number(inv.total) - Number(inv.paid)) * 100) / 100;
  const mname = s.period_month ? new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${s.period_month}T00:00:00Z`)) : null;
  return (
    <article className={`paper relative mx-auto overflow-hidden bg-white text-[#222] print:shadow-none ${th
      ? `${Z.box} rounded-md p-2 shadow-sm print:rounded-none print:p-0 ${size === "58" ? "text-[11px] leading-snug" : "text-xs leading-snug"}`
      : "rounded-xl p-6 shadow-sm print:rounded-none print:p-2"}`}>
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
        <div className={`flex justify-between ${th ? "pt-1" : "pt-1 text-sm"}`}><span>{t("ชำระแล้ว", "Paid")} {fmtMoney(Number(inv.paid))}</span><b>{t("คงเหลือ", "Balance")} {fmtMoney(balance)}</b></div>
      )}
      {qr && (
        <section className={`keep mt-3 flex items-center gap-3 ${th ? "flex-col text-center" : "text-sm"}`}>
          <div className={th ? "w-[34mm]" : "w-32 shrink-0"} dangerouslySetInnerHTML={{ __html: qr }} />
          <div>
            <div className="font-semibold">{t("สแกนจ่ายพร้อมเพย์", "Scan to pay (PromptPay)")} {fmtMoney(balance)} {t("บาท", "THB")}</div>
            <div>{t("ผู้รับ", "To")} {ppName}</div>
            <div className="text-[#666]">{t("โอนแล้วกรุณาส่งสลิป การสแกน QR ยังไม่ถือว่าชำระ", "Please send the slip after paying. Scanning is not payment.")}</div>
          </div>
        </section>
      )}
      {s.pay_to?.length > 0 && (
        <section className={`keep ${th ? "mt-2" : "mt-4 text-sm"}`}>
          <div className="font-semibold">{t("ชำระโดยโอนเข้าบัญชี", "Please pay to")}</div>
          {s.pay_to.map((p, i) => <div key={i}>{p.bank} {p.account_no} {p.account_name}</div>)}
        </section>
      )}
      {s.note && <p className="mt-3 whitespace-pre-line text-sm">{s.note}</p>}
      {inv.voided_at && <p className="mt-4 text-sm text-red-700">{t("ยกเลิกแล้ว", "Voided")}: {inv.void_reason}</p>}
    </article>
  );
}

/** Same rows and order as the Excel sheet: rent, water, common fee, electricity (old - new meter), then anything else. */
const ORDER: Record<string, number> = { rent: 1, room: 1, water: 2, common: 3, electric: 4 };
const half = (d: string, lang: "th" | "en") => {
  const [th, en] = d.split(" · ");
  return lang === "en" ? (en ?? th) : th;
};

/** A PromptPay phone number written the way the Excel sheet does (089-1065577); other IDs as they are. */
const ppShow = (v: string) => /^0\d{9}$/.test(v) ? `${v.slice(0, 3)}-${v.slice(3)}` : v;

export function ExcelSheet({ inv, s, qr, ppName, ppId, payee, lang, refLabel, address }: {
  inv: Inv; s: Snap; qr: string | null; ppName: string | null | undefined; ppId?: string | null; payee?: string | null; lang: "th" | "en";
  /** Shown instead of the bill number (old bills from Excel have none). */ refLabel?: string;
  address?: string | null;
}) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const balance = Math.round((Number(inv.total) - Number(inv.paid)) * 100) / 100;
  const mname = s.period_month ? new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${s.period_month}T00:00:00Z`)) : "";
  const floor = s.room && /^\d{3,}$/.test(s.room) ? s.room.slice(0, -2) : null;
  const lines = [...s.lines].sort((a, b) => (ORDER[a.kind ?? ""] ?? 9) - (ORDER[b.kind ?? ""] ?? 9));
  const name = s.property.legal_name ?? s.property.name;
  const cell = "border border-[#333] px-0.5 py-1 sm:px-2 print:py-0.5";
  // Like the Excel sheet: whole numbers without ".00"
  const qty = (n: number) => (Number.isInteger(Number(n)) ? Number(n).toLocaleString("en-US") : fmtMoney(n));
  const label = (l: Snap["lines"][number]) => {
    const h = half(l.description, lang);
    return l.kind === "rent" && mname && /^(ค่าเช่า|Rent)$/.test(h.trim()) ? `${h}${t(` (เดือน${mname})`, ` (${mname})`)}` : h;
  };
  return (
    <article data-excel-invoice className="paper relative mx-auto max-w-3xl overflow-hidden bg-white p-3 text-[13px] sm:p-6 leading-snug text-[#111] shadow-sm print:p-0 print:shadow-none">
      {(inv.voided_at || appEnv === "demo") && (
        <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
          <span className="-rotate-12 text-5xl font-bold text-red-600/25">{inv.voided_at ? t("ยกเลิกแล้ว", "VOID") : t("ตัวอย่าง (ทดลอง)", "SAMPLE (DEMO)")}</span>
        </div>
      )}
      <h1 className="text-center text-base font-bold">{t(`ใบแจ้งค่าเช่าห้องพัก ${name}`, `${name} Invoice`)}</h1>
      {(s.property.address || s.property.phone) && (
        <p className="text-center">{s.property.address?.replace(/\s*\n\s*/g, " ")}{s.property.phone ? `   ${t("โทร", "Tel.")} ${s.property.phone}` : ""}</p>
      )}
      <p className="mt-1 text-center">{t("ประจำเดือน", "For")} {mname}<span className="ml-4 text-[11px] text-[#555]">{refLabel ?? `${t("เลขที่", "No.")} ${s.number}`}</span></p>
      <div className="mt-3 grid grid-cols-[auto_1fr_auto_auto] gap-x-3 gap-y-1">
        <span>{t("ชื่อผู้เช่า", "Name :")}</span><b>{s.customer ?? "-"}</b>
        <span className="text-right">{t("ห้อง", "ROOM No.")}</span><b className="text-lg leading-none">{s.room ?? "-"}</b>
        <span>{address ? t("ที่อยู่", "Address") : ""}</span><span>{address ?? ""}</span>
        <span className="text-right">{t("ชั้นที่", "FLOOR No.")}</span><span>{floor ?? "-"}</span>
      </div>
      <table className="mt-2 w-full table-fixed border-collapse text-[11px] sm:text-[13px]">
        <thead>
          <tr className="text-center">
            <th className={`${cell} w-[8%] font-normal sm:w-[9%]`}><span className="sm:hidden">{t("ที่", "#")}</span><span className="hidden sm:inline">{t("ลำดับที่", "List")}</span></th>
            <th className={`${cell} font-normal`}>{t("รายการ", "Details")}</th>
            <th className={`${cell} w-[14%] font-normal sm:w-[13%]`}>{t("จำนวนหน่วย", "Unit")}</th>
            <th className={`${cell} w-[18%] font-normal`}>{t("ราคาต่อหน่วย", "Price / Unit")}</th>
            <th className={`${cell} w-[24%] font-normal sm:w-[21%]`}>{t("จำนวนเงิน (บาท)", "Total (bht.)")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i} data-line={l.kind ?? "other"} className="text-center">
              <td className={cell}>{i + 1}</td>
              <td className={`${cell} text-left`}>
                {label(l)}
                {l.prev !== null && l.curr !== null && <span className="block tabular-nums sm:ml-3 sm:inline">{qty(l.prev)} - {qty(l.curr)}</span>}
              </td>
              <td className={`${cell} whitespace-nowrap tabular-nums`}>{qty(l.quantity)}</td>
              <td className={`${cell} whitespace-nowrap tabular-nums ${l.kind === "electric" ? "font-bold" : ""}`}>{qty(l.unit_price)}</td>
              <td className={`${cell} whitespace-nowrap tabular-nums`}>{qty(l.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="text-[13px] font-bold sm:text-base sm:print:text-[15px]">
            <td className={`${cell} text-center`} colSpan={4}>{t("รวมเป็นเงินทั้งสิ้น", "Total")}</td>
            <td className={`${cell} whitespace-nowrap text-center tabular-nums`} data-total><span className="underline">{qty(s.total)}</span></td>
          </tr>
        </tfoot>
      </table>
      {lang === "th" && <p className="mt-1 text-right">({bahtText(s.total)})</p>}
      {Number(inv.paid) > 0 && <p className="text-right">{t("ชำระแล้ว", "Paid")} {fmtMoney(Number(inv.paid))} · <b>{t("คงเหลือ", "Balance")} {fmtMoney(balance)}</b></p>}
      <div className="mt-2 text-center print:flex print:flex-wrap print:items-baseline print:justify-center print:gap-x-4 print:mt-1">
      <p className="text-base font-bold text-red-600">{t("กรุณาชำระภายในวันที่", "Please make payment by")} {d(s.due_date, lang)}</p>
      <p className="text-[11px] text-[#555]">{t("วันที่ออกใบแจ้ง", "Date")} {d(s.issue_date, lang)}</p>
      </div>
      <div className="keep mt-2 flex items-start gap-4 print:mt-1">
        <div className="flex-1 space-y-0.5">
          <div className="flex gap-4"><span className="font-semibold">{t("การรับชำระ", "Payment")}</span>{ppId ? <span>PromptPay {ppShow(ppId)}</span> : qr && ppName ? <span>PromptPay · {ppName}</span> : null}</div>
          <div>1. {t(`ชำระที่สำนักงาน ${name}${payee ? ` กับ${payee} เท่านั้น` : ""}`, `Pay at the office, ${name}${payee ? ` (to ${payee} only)` : ""}`)}</div>
          {s.pay_to?.length > 0 && (
            <div>2. {t("ชำระเข้าบัญชี", "Bank transfer")}
              {s.pay_to.map((p, i) => <div key={i} className="ml-5">{p.account_name} · {p.bank} · {t("หมายเลขบัญชี", "Account no.")} {p.account_no}</div>)}
            </div>
          )}
          {s.note && <p className="whitespace-pre-line">{s.note}</p>}
        </div>
        {qr && (
          <div className="w-28 shrink-0 text-center text-[11px] print:w-24">
            <div dangerouslySetInnerHTML={{ __html: qr }} />
            {t("สแกนจ่าย", "Scan to pay")} {fmtMoney(balance)}
          </div>
        )}
      </div>
      {inv.voided_at && <p className="mt-3 text-red-700">{t("ยกเลิกแล้ว", "Voided")}: {inv.void_reason}</p>}
    </article>
  );
}

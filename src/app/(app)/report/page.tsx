import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtMoney } from "@/lib/booking";

type Month = { month: string; income: { monthly: number; daily: number; daily_channel_fee: number; other: number }; expenses: number;
  cash_in: { monthly: number; daily: number; deposits_received: number; refunds: number } };

/** 12-month financial report: income earned (monthly rent vs daily rooms), expenses, cash received. Deposits shown apart. */
export default async function Report({ searchParams }: PageProps<"/report">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลการเงิน", "You don't have permission to see money")}</p>;
  const thisYear = Number(todayInBangkok().slice(0, 4));
  const year = typeof sp.year === "string" && /^\d{4}$/.test(sp.year) ? Number(sp.year) : thisYear;
  const { data, error } = await supabase.rpc("finance_year", { p_property: prop.property_id, p_year: year });
  if (error) return <p className="err">{error.message}</p>;
  const rows = (data ?? []) as Month[];
  const n = (v: number | string) => Number(v);
  const inc = (m: Month) => n(m.income.monthly) + n(m.income.daily) - n(m.income.daily_channel_fee) + n(m.income.other);
  const sum = (f: (m: Month) => number) => rows.reduce((a, m) => a + f(m), 0);
  const mn = (m: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "short", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
  const max = Math.max(1, ...rows.map((m) => Math.max(inc(m), n(m.expenses))));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Link href={`/report?year=${year - 1}`} className="btn" aria-label={t("ปีก่อน", "Previous year")}>‹</Link>
        <h1 className="text-xl font-semibold">{t("รายงานการเงิน", "Financial report")} {lang === "th" ? year + 543 : year}</h1>
        <Link href={`/report?year=${year + 1}`} className="btn" aria-label={t("ปีถัดไป", "Next year")}>›</Link>
      </div>
      <Link href="/report/electric" className="card flex items-center justify-between p-3 text-sm"><span><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("ค่าไฟทั้งอาคาร: ห้องเช่า, Airbnb, ห้องเก็บของ, บิลการไฟฟ้า", "Building electricity: rentals, Airbnb, storage, utility bill")}</span><span className="text-sage">›</span></Link>
      <Link href="/report/daily-rooms" className="card flex items-center justify-between p-3 text-sm"><span><Icon name="bed" className="inline size-[1.1em] align-[-0.15em]" /> {t("ต้นทุนและกำไรห้องรายวัน / Airbnb (เทียบรายห้อง)", "Daily / Airbnb rooms: cost and profit, room by room")}</span><span className="text-sage">›</span></Link>
      {prop.role === "owner" && (
        <section className="card space-y-2 p-3 text-sm" aria-label={t("เอกสารภาษีและรายได้", "Tax and income documents")}>
          <h2 className="font-semibold">{t("เอกสารภาษีและรายได้", "Tax and income documents")}</h2>
          <div className="grid gap-2 sm:grid-cols-3">
            <Link href={`/doc/tax-summary?year=${year}`} className="btn min-h-10 text-xs"><Icon name="printer" className="size-4" />{t("สรุปรายได้ทั้งปี (ยื่นภาษี)", "Yearly income summary")}</Link>
            <Link href="/doc/income-letter?months=6" className="btn min-h-10 text-xs"><Icon name="printer" className="size-4" />{t("หนังสือรับรองรายได้", "Income letter")}</Link>
            <Link href="/monthly" className="btn min-h-10 text-xs">{t("ใบเสร็จผู้เช่า (ในหน้าผู้เช่าแต่ละห้อง)", "Tenant receipts (on each lease)")}</Link>
          </div>
          <p className="text-xs text-mute">{t("สรุปตัวเลขเท่านั้น ไม่คำนวณภาษี ให้นักบัญชียืนยันก่อนยื่น", "Figures only, no tax worked out. Have an accountant check before filing.")}</p>
        </section>
      )}
      <Link href="/report/range" className="card flex items-center justify-between p-3 text-sm"><span><Icon name="calendar" className="inline size-[1.1em] align-[-0.15em]" /> {t("ดูตามช่วงวันที่ (รายวัน/สัปดาห์/เดือน/ปี) แยกเงินรับจริงกับรายได้ตามการจอง", "By date range (day / week / month / year), cash kept apart from booked income")}</span><span className="text-sage">›</span></Link>
      <div className="grid grid-cols-2 gap-2 text-sm">
        <div className="card p-3"><div className="text-xs text-mute">{t("รายได้สุทธิ (หลังค่าธรรมเนียม Airbnb)", "Net income (after Airbnb fees)")}</div><b className="text-lg">฿{fmtMoney(sum(inc))}</b>
          <div className="text-xs text-mute">{t("รายเดือน", "monthly")} {fmtMoney(sum((m) => n(m.income.monthly)))} · {t("รายวัน", "daily")} {fmtMoney(sum((m) => n(m.income.daily) - n(m.income.daily_channel_fee)))} · {t("อื่น ๆ", "other")} {fmtMoney(sum((m) => n(m.income.other)))}</div></div>
        <div className="card p-3"><div className="text-xs text-mute">{t("ค่าใช้จ่าย", "Expenses")}</div><b className="text-lg">฿{fmtMoney(sum((m) => n(m.expenses)))}</b></div>
        <div className="card p-3"><div className="text-xs text-mute">{t("กำไร (รายได้ − ค่าใช้จ่าย)", "Profit (income − expenses)")}</div><b className="text-lg">฿{fmtMoney(sum(inc) - sum((m) => n(m.expenses)))}</b></div>
        <div className="card p-3"><div className="text-xs text-mute">{t("เงินประกันรับ / คืน (ไม่ใช่รายได้)", "Deposits in / out (not income)")}</div><b className="text-lg">฿{fmtMoney(sum((m) => n(m.cash_in.deposits_received)))}</b><div className="text-xs text-mute">{t("คืน", "refunded")} {fmtMoney(sum((m) => n(m.cash_in.refunds)))}</div></div>
      </div>

      <section className="card space-y-1 text-xs" aria-label={t("กราฟรายได้และค่าใช้จ่าย", "Income and expenses chart")}>
        {rows.map((m) => (
          <div key={m.month} className="grid grid-cols-[2.5rem_1fr] items-center gap-2">
            <span className="text-mute">{mn(m.month)}</span>
            <span className="space-y-0.5">
              <span className="block h-2.5 rounded bg-sage" style={{ width: `${(inc(m) / max) * 100}%` }} title={`${t("รายได้", "Income")} ${fmtMoney(inc(m))}`} />
              <span className="block h-2.5 rounded bg-warn" style={{ width: `${(n(m.expenses) / max) * 100}%` }} title={`${t("ค่าใช้จ่าย", "Expenses")} ${fmtMoney(m.expenses)}`} />
            </span>
          </div>
        ))}
        <p className="flex gap-3 pt-1 text-mute"><span><span className="mr-1 inline-block size-2.5 rounded bg-sage" />{t("รายได้", "Income")}</span><span><span className="mr-1 inline-block size-2.5 rounded bg-warn" />{t("ค่าใช้จ่าย", "Expenses")}</span></p>
      </section>

      <div className="card overflow-x-auto p-0">
        <table className="w-full text-right text-xs">
          <thead className="text-mute"><tr><th className="p-2 text-left">{t("เดือน", "Month")}</th><th className="p-2">{t("ค่าเช่า", "Rent")}</th><th className="p-2">{t("รายวัน", "Daily")}</th><th className="p-2">{t("อื่น ๆ", "Other")}</th><th className="p-2">{t("ค่าใช้จ่าย", "Exp.")}</th><th className="p-2">{t("รับจริง", "Cash in")}</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.month} className="border-t border-line">
                <td className="p-2 text-left">{mn(m.month)}</td>
                <td className="p-2">{fmtMoney(m.income.monthly)}</td>
                <td className="p-2">{fmtMoney(n(m.income.daily) - n(m.income.daily_channel_fee))}</td>
                <td className="p-2">{fmtMoney(m.income.other)}</td>
                <td className="p-2">{fmtMoney(m.expenses)}</td>
                <td className="p-2">{fmtMoney(n(m.cash_in.monthly) + n(m.cash_in.daily))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-mute">{t("รายได้ = ค่าเช่าจากบิลที่ออกของเดือนนั้น + รายได้ห้องรายวันตามคืนที่พัก + รายได้อื่น ๆ (เช่น ค่าทำความสะอาด/ค่าเสียหายที่หักจากเงินประกัน) · รับจริง = เงินที่เข้าในเดือนนั้น (ไม่รวมเงินประกัน และไม่รวมการหักจากเงินประกัน) · บิลนำเข้าที่ยังไม่ยืนยันไม่นับ", "Income = rent on issued bills for that month + daily room income by night + other income (e.g. cleaning / damage kept from a deposit) · Cash in = money received that month (excl. deposits and deposit deductions) · Unconfirmed imported bills are not counted.")}</p>
    </div>
  );
}

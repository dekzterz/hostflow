import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { errorText } from "@/lib/errors";
import {
  GROUPS, cashIncome, depositNet, earned, isEmpty, netCash, operatingCash, periodEnd, presets, v, validDate,
  type Fig, type Group, type RangeReport,
} from "@/lib/finance-range";

const GROUP_LABEL: Record<Group, [string, string]> = { day: ["รายวัน", "Daily"], week: ["รายสัปดาห์", "Weekly"], month: ["รายเดือน", "Monthly"], year: ["รายปี", "Yearly"] };

/** Financial report for any date range: cash really received kept apart from booked income and billed amounts. */
export default async function RangeReportPage({ searchParams }: PageProps<"/report/range">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลการเงิน", "You don't have permission to see money")}</p>;
  const today = todayInBangkok();
  const quick = presets(today);
  const from = validDate(sp.from) ? sp.from : quick[1].from;
  const to = validDate(sp.to) ? sp.to : today;
  const group: Group = GROUPS.includes(sp.group as Group) ? (sp.group as Group) : "day";
  const showEmpty = sp.empty === "1";
  const qs = (o: Record<string, string>) => new URLSearchParams({ from, to, group, ...o }).toString();

  const { data, error } = await supabase.rpc("finance_range", { p_property: prop.property_id, p_from: from, p_to: to, p_group: group });
  const r = data as RangeReport | null;
  const T = r?.totals ?? {};
  const rows = (r?.rows ?? []).filter((x) => showEmpty || !isEmpty(x));
  const hidden = (r?.rows.length ?? 0) - rows.length;
  const be = (d: string) => (lang === "th" ? Number(d.slice(0, 4)) + 543 : d.slice(0, 4));
  const period = (start: string) => {
    const end = periodEnd(start, group, to);
    if (group === "day") return fmtDate(start, lang, { day: "numeric", month: "short", weekday: "short" });
    if (group === "week") return `${fmtDate(start, lang)} – ${fmtDate(end, lang)}`;
    if (group === "month") return fmtDate(start, lang, { month: "short", year: "2-digit" });
    return String(be(start));
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t("รายงานการเงินตามช่วงวันที่", "Financial report by date range")}</h1>
        <Link href="/report" className="text-sm text-sage">{t("รายงานทั้งปี ›", "Yearly ›")}</Link>
      </div>

      <form className="card grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" method="get">
        <label className="space-y-1"><span className="label">{t("ตั้งแต่", "From")}</span><input type="date" name="from" defaultValue={from} className="field" required /></label>
        <label className="space-y-1"><span className="label">{t("ถึง", "To")}</span><input type="date" name="to" defaultValue={to} className="field" required /></label>
        <label className="space-y-1"><span className="label">{t("แสดงเป็น", "Show")}</span>
          <select name="group" defaultValue={group} className="field">{GROUPS.map((g) => <option key={g} value={g}>{GROUP_LABEL[g][lang === "en" ? 1 : 0]}</option>)}</select>
        </label>
        <button className="btn-primary self-end">{t("ดูรายงาน", "Show")}</button>
        <div className="col-span-2 flex flex-wrap gap-1.5 sm:col-span-4">
          {quick.map((q) => (
            <Link key={q.key} href={`/report/range?${new URLSearchParams({ from: q.from, to: q.to, group: q.group })}`}
              className={`inline-flex min-h-9 items-center rounded-full border px-3 text-sm transition-colors ${q.from === from && q.to === to ? "border-sage bg-sage font-semibold text-sage-ink" : "border-line bg-panel hover:bg-hover"}`} aria-current={q.from === from && q.to === to ? "page" : undefined}>{lang === "en" ? q.en : q.th}</Link>
          ))}
        </div>
      </form>

      {error ? <p className="err">{errorText(error.message, lang)}</p> : r && (
        <>
          <p className="text-sm text-mute">{fmtDate(from, lang, { day: "numeric", month: "short", year: "numeric" })} – {fmtDate(to, lang, { day: "numeric", month: "short", year: "numeric" })} · {GROUP_LABEL[group][lang === "en" ? 1 : 0]}</p>

          <section className="card space-y-2 text-sm">
            <h2 className="font-semibold"><Icon name="money" className="inline size-[1.1em] align-[-0.15em]" /> {t("เงินที่ได้รับจริง", "Cash actually received")}</h2>
            <dl className="divide-y divide-line">
              <Row k={t("Airbnb (เงินโอนเข้า)", "Airbnb (paid out)")} v={v(T, "cash_airbnb")} />
              <Row k={t("ห้องรายวัน จองตรง/อื่น ๆ", "Daily rooms, direct / other")} v={v(T, "cash_direct")} />
              <Row k={t("ห้องรายเดือน (ค่าเช่า/บิล)", "Monthly rooms (rent / bills)")} v={v(T, "cash_monthly")} />
              {v(T, "cash_other") > 0 && <Row k={t("รายได้อื่น (เงินสด)", "Other cash income")} v={v(T, "cash_other")} />}
              <Row k={t("รวมรับ", "Total in")} v={cashIncome(T)} strong />
              <Row k={t("คืนเงินแขก/ผู้เช่า", "Refunds")} v={-v(T, "refunds")} />
              <Row k={t("ค่าใช้จ่าย", "Expenses")} v={-v(T, "expenses")} />
              <Row k={t("คงเหลือจากการดำเนินงาน", "Operating cash")} v={operatingCash(T)} strong />
              <Row k={t("รับเงินประกัน (ไม่ใช่รายได้)", "Deposits received (not income)")} v={v(T, "deposits_in")} />
              <Row k={t("คืนเงินประกัน", "Deposits returned")} v={-v(T, "deposits_out")} />
              <Row k={t("กระแสเงินสดสุทธิ", "Net cash flow")} v={netCash(T)} strong />
            </dl>
            <p className="text-xs text-mute">{t("นับตามวันที่เงินเข้าหรือออกจริง การหักบิลจากเงินประกันไม่นับซ้ำ เงินประกันนับในกระแสเงินสดสุทธิ เพราะเป็นเงินที่อยู่ในมือจริง แต่ต้องคืนผู้เช่า", "By the date money really moved. Bills paid from a deposit are not counted again. Deposits are in net cash flow because the money is really held, but it is owed back.")}</p>
          </section>

          <section className="card space-y-2 text-sm">
            <h2 className="font-semibold"><Icon name="bill" className="inline size-[1.1em] align-[-0.15em]" /> {t("รายได้ตามการจอง และยอดเรียกเก็บ (ยังไม่ใช่เงินที่ได้รับ)", "Booked income and amounts billed (not cash yet)")}</h2>
            <dl className="divide-y divide-line">
              <Row k={t("Airbnb ราคาที่แขกจ่าย", "Airbnb guest price")} v={v(T, "airbnb_gross")} />
              <Row k={t("ค่าธรรมเนียม Airbnb", "Airbnb fees")} v={-v(T, "airbnb_fee")} />
              <Row k={t("Airbnb สุทธิ", "Airbnb net")} v={v(T, "airbnb_gross") - v(T, "airbnb_fee")} />
              <Row k={t("ห้องรายวัน จองตรง/อื่น ๆ", "Daily rooms, direct / other")} v={v(T, "direct_gross")} />
              <Row k={t("ห้องรายเดือน เรียกเก็บ (ตามวันที่ออกบิล)", "Monthly rooms billed (by issue date)")} v={v(T, "monthly_billed")} />
              <Row k={t("รายได้อื่น (เช่น หักค่าทำความสะอาดจากเงินประกัน)", "Other income (e.g. cleaning kept from a deposit)")} v={v(T, "other_income")} />
              <Row k={t("รวมรายได้", "Total income")} v={earned(T)} strong />
            </dl>
            <p className="text-xs text-mute">{t("ห้องรายวันคิดตามคืนที่พักในช่วงนี้ (การจองที่คาบเกี่ยวจะแบ่งตามจำนวนคืน) ส่วนต่างกับเงินที่ได้รับจริงคือยอดที่ยังไม่ได้รับ หรือรับไว้ล่วงหน้า", "Daily rooms by the nights stayed in this range (stays across the range are split by night). The gap to cash is money not received yet, or received in advance.")}</p>
            {r.missing_price > 0 && <p className="rounded-xl bg-warn-bg p-2 text-warn">⚠ {t(`มี ${r.missing_price} การจองที่ยังไม่มีราคา จึงยังไม่ถูกนับ`, `${r.missing_price} booking(s) have no price yet and are not counted`)}</p>}
          </section>

          <section className="card space-y-2 p-0 text-sm">
            <div className="flex items-center justify-between p-3 pb-0">
              <h2 className="font-semibold">{t("แยกตามช่วง", "By period")}</h2>
              <a href={`/report/range/export?${qs({})}`} className="text-sage">{t("ดาวน์โหลด CSV", "Download CSV")}</a>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="text-mute">
                  <tr>
                    <th className="p-2 text-left">{t("ช่วง", "Period")}</th>
                    <th className="p-2">Airbnb</th><th className="p-2">{t("รายเดือน", "Monthly")}</th><th className="p-2">{t("จองตรง", "Direct")}</th>
                    <th className="p-2">{t("ค่าใช้จ่าย", "Exp.")}</th><th className="p-2">{t("ประกัน", "Dep.")}</th><th className="p-2">{t("เงินสดสุทธิ", "Net cash")}</th>
                    <th className="p-2 text-mute">{t("รายได้ตามการจอง", "Booked")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x: Fig & { start: string }) => (
                    <tr key={x.start} className="border-t border-line">
                      <td className="whitespace-nowrap p-2 text-left">{period(x.start)}</td>
                      <td className="p-2">{fmtMoney(v(x, "cash_airbnb"))}</td>
                      <td className="p-2">{fmtMoney(v(x, "cash_monthly"))}</td>
                      <td className="p-2">{fmtMoney(v(x, "cash_direct") + v(x, "cash_other"))}</td>
                      <td className="p-2">{fmtMoney(-v(x, "expenses") - v(x, "refunds"))}</td>
                      <td className="p-2">{fmtMoney(depositNet(x))}</td>
                      <td className={`p-2 font-semibold ${netCash(x) < 0 ? "text-warn" : ""}`}>{fmtMoney(netCash(x))}</td>
                      <td className="p-2 text-mute">{fmtMoney(earned(x))}</td>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan={8} className="p-3 text-center text-mute">{t("ไม่มีรายการในช่วงนี้", "Nothing in this range")}</td></tr>}
                </tbody>
              </table>
            </div>
            {hidden > 0 && <p className="p-3 pt-0 text-xs text-mute">{t(`ซ่อน ${hidden} ช่วงที่ไม่มีรายการ`, `${hidden} empty period(s) hidden`)} · <Link href={`/report/range?${qs({ empty: "1" })}`} className="text-sage">{t("แสดงทั้งหมด", "Show all")}</Link></p>}
            <p className="p-3 pt-0 text-xs text-mute">{t("ค่าใช้จ่าย = ค่าใช้จ่าย + เงินคืนแขก · ประกัน = รับ − คืน · ทุกช่องยกเว้น \"รายได้ตามการจอง\" เป็นเงินที่เข้าออกจริง", "Exp. = expenses + refunds · Dep. = in − out · Every column except \"Booked\" is real cash.")}</p>
          </section>
        </>
      )}
    </div>
  );
}

function Row({ k, v: val, strong }: { k: string; v: number; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 py-1.5 ${strong ? "font-semibold" : ""}`}>
      <dt className={strong ? "" : "text-mute"}>{k}</dt>
      <dd className={val < 0 ? "text-warn" : ""}>{val < 0 ? "−" : ""}฿{fmtMoney(Math.abs(val))}</dd>
    </div>
  );
}

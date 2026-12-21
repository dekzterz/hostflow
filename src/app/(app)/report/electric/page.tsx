import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtMoney } from "@/lib/booking";
import { monthName, shiftMonth } from "@/lib/rent";
import { saveCostRateAction, saveUtilityBillAction, voidUtilityBillAction } from "./actions";

type Group = { rooms: number; with_units: number; units: number; cost: number | null };
type Overview = {
  month: string; rate: { rate: number | null; source: "actual" | "estimate" | "none"; bill_units: number | null; bill_amount: number | null };
  groups: Partial<Record<"monthly" | "daily" | "storage", Group>>;
  sub_units: number; sub_complete: boolean; main_units: number | null; main_amount: number | null;
  unmetered_units: number | null; unmetered_cost: number | null; charged_rate: number | null;
  billed: { issued: number; draft: number; units: number }; monthly_margin: number | null; building_margin: number | null;
};

/** Building electricity for one month: rooms by use, main meter vs room meters, tenant income vs real cost. */
export default async function ElectricPage({ searchParams }: PageProps<"/report/electric">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลการเงิน", "You don't have permission to see money")}</p>;
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) && sp.month <= today.slice(0, 7) ? sp.month : today.slice(0, 7);
  const [{ data, error }, { data: bills }, { data: p }] = await Promise.all([
    supabase.rpc("electricity_overview", { p_property: prop.property_id, p_month: `${month}-01` }),
    supabase.from("utility_bills").select("id,period_from,period_to,units,amount,main_reading,note,voided_at,void_reason,created_at")
      .eq("property_id", prop.property_id).eq("kind", "electric").eq("period_month", `${month}-01`).order("created_at", { ascending: false }),
    supabase.from("properties").select("electric_cost_rate").eq("id", prop.property_id).single(),
  ]);
  if (error || !data) return <p className="err">{error?.message ?? "error"}</p>;
  const o = data as Overview;
  const live = (bills ?? []).find((b) => !b.voided_at);
  const edit = can(prop, "finance_edit");
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const src = o.rate.source;
  const tag = (s: "actual" | "estimate" | "none") =>
    s === "actual" ? <span className="rounded bg-sage2 px-1.5 text-[10px]">{t("ยอดจริง", "actual")}</span>
    : s === "estimate" ? <span className="rounded bg-warn-bg px-1.5 text-[10px] text-warn">{t("ประมาณการ", "estimate")}</span>
    : <span className="rounded bg-soft px-1.5 text-[10px] text-mute">{t("ยังไม่มีข้อมูล", "no data")}</span>;
  const money = (v: unknown) => (n(v) === null ? "–" : `฿${fmtMoney(n(v)!)}`);
  const G: [keyof Overview["groups"], string, string][] = [["monthly", "ห้องเช่ารายเดือน", "Monthly rentals"], ["daily", "ห้องรายวัน / Airbnb", "Daily / Airbnb"], ["storage", "ห้องเก็บของ", "Storage"]];

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/report" className="text-sm text-sage">← {t("รายงาน", "Reports")}</Link>
      <h1 className="text-2xl font-semibold"><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("ภาพรวมค่าไฟทั้งอาคาร", "Building electricity")}</h1>
      <Notice sp={sp} lang={lang} />
      <nav className="flex items-center justify-between rounded-xl bg-soft p-1">
        <Link href={`/report/electric?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{monthName(month, lang)}</span>
        {month < today.slice(0, 7) ? <Link href={`/report/electric?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link> : <span className="size-11" />}
      </nav>

      <section className="card space-y-2 text-sm">
        <div className="flex items-center justify-between">
          <span>{t("ต้นทุนค่าไฟต่อหน่วย", "Cost per unit")}</span>
          <span className="flex items-center gap-2"><b>{n(o.rate.rate) === null ? "–" : `฿${n(o.rate.rate)!.toFixed(2)}`}</b>{tag(src)}</span>
        </div>
        <div className="flex items-center justify-between text-mute">
          <span>{t("อัตราที่เก็บจากผู้เช่า", "Rate charged to tenants")}</span><span>{n(o.charged_rate) === null ? "–" : `฿${n(o.charged_rate)!.toFixed(2)}`}</span>
        </div>
        <p className="text-xs text-mute">{src === "actual" ? t("คำนวณจากบิลการไฟฟ้าเดือนนี้ (ยอดเงิน ÷ หน่วย)", "From this month's utility bill (amount ÷ units)")
          : src === "estimate" ? t("ยังไม่มีบิลการไฟฟ้าที่มีจำนวนหน่วย จึงใช้อัตราประมาณการที่ตั้งไว้", "No utility bill with units yet, so the estimate rate is used")
          : t("ยังไม่มีบิลการไฟฟ้าและยังไม่ได้ตั้งอัตราประมาณการ ต้นทุนจึงยังคำนวณไม่ได้", "No utility bill and no estimate rate yet, so cost can't be worked out")}</p>
      </section>

      <section className="card space-y-2 text-sm" aria-label={t("แยกตามประเภทห้อง", "By room use")}>
        <h2 className="font-semibold">{t("หน่วยและต้นทุนตามประเภทห้อง", "Units and cost by room use")}</h2>
        <table className="w-full">
          <thead className="text-left text-xs text-mute"><tr><th className="py-1">{t("ประเภท", "Use")}</th><th className="text-right">{t("จดแล้ว", "Read")}</th><th className="text-right">{t("หน่วย", "Units")}</th><th className="text-right">{t("ต้นทุน", "Cost")}</th></tr></thead>
          <tbody>
            {G.map(([k, th, en]) => { const g = o.groups[k]; if (!g) return null; return (
              <tr key={k} className="border-t border-line"><td className="py-1">{lang === "en" ? en : th}</td>
                <td className="text-right">{g.with_units}/{g.rooms}</td><td className="text-right">{fmtMoney(g.units)}</td><td className="text-right">{money(g.cost)}</td></tr>); })}
            <tr className="border-t border-line font-semibold"><td className="py-1">{t("รวมมิเตอร์ห้อง", "All room meters")}</td><td /><td className="text-right">{fmtMoney(o.sub_units)}</td><td /></tr>
          </tbody>
        </table>
        {!o.sub_complete && <p className="text-xs text-warn">{t("บางห้องยังไม่มีหน่วยเดือนนี้ (ยังไม่จด หรือเพิ่งบันทึกเลขตั้งต้น) ตัวเลขรวมจึงยังไม่ครบ", "Some rooms have no units this month (not read, or opening number only), so totals are incomplete")}</p>}
      </section>

      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("มิเตอร์หลัก (บิลการไฟฟ้า) เทียบมิเตอร์ห้อง", "Main meter (utility bill) vs room meters")}</h2>
        <dl className="grid grid-cols-2 gap-2">
          <div className="rounded-xl bg-soft p-3"><dt className="text-xs">{t("หน่วยตามบิลการไฟฟ้า", "Units on utility bill")}</dt><dd className="text-lg font-semibold">{n(o.main_units) === null ? "–" : fmtMoney(o.main_units!)}</dd></div>
          <div className="rounded-xl bg-soft p-3"><dt className="text-xs">{t("ยอดบิลการไฟฟ้า", "Utility bill amount")}</dt><dd className="text-lg font-semibold">{money(o.main_amount)}</dd></div>
          <div className="col-span-2 rounded-xl border border-line p-3"><dt className="text-xs">{t("ส่วนต่าง (ส่วนกลาง / สูญเสีย / ไม่ได้ติดมิเตอร์)", "Difference (common areas / loss / unmetered)")}</dt>
            <dd className="text-lg font-semibold">{n(o.unmetered_units) === null ? "–" : `${fmtMoney(o.unmetered_units!)} ${t("หน่วย", "units")}`} <span className="text-sm font-normal">{n(o.unmetered_cost) !== null && `· ${money(o.unmetered_cost)}`}</span></dd>
            <dd className="text-xs text-mute">{t("รอบบิลการไฟฟ้าอาจไม่ตรงกับวันที่ 24 ตัวเลขนี้จึงเป็นการเทียบโดยประมาณ", "The utility's billing period may not match the 24th, so this is an approximate comparison")}</dd></div>
        </dl>
      </section>

      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("รายได้ค่าไฟจากผู้เช่า เทียบต้นทุนจริง", "Tenant electricity income vs real cost")}</h2>
        <div className="flex justify-between"><span>{t("ค่าไฟในบิลผู้เช่า (ออกแล้ว)", "Electricity on tenant bills (issued)")}</span><b>{money(o.billed.issued)}</b></div>
        {Number(o.billed.draft) > 0 && <div className="flex justify-between text-mute"><span>{t("ในบิลร่าง (ยังไม่ออก)", "On draft bills (not issued)")}</span><span>{money(o.billed.draft)}</span></div>}
        <div className="flex justify-between"><span>{t("ต้นทุนค่าไฟห้องเช่ารายเดือน", "Cost of monthly rooms' electricity")}</span><span className="flex items-center gap-2">{money(o.groups.monthly?.cost)}{tag(src)}</span></div>
        <div className="flex justify-between border-t border-line pt-1 font-semibold"><span>{t("ส่วนต่างห้องเช่ารายเดือน", "Margin on monthly rooms")}</span><span>{money(o.monthly_margin)}</span></div>
        <div className="flex justify-between font-semibold"><span>{t("ค่าไฟจากผู้เช่า − บิลการไฟฟ้าทั้งอาคาร", "Tenant electricity − whole utility bill")}</span><span>{money(o.building_margin)}</span></div>
        <p className="text-xs text-mute">{t("บวก = เก็บได้มากกว่าต้นทุน · ลบ = อาคารรับภาระค่าไฟส่วนเกิน (Airbnb ห้องเก็บของ ส่วนกลาง)", "Positive = collected more than cost · negative = the building pays the rest (Airbnb, storage, common areas)")}</p>
      </section>

      {edit && (
        <form action={saveUtilityBillAction} className="card space-y-3 text-sm">
          <h2 className="font-semibold"><Icon name="bill" className="inline size-[1.1em] align-[-0.15em]" /> {live ? t("แก้บิลการไฟฟ้าเดือนนี้", "Replace this month's utility bill") : t("บันทึกบิลการไฟฟ้าเดือนนี้", "Record this month's utility bill")}</h2>
          <p className="text-xs text-mute">{t("ใช้คำนวณต้นทุนจริงเท่านั้น การจ่ายเงินค่าไฟให้บันทึกที่ การเงิน › ค่าใช้จ่าย ตามเดิม (ไม่นับซ้ำ)", "Used only to work out real cost. Record paying it in Money › Expenses as before (not counted twice).")}</p>
          <input type="hidden" name="month" value={month} />
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label" htmlFor="units">{t("หน่วยตามบิล", "Units on bill")}</label><input id="units" name="units" inputMode="decimal" className="field" defaultValue={live?.units ?? ""} /></div>
            <div><label className="label" htmlFor="amount">{t("ยอดเงินตามบิล (บาท)", "Amount (THB)")}</label><input id="amount" name="amount" inputMode="decimal" className="field" defaultValue={live?.amount ?? ""} required /></div>
            <div><label className="label" htmlFor="period_from">{t("รอบบิลตั้งแต่", "Period from")}</label><input id="period_from" name="period_from" type="date" className="field" defaultValue={live?.period_from ?? ""} /></div>
            <div><label className="label" htmlFor="period_to">{t("ถึง", "to")}</label><input id="period_to" name="period_to" type="date" className="field" defaultValue={live?.period_to ?? ""} /></div>
            <div><label className="label" htmlFor="main_reading">{t("เลขมิเตอร์หลัก (ถ้ามี)", "Main meter number (optional)")}</label><input id="main_reading" name="main_reading" inputMode="decimal" className="field" defaultValue={live?.main_reading ?? ""} /></div>
            <div><label className="label" htmlFor="note">{t("หมายเหตุ", "Note")}</label><input id="note" name="note" className="field" defaultValue={live?.note ?? ""} maxLength={300} /></div>
            {live && <div className="col-span-2"><label className="label" htmlFor="reason">{t("เหตุผลที่แก้ (บิลเดิมเก็บไว้ในประวัติ)", "Why replace (the old one is kept)")}</label><input id="reason" name="reason" className="field" required /></div>}
          </div>
          <button className="btn-primary w-full">{t("บันทึกบิลการไฟฟ้า", "Save utility bill")}</button>
        </form>
      )}
      {edit && live && (
        <form action={voidUtilityBillAction} className="flex gap-2 text-sm">
          <input type="hidden" name="month" value={month} /><input type="hidden" name="bill" value={live.id} />
          <input name="reason" className="field flex-1" placeholder={t("เหตุผลที่ยกเลิกบิลนี้", "Reason to void")} aria-label={t("เหตุผลที่ยกเลิกบิลนี้", "Reason to void")} required />
          <button className="btn">{t("ยกเลิก", "Void")}</button>
        </form>
      )}
      {(bills ?? []).some((b) => b.voided_at) && (
        <details className="card text-xs"><summary>{t("ประวัติบิลที่ถูกแทนที่/ยกเลิก", "Replaced / voided bills")}</summary>
          <ul className="mt-2 space-y-1">{(bills ?? []).filter((b) => b.voided_at).map((b) => <li key={b.id} className="line-through">{b.units ?? "–"} {t("หน่วย", "units")} · ฿{fmtMoney(b.amount)} <span className="no-underline"> · {b.void_reason}</span></li>)}</ul>
        </details>
      )}

      {can(prop, "settings") && (
        <form action={saveCostRateAction} className="card flex items-end gap-2 text-sm">
          <input type="hidden" name="month" value={month} />
          <div className="flex-1"><label className="label" htmlFor="electric_cost_rate">{t("อัตราต้นทุนประมาณการ (บาท/หน่วย) ใช้เมื่อยังไม่มีบิลการไฟฟ้า", "Estimate cost per unit (used when there is no utility bill)")}</label>
            <input id="electric_cost_rate" name="electric_cost_rate" inputMode="decimal" className="field" defaultValue={p?.electric_cost_rate ?? ""} /></div>
          <button className="btn">{t("บันทึก", "Save")}</button>
        </form>
      )}
      <Link href={`/report/daily-rooms`} className="block text-center text-sm text-sage">{t("ต้นทุนและกำไรห้องรายวัน / Airbnb ›", "Daily / Airbnb room cost and profit ›")}</Link>
      <Link href={`/monthly/meters/round?month=${month}`} className="block text-center text-sm text-sage"><Icon name="camera" className="inline size-[1.1em] align-[-0.15em]" /> {t("จดมิเตอร์ ›", "Meter round ›")}</Link>
    </div>
  );
}

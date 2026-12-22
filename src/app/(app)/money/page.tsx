import { Icon } from "@/components/Icon";
import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate, fmtMoney } from "@/lib/booking";
import { EXPENSE_CAT, label } from "@/lib/money";
import { voidExpenseAction } from "./actions";

type Report = {
  month: string;
  cash: { received: number; refunded: number; deposits_in?: number; deposits_out?: number; expenses: number; net: number };
  expenses_by_category: Record<string, number>;
  stays: {
    bookings: number; no_show: number; missing_price: number; room_nights: number; available_room_nights: number;
    occupancy_pct: number; gross: number; channel_fee: number; expected_net: number; by_channel: Record<string, number>;
  };
};

const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};

export default async function Money({ searchParams }: PageProps<"/money">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลการเงิน", "You don't have permission to see money")}</p>;
  const edit = can(prop, "finance_edit");
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : today.slice(0, 7);
  const m0 = `${month}-01`;
  const m1 = `${shiftMonth(month, 1)}-01`;
  const back = `/money?month=${month}`;

  const [{ data: rep, error }, { data: exps }, { data: open }] = await Promise.all([
    supabase.rpc("finance_month", { p_property: prop.property_id, p_month: m0 }),
    supabase.from("transactions").select("id,category,amount,occurred_on,note,purchase_id,voided_at,void_reason")
      .eq("property_id", prop.property_id).eq("type", "expense").gte("occurred_on", m0).lt("occurred_on", m1)
      .order("occurred_on", { ascending: false }),
    supabase.from("reservations").select("id,channel,check_in_date,status,gross_amount,expected_net,reservation_rooms(rooms(code))")
      .eq("property_id", prop.property_id).in("status", ["confirmed", "checked_in", "checked_out", "no_show"])
      .gte("check_in_date", addDays(today, -180)).order("check_in_date"),
  ]);
  if (error) return <p className="err">{error.message}</p>;
  const r = rep as Report;
  const ids = (open ?? []).map((b) => b.id);
  const { data: bal } = ids.length ? await supabase.from("reservation_balances").select("reservation_id,outstanding").in("reservation_id", ids) : { data: [] };
  const owed = new Map((bal ?? []).map((x) => [x.reservation_id as string, Number(x.outstanding)]));
  const due = (open ?? []).filter((b) => b.gross_amount !== null && (owed.get(b.id) ?? 0) > 0);
  const monthName = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m0}T00:00:00Z`));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("การเงิน", "Money")}</h1>
        <div className="flex gap-2">
          <Link href={`/doc/pnl?month=${month}`} className="btn" data-pnl-link><Icon name="printer" className="inline size-[1.1em] align-[-0.15em]" /> {t("ใบสรุป P&L", "P&L sheet")}</Link>
          {edit && <Link href="/money/expense" className="btn-primary">+ {t("ค่าใช้จ่าย", "Expense")}</Link>}
        </div>
      </div>
      <Notice sp={sp} lang={lang} />

      <nav className="flex items-center justify-between rounded-xl bg-soft p-1" aria-label={t("เลือกเดือน", "Choose month")}>
        <Link href={`/money?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{monthName}</span>
        <Link href={`/money?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link>
      </nav>

      <section className="card space-y-2">
        <h2 className="font-semibold">{t("เงินเข้า–ออกจริงในเดือนนี้", "Cash in and out this month")}</h2>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <Tile k={t("รับเงิน (ค่าเช่า/บิล/การจอง)", "Received (rent, bills, bookings)")} v={r.cash.received} />
          <Tile k={t("คืนเงิน", "Refunded")} v={r.cash.refunded} neg />
          <Tile k={t("รับเงินประกัน", "Deposits received")} v={Number(r.cash.deposits_in ?? 0)} />
          <Tile k={t("คืนเงินประกัน", "Deposits returned")} v={Number(r.cash.deposits_out ?? 0)} neg />
          <Tile k={t("ค่าใช้จ่าย", "Expenses")} v={r.cash.expenses} neg />
          <Tile k={t("เงินสดสุทธิ", "Net cash")} v={r.cash.net} strong />
        </dl>
        <Link href="/report/range" className="block text-right text-sm text-sage">{t("รายงานตามช่วงวันที่ ›", "Report by date range ›")}</Link>
        <p className="text-xs text-mute">{t("นับตามวันที่เงินเข้าหรือจ่ายจริง รายการที่ยกเลิกไม่นับรวม เงินประกันแยกไว้ ไม่นับเป็นรายรับ แต่นับในเงินสดสุทธิ เพราะเป็นเงินที่เข้า–ออกจริง การหักบิลจากเงินประกันไม่นับซ้ำ", "Counted by the date money actually moved. Voided entries are left out. Deposits are shown apart and are not income, but they are in net cash because the money really moved. A bill paid from the deposit is not counted again.")}</p>
      </section>

      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("การเข้าพักในเดือนนี้", "Stays this month")}</h2>
        <dl className="divide-y divide-line">
          <Row k={t("จำนวนการจอง", "Bookings")} v={`${r.stays.bookings}${Object.keys(r.stays.by_channel).length ? ` (${Object.entries(r.stays.by_channel).map(([c, n]) => `${c === "airbnb" ? "Airbnb" : c === "direct" ? t("จองตรง", "Direct") : t("อื่น ๆ", "Other")} ${n}`).join(", ")})` : ""}`} />
          <Row k={t("ห้อง-คืนที่ขายได้", "Room-nights sold")} v={`${r.stays.room_nights} / ${r.stays.available_room_nights} (${r.stays.occupancy_pct}%)`} />
          <Row k={t("ยอดที่แขกจ่าย", "Guest price")} v={`฿${fmtMoney(r.stays.gross)}`} />
          <Row k={t("ค่าธรรมเนียม Airbnb", "Airbnb fees")} v={`−฿${fmtMoney(r.stays.channel_fee)}`} />
          <Row k={t("รายได้ที่ควรได้รับ", "Expected income")} v={<b>฿{fmtMoney(r.stays.expected_net)}</b>} />
          {r.stays.no_show > 0 && <Row k="No-show" v={r.stays.no_show} />}
        </dl>
        {r.stays.missing_price > 0 && <p className="rounded-xl bg-warn-bg p-2 text-warn">⚠ {t(`มี ${r.stays.missing_price} การจองที่ยังไม่มีราคา ตัวเลขรายได้จึงยังไม่ครบ`, `${r.stays.missing_price} booking(s) have no price yet, so income is incomplete`)}</p>}
        <p className="text-xs text-mute">{t("การจองที่คาบเกี่ยวสิ้นเดือนจะแบ่งรายได้ตามจำนวนคืนในแต่ละเดือน", "A stay across month end is split by the nights in each month.")}</p>
      </section>

      {due.length > 0 && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">{t("ยอดค้างรับ", "Still to collect")} ({due.length})</h2>
          <ul className="divide-y divide-line">
            {due.map((b) => (
              <li key={b.id}>
                <Link href={`/bookings/${b.id}#pay`} className="flex justify-between gap-2 py-2">
                  <span>{t("ห้อง", "Room")} {(b.reservation_rooms as unknown as { rooms: { code: string } | null }[]).map((x) => x.rooms?.code).join(", ")} · {fmtDate(b.check_in_date, lang)} · {b.channel === "airbnb" ? "Airbnb" : t("จองตรง", "Direct")}</span>
                  <b className="text-warn">฿{fmtMoney(owed.get(b.id))}</b>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("ค่าใช้จ่ายเดือนนี้", "Expenses this month")}</h2>
        {Object.keys(r.expenses_by_category).length > 0 && (
          <ul className="grid grid-cols-2 gap-x-3">
            {Object.entries(r.expenses_by_category).map(([c, v]) => <li key={c} className="flex justify-between"><span className="text-mute">{label(EXPENSE_CAT, c, lang)}</span><span>฿{fmtMoney(v)}</span></li>)}
          </ul>
        )}
        {(exps ?? []).length === 0 ? <p className="text-mute">{t("ยังไม่มีค่าใช้จ่ายในเดือนนี้", "No expenses this month")}</p> : (
          <ul className="divide-y divide-line">
            {(exps ?? []).map((e) => (
              <li key={e.id} className={`py-2 ${e.voided_at ? "opacity-60" : ""}`}>
                <div className="flex justify-between gap-2">
                  <span className={e.voided_at ? "line-through" : ""}>{label(EXPENSE_CAT, e.category, lang)}{e.note ? ` · ${e.note}` : ""}</span>
                  <span>฿{fmtMoney(e.amount)}</span>
                </div>
                <div className="text-xs text-mute">{fmtDate(e.occurred_on, lang, { dateStyle: "medium" })}{e.purchase_id ? t(" · จากการรับของเข้าสต๊อก", " · from a stock purchase") : ""}</div>
                {e.voided_at && <div className="text-xs text-bad">{t("ยกเลิกแล้ว", "Voided")}: {e.void_reason}</div>}
                {edit && !e.voided_at && !e.purchase_id && (
                  <details>
                    <summary className="cursor-pointer text-xs text-bad">{t("ยกเลิกรายการนี้", "Void")}</summary>
                    <form action={voidExpenseAction} className="mt-1 flex gap-2">
                      <input type="hidden" name="back" value={back} /><input type="hidden" name="txn" value={e.id} />
                      <input name="reason" className="field min-h-9" placeholder={t("เหตุผล", "Reason")} aria-label={t("เหตุผลยกเลิกค่าใช้จ่าย", "Expense void reason")} required />
                      <button className="btn min-h-9 shrink-0 text-bad">{t("ยกเลิก", "Void")}</button>
                    </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {prop.role === "owner" && <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("ดาวน์โหลดเป็นไฟล์ (เปิดใน Excel ได้)", "Download (opens in Excel)")}</h2>
        <div className="grid grid-cols-3 gap-2">
          <a className="btn" href={`/money/export?month=${month}&kind=payments`} download>{t("รับ–คืนเงิน", "Payments")}</a>
          <a className="btn" href={`/money/export?month=${month}&kind=expenses`} download>{t("ค่าใช้จ่าย", "Expenses")}</a>
          <a className="btn" href={`/money/export?month=${month}&kind=bookings`} download>{t("การจอง", "Bookings")}</a>
        </div>
        <p className="text-xs text-mute">{t("ไฟล์ CSV ไม่มีชื่อแขกหรือข้อมูลส่วนตัว เพื่อความปลอดภัยตาม PDPA", "CSV files contain no guest names or personal data (PDPA).")}</p>
      </section>}
    </div>
  );
}

function Tile({ k, v, neg, strong }: { k: string; v: number; neg?: boolean; strong?: boolean }) {
  return (
    <div className={`rounded-xl p-3 ${strong ? (v < 0 ? "bg-bad-bg text-bad" : "bg-sage2") : "bg-soft"}`}>
      <dt className="text-xs">{k}</dt>
      <dd className="text-lg font-semibold">{neg && v > 0 ? "−" : ""}฿{fmtMoney(strong ? v : Math.abs(v))}</dd>
    </div>
  );
}
function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-3 py-1.5"><dt className="text-mute">{k}</dt><dd className="text-right">{v}</dd></div>;
}

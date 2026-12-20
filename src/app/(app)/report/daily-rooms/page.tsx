import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getPropertyImages } from "@/lib/images";
import { Icon } from "@/components/Icon";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtMoney } from "@/lib/booking";
import { errorText } from "@/lib/errors";
import { EXPENSE_CAT } from "@/lib/money";
import { monthName, shiftMonth } from "@/lib/rent";

type Row = {
  room_id: string; code: string; month: string; days: number; nights: number; occupancy: number;
  income: number; income_airbnb: number; missing_price: number; units: number | null; rate: number | null;
  rate_source: "actual" | "estimate" | "none"; electric: number | null; electric_per_night: number | null;
  welcome: number; expenses: Record<string, number>; expenses_total: number; profit: number; profit_complete: boolean;
};
type Report = { from: string; to: string; rows: Row[]; unassigned_expenses: Record<string, number> };

/** Daily (Airbnb / direct) rooms side by side: nights, occupancy, income, electricity, welcome set, room expenses, profit. */
export default async function DailyRooms({ searchParams }: PageProps<"/report/daily-rooms">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลการเงิน", "You don't have permission to see money")}</p>;
  const today = todayInBangkok().slice(0, 7);
  const ok = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}$/.test(v) && v <= today;
  const to = ok(sp.to) ? sp.to : today;
  const from = ok(sp.from) && sp.from <= to ? sp.from : shiftMonth(to, -5);
  const [{ data, error }, imgs] = await Promise.all([
    supabase.rpc("daily_room_report", { p_property: prop.property_id, p_from: `${from}-01`, p_to: `${to}-01` }),
    getPropertyImages(supabase, prop.property_id),
  ]);
  const r = data as Report | null;
  const rows = r?.rows ?? [];
  const rooms = [...new Map(rows.map((x) => [x.room_id, x.code])).entries()];
  const N = (v: unknown) => Number(v ?? 0);
  const sum = (id: string, k: keyof Row) => rows.filter((x) => x.room_id === id).reduce((s, x) => s + N(x[k]), 0);
  const money = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `฿${fmtMoney(v)}`);
  const srcTag = (s: Row["rate_source"]) => s === "actual" ? "" : s === "estimate" ? t(" (ประมาณการ)", " (est.)") : t(" (ไม่มีอัตรา)", " (no rate)");
  const totals = rooms.map(([id, code]) => {
    const list = rows.filter((x) => x.room_id === id);
    const nights = sum(id, "nights"), days = sum(id, "days"), elec = sum(id, "electric");
    return { id, code, nights, days, income: sum(id, "income"), elec, units: sum(id, "units"), welcome: sum(id, "welcome"),
      exp: sum(id, "expenses_total"), profit: sum(id, "profit"), perNight: nights > 0 ? elec / nights : null,
      complete: list.every((x) => x.profit_complete), estimate: list.some((x) => x.rate_source !== "actual") };
  });
  const unassigned = Object.entries(r?.unassigned_expenses ?? {});

  return (
    <div className="space-y-4">
      <Link href="/report/electric" className="text-sm text-sage">← {t("ภาพรวมค่าไฟ", "Electricity overview")}</Link>
      <h1 className="text-2xl font-semibold">{t("ต้นทุนและกำไรห้องรายวัน / Airbnb", "Daily / Airbnb rooms: cost and profit")}</h1>
      <form className="card grid grid-cols-2 gap-2 text-sm">
        <div><label className="label" htmlFor="from">{t("ตั้งแต่เดือน", "From")}</label><input id="from" name="from" type="month" className="field" defaultValue={from} max={today} /></div>
        <div><label className="label" htmlFor="to">{t("ถึงเดือน", "To")}</label><input id="to" name="to" type="month" className="field" defaultValue={to} max={today} /></div>
        <button className="btn col-span-2">{t("ดูรายงาน", "Show")}</button>
      </form>
      {error && <p className="err">{errorText(error.message, lang)}</p>}
      {!rooms.length && !error && <p className="card text-sm text-mute">{t("ยังไม่มีห้องประเภทรายวัน", "No daily rooms yet")}</p>}

      {totals.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          {totals.map((x) => {
            const img = imgs.rooms.get(x.id);
            return (
              <div key={x.id} className="card overflow-hidden p-0">
                {img
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={img} alt={t(`ห้อง ${x.code}`, `Room ${x.code}`)} className="aspect-video w-full object-cover" />
                  : <div className="grid aspect-video place-items-center bg-sage2 text-sage"><Icon name="bed" className="size-8" /></div>}
                <div className="p-3">
                  <div className="font-semibold">{t("ห้อง", "Room")} {x.code}</div>
                  <div className="text-xs text-mute">{x.days ? Math.round((x.nights / x.days) * 100) : 0}% {t("มีแขก", "occupied")} · {x.nights} {t("คืน", "nights")}</div>
                  <div className={`mt-1 text-lg font-semibold ${x.profit < 0 ? "text-bad" : ""}`}>{money(x.profit)}{!x.complete && " ⚠"}</div>
                  <div className="text-xs text-mute">{t("กำไร", "profit")}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {totals.length > 0 && !imgs.rooms.size && (
        <Link href="/settings/images" className="block text-sm text-sage">{t("ใส่รูปห้องได้ที่ ตั้งค่า › รูปและโลโก้ ›", "Add room photos in Settings › Pictures and logo ›")}</Link>
      )}

      {totals.length > 0 && (
        <section className="card overflow-x-auto text-sm" aria-label={t("เปรียบเทียบห้อง", "Rooms compared")}>
          <h2 className="mb-2 font-semibold">{t(`เปรียบเทียบ ${monthName(from, lang)} – ${monthName(to, lang)}`, `Compared, ${monthName(from, lang)} – ${monthName(to, lang)}`)}</h2>
          <table className="w-full">
            <thead className="text-left text-xs text-mute"><tr><th className="py-1" />{totals.map((x) => <th key={x.id} className="text-right">{t("ห้อง", "Room")} {x.code}</th>)}</tr></thead>
            <tbody>
              {([
                [t("คืนที่มีผู้เข้าพัก", "Occupied nights"), (x: typeof totals[number]) => `${x.nights}`],
                [t("อัตราการเข้าพัก", "Occupancy"), (x: typeof totals[number]) => `${x.days ? Math.round((x.nights / x.days) * 1000) / 10 : 0}%`],
                [t("รายได้ (สุทธิหลังค่าธรรมเนียม)", "Income (net of fees)"), (x: typeof totals[number]) => money(x.income)],
                [t("หน่วยไฟ", "Units"), (x: typeof totals[number]) => fmtMoney(x.units)],
                [t("ต้นทุนค่าไฟ", "Electricity cost"), (x: typeof totals[number]) => money(x.elec) + (x.estimate ? t(" *", " *") : "")],
                [t("ค่าไฟเฉลี่ยต่อคืน", "Electricity per night"), (x: typeof totals[number]) => money(x.perNight === null ? null : Math.round(x.perNight * 100) / 100)],
                [t("ของต้อนรับ (Welcome Set)", "Welcome set"), (x: typeof totals[number]) => money(x.welcome)],
                [t("ค่าใช้จ่ายที่ระบุห้อง", "Room expenses"), (x: typeof totals[number]) => money(x.exp)],
              ] as const).map(([label, f]) => (
                <tr key={label} className="border-t border-line"><td className="py-1">{label}</td>{totals.map((x) => <td key={x.id} className="text-right">{f(x)}</td>)}</tr>
              ))}
              <tr className="border-t border-line font-semibold"><td className="py-1">{t("กำไร", "Profit")}</td>
                {totals.map((x) => <td key={x.id} className="text-right">{money(x.profit)}{!x.complete && " ⚠"}</td>)}</tr>
            </tbody>
          </table>
          <p className="mt-2 text-xs text-mute">{t("* มีบางเดือนใช้อัตราค่าไฟประมาณการ (ยังไม่มีบิลการไฟฟ้า) · ⚠ ข้อมูลยังไม่ครบ (บางเดือนยังไม่มีหน่วยไฟ หรือมีการจองที่ยังไม่มีราคา) · ของต้อนรับคิดจากต้นทุนเฉลี่ยปัจจุบันของสต๊อก",
            "* some months use the estimate rate (no utility bill yet) · ⚠ incomplete (no units for some months, or bookings without a price) · welcome set uses current average stock cost")}</p>
        </section>
      )}

      {rooms.map(([id, code]) => (
        <section key={id} className="card overflow-x-auto text-sm">
          <h2 className="mb-2 font-semibold">{t("ห้อง", "Room")} {code} · {t("รายเดือน", "by month")}</h2>
          <table className="w-full text-xs">
            <thead className="text-left text-mute"><tr><th className="py-1">{t("เดือน", "Month")}</th><th className="text-right">{t("คืน", "Nights")}</th><th className="text-right">%</th>
              <th className="text-right">{t("รายได้", "Income")}</th><th className="text-right">{t("หน่วย", "Units")}</th><th className="text-right">{t("ค่าไฟ", "Elec.")}</th>
              <th className="text-right">{t("/คืน", "/night")}</th><th className="text-right">{t("อื่น ๆ", "Other")}</th><th className="text-right">{t("กำไร", "Profit")}</th></tr></thead>
            <tbody>
              {rows.filter((x) => x.room_id === id).map((x) => (
                <tr key={x.month} className="border-t border-line">
                  <td className="py-1">{monthName(x.month, lang)}</td><td className="text-right">{x.nights}</td><td className="text-right">{Math.round(N(x.occupancy) * 1000) / 10}</td>
                  <td className="text-right">{fmtMoney(x.income)}{x.missing_price > 0 && " ⚠"}</td>
                  <td className="text-right">{x.units ?? "–"}</td><td className="text-right">{x.electric === null ? "–" : fmtMoney(x.electric)}{srcTag(x.rate_source) && x.electric !== null ? "*" : ""}</td>
                  <td className="text-right">{x.electric_per_night === null ? "–" : fmtMoney(x.electric_per_night)}</td>
                  <td className="text-right">{fmtMoney(N(x.welcome) + N(x.expenses_total))}</td>
                  <td className="text-right font-semibold">{fmtMoney(x.profit)}{!x.profit_complete && " ⚠"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}

      {unassigned.length > 0 && (
        <section className="card text-sm">
          <h2 className="font-semibold">{t("ค่าใช้จ่ายที่ไม่ได้ระบุห้อง (ไม่ได้นำมาหักในตารางด้านบน)", "Expenses with no room (not taken off above)")}</h2>
          <ul className="mt-1">{unassigned.map(([k, v]) => <li key={k} className="flex justify-between"><span>{lang === "en" ? EXPENSE_CAT[k as keyof typeof EXPENSE_CAT]?.[1] ?? k : EXPENSE_CAT[k as keyof typeof EXPENSE_CAT]?.[0] ?? k}</span><span>฿{fmtMoney(v)}</span></li>)}</ul>
          <p className="mt-1 text-xs text-mute">{t("ระบุห้องได้ตอนบันทึกค่าใช้จ่าย เพื่อให้กำไรรายห้องแม่นขึ้น", "Pick a room when recording an expense to make per-room profit more exact")}</p>
        </section>
      )}
    </div>
  );
}

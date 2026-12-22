import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { fmtMoney } from "@/lib/booking";
import { monthName, pick } from "@/lib/rent";
import { legacyStatusAction } from "../actions2b";

const ST: Record<string, [string, string, string]> = {
  unverified: ["ยังไม่ยืนยัน", "Unverified", "bg-soft text-mute"],
  confirmed_paid: ["ยืนยันว่าชำระแล้ว", "Confirmed paid", "bg-sage2 text-ink"],
  confirmed_unpaid: ["ยืนยันว่ายังค้าง", "Confirmed unpaid", "bg-warn-bg text-warn"],
  ignored: ["ไม่ใช้", "Ignored", "bg-soft text-mute"],
};

/** Old bills from Excel. History only: never income, never receivables. */
export default async function History({ searchParams }: PageProps<"/monthly/history">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card">{t("เฉพาะเจ้าของเท่านั้น", "Owner only")}</p>;
  const { data: all } = await supabase.from("legacy_bills").select("id,room_code,period_month,rent,water,electric_prev,electric_curr,electric_amount,common_fee,total,occupied,legacy_note,status,status_note,file_name")
    .eq("property_id", prop.property_id).order("period_month", { ascending: false }).order("room_code").limit(1000);
  const rows = all ?? [];
  const { data: rm } = await supabase.from("rooms").select("code,rental_mode").eq("property_id", prop.property_id);
  const daily = new Set((rm ?? []).filter((r) => r.rental_mode === "daily").map((r) => r.code));
  const years = [...new Set(rows.map((r) => r.period_month.slice(0, 4)))];
  const be = (y: string) => (lang === "en" ? y : String(Number(y) + 543));
  const months = [...new Set(rows.map((r) => r.period_month.slice(0, 7)))];
  const rooms = [...new Set(rows.map((r) => r.room_code))].sort();
  const room = typeof sp.room === "string" && rooms.includes(sp.room) ? sp.room : null;
  const month = room ? null : typeof sp.month === "string" && months.includes(sp.month) ? sp.month : months[0];
  const list = room ? rows.filter((r) => r.room_code === room) : rows.filter((r) => r.period_month.startsWith(month ?? "-"));
  const sum = (k: "total" | "rent") => list.reduce((a, r) => a + Number(r[k] ?? 0), 0);
  const back = room ? `/monthly/history?room=${encodeURIComponent(room)}` : `/monthly/history${month ? `?month=${month}` : ""}`;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("ประวัติย้อนหลัง", "History")}</h1>
        {month && <Link href={`/doc/legacy?month=${month}`} className="btn min-h-10" data-legacy-print>{t("พิมพ์ใบแจ้งย้อนหลังเดือนนี้", "Print this month's old invoices")}</Link>}
      </div>
      <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">{t("ข้อมูลอ้างอิงเท่านั้น ไม่นับเป็นรายรับหรือลูกหนี้ ถ้ามีหลักฐานการชำระ (เช่น รายการเดินบัญชี) ยืนยันทีละรายการได้",
        "Reference only: never counted as income or money owed. Confirm a row only when you have evidence (e.g. a bank statement).")}</p>
      <Notice sp={sp} lang={lang} />
      {!months.length ? <p className="card text-sm text-mute">{t("ยังไม่มีประวัติ นำเข้าได้ที่ เมนู → นำเข้าข้อมูล → Excel รายเดือน", "No history yet. Import it in Menu → Import → Monthly Excel.")}</p> : (
        <>
          {years.map((y) => (
            <nav key={y} className="space-y-1" aria-label={t(`เลือกเดือน ปี ${be(y)}`, `Choose a month of ${y}`)} data-year={y}>
              <p className="text-xs font-semibold text-mute">{t("ปี", "Year")} {be(y)}</p>
              <div className="flex flex-wrap gap-1.5 text-xs">
                {months.filter((m) => m.startsWith(y)).map((m) => <Link key={m} href={`/monthly/history?month=${m}`} className={`rounded-full px-3 py-2 ${m === month ? "bg-sage text-sage-ink" : "bg-soft"}`}>{monthName(m, lang)}</Link>)}
              </div>
            </nav>
          ))}
          <form method="get" className="flex items-center gap-2 text-sm">
            <label htmlFor="room" className="shrink-0 text-mute">{t("ดูทั้งปีของห้อง", "Whole year for room")}</label>
            <select id="room" name="room" className="field min-h-9" defaultValue={room ?? ""}>
              <option value="">-</option>
              {rooms.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <button className="btn min-h-9">{t("ดู", "Show")}</button>
          </form>
          {room && <h2 className="font-semibold">{t("ห้อง", "Room")} {room} · {t("ทุกเดือน", "all months")}</h2>}
          <div className="card flex justify-between text-sm"><span>{list.length} {room ? t("เดือน", "months") : t("ห้อง", "rooms")} · {t("ค่าห้องรวม", "rent")} ฿{fmtMoney(sum("rent"))}</span><b>{t("ยอดรวมในไฟล์", "File total")} ฿{fmtMoney(sum("total"))}</b></div>
          <ul className="space-y-2">
            {list.map((r) => (
              <li key={r.id} className="card space-y-1 p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  {room ? <b>{monthName(r.period_month.slice(0, 7), lang)}</b>
                    : <Link href={`/monthly/history?room=${encodeURIComponent(r.room_code)}`} className="font-semibold text-sage underline">{t("ห้อง", "Room")} {r.room_code} ›</Link>}
                  <span className={`rounded-full px-2 py-0.5 text-xs ${ST[r.status][2]}`}>{pick(ST, r.status, lang)}</span>
                </div>
                <div className="text-xs text-mute">
                  {t("ค่าห้อง", "Rent")} {r.rent ?? "-"} · {t("น้ำ", "Water")} {r.water ?? "-"} · {t("ไฟ", "Elec.")} {r.electric_prev ?? "-"}→{r.electric_curr ?? "-"} = {r.electric_amount ?? "-"} · {t("ส่วนกลาง", "Common")} {r.common_fee ?? "-"}
                  {" · "}<b className="text-ink">{t("รวม", "Total")} {r.total !== null ? `฿${fmtMoney(r.total)}` : "-"}</b>{!r.occupied ? ` · ${t("ไม่มีผู้เช่า", "no tenant")}` : ""}
                  {r.legacy_note ? ` · ${r.legacy_note}` : ""}{r.status_note ? ` · ${r.status_note}` : ""}
                </div>
                {r.electric_prev !== null && r.electric_curr !== null && (
                  <div className="text-xs">{t("ใช้ไฟ", "Used")} <b>{Number(r.electric_curr) - Number(r.electric_prev)}</b> {t("หน่วย", "units")}
                    {daily.has(r.room_code) ? <span className="text-mute"> · {t("ห้องรายวัน เก็บไว้เป็นต้นทุนค่าไฟ ไม่ใช่บิลผู้เช่า", "daily room: kept as electricity cost, not a tenant bill")}</span> : null}</div>
                )}
                {r.file_name && <div className="text-[11px] text-mute" data-source>{t("ที่มา", "Source")}: {r.file_name}</div>}
                {r.total !== null && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-sage">{t("ยืนยันสถานะ", "Set status")}</summary>
                    <form action={legacyStatusAction} className="mt-1 grid grid-cols-2 gap-2">
                      <input type="hidden" name="back" value={back} /><input type="hidden" name="bill" value={r.id} />
                      <select name="status" className="field min-h-9" defaultValue={r.status} aria-label={t("สถานะ", "Status")}>{Object.keys(ST).map((k) => <option key={k} value={k}>{pick(ST, k, lang)}</option>)}</select>
                      <input name="note" className="field min-h-9" placeholder={t("หลักฐาน", "Evidence")} aria-label={t("หลักฐาน", "Evidence")} />
                      <button className="btn col-span-2 min-h-9">{t("บันทึก", "Save")}</button>
                    </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

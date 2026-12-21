import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { monthName, shiftMonth } from "@/lib/rent";
import { saveReadingsAction } from "../actions";

type Reading = { meter_id: string; period_month: string; read_type: string; reading: number };

/** Walk-round screen: one row per room, type the meter numbers, save once. Housekeeping can use it too. */
export default async function Meters({ searchParams }: PageProps<"/monthly/meters">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) && sp.month <= today.slice(0, 7) ? sp.month : today.slice(0, 7);
  const m0 = `${month}-01`;
  const [{ data: rooms }, { data: meters }, { data: readings }] = await Promise.all([
    supabase.from("rooms").select("id,code").eq("property_id", prop.property_id).in("rental_mode", ["monthly", "flex"]).eq("status", "active").order("code"),
    supabase.from("meters").select("id,room_id,kind").eq("property_id", prop.property_id).eq("active", true),
    supabase.from("meter_readings_current").select("meter_id,period_month,read_type,reading").eq("property_id", prop.property_id)
      .gte("period_month", `${shiftMonth(month, -3)}-01`).lte("period_month", m0),
  ]);
  const meterOf = new Map((meters ?? []).map((m) => [`${m.room_id}:${m.kind}`, m.id]));
  const rs = (readings ?? []) as Reading[];
  const cur = (mid?: string) => rs.find((r) => r.meter_id === mid && r.period_month === m0 && r.read_type === "regular")?.reading;
  const prev = (mid?: string) => rs.filter((r) => r.meter_id === mid && (r.period_month < m0 || (r.period_month === m0 && r.read_type === "move_in")))
    .sort((a, b) => (a.period_month + a.read_type < b.period_month + b.read_type ? 1 : -1))[0]?.reading;

  return (
    <form action={saveReadingsAction} className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ห้องรายเดือน", "Monthly rooms")}</Link>
      <h1 className="text-2xl font-semibold">{t("จดมิเตอร์", "Meter readings")}</h1>
      <Link href={`/monthly/meters/round?month=${month}`} className="block rounded-xl bg-sage2 p-3 text-sm"><Icon name="camera" className="inline size-[1.1em] align-[-0.15em]" /> {t("จดทีละห้องบนมือถือ (ถ่ายรูป เตือนค่าผิดปกติ เปลี่ยนมิเตอร์) ›", "Room-by-room on the phone (photo, warnings, meter replacement) ›")}</Link>
      <Notice sp={sp} lang={lang} />
      <nav className="flex items-center justify-between rounded-xl bg-soft p-1">
        <Link href={`/monthly/meters?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{monthName(month, lang)}</span>
        {month < today.slice(0, 7) ? <Link href={`/monthly/meters?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link> : <span className="size-11" />}
      </nav>
      <input type="hidden" name="month" value={month} />
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-mute">
            <tr><th className="p-2">{t("ห้อง", "Room")}</th><th className="p-2"><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("ไฟ (ก่อน → ตอนนี้)", "Electric (prev → now)")}</th><th className="p-2">{t("น้ำ", "Water")}</th></tr>
          </thead>
          <tbody>
            {(rooms ?? []).map((r) => (
              <tr key={r.id} className="border-t border-line align-top">
                <th className="p-2 text-left">{r.code}</th>
                {(["electric", "water"] as const).map((k) => {
                  const mid = meterOf.get(`${r.id}:${k}`);
                  const c = cur(mid), p = prev(mid);
                  return (
                    <td key={k} className="p-2">
                      <div className="flex items-center gap-1">
                        <span className="w-12 text-right text-xs text-mute">{p ?? "–"}</span>
                        <input name={`r_${k}_${r.id}`} inputMode="decimal" defaultValue={c ?? ""} className="field min-h-10 w-24" aria-label={`${r.code} ${k}`} />
                      </div>
                      {c !== undefined && <input name={`why_${k}_${r.id}`} className="field mt-1 min-h-8 text-xs" placeholder={t("เหตุผลถ้าแก้เลข", "Reason if changed")} aria-label={t("เหตุผลถ้าแก้เลข", "Reason if changed")} />}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-mute">{t("เลขเดิมจะไม่ถูกลบ การแก้ไขจะเก็บประวัติพร้อมเหตุผล ถ้าเลขน้อยกว่าเดือนก่อน (เปลี่ยนมิเตอร์) ให้ใส่เหตุผล", "Old numbers are never deleted. Changes keep history with a reason. If lower than last month (new meter), give a reason.")}</p>
      <button className="btn-primary w-full">{t("บันทึกเลขมิเตอร์", "Save readings")}</button>
    </form>
  );
}

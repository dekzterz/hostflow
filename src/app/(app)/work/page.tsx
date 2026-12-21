import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate } from "@/lib/booking";
import { itemName, unitName, fmtQty } from "@/lib/stock";
import { workBoard, equipment } from "@/lib/work";
import { cleanedAction, lockerResetAction, prepareAction, returnBikeAction } from "./actions";

export default async function Work({ searchParams }: PageProps<"/work">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const [rows, equip] = await Promise.all([workBoard(supabase, prop.property_id, addDays(today, -3), addDays(today, 3)), equipment(supabase, prop.property_id)]);
  const toPrepare = rows.filter((r) => r.status !== "checked_out" && r.check_in_date >= today && r.check_in_date <= addDays(today, 3));
  const toClean = rows.filter((r) => (r.check_out_date <= today || r.status === "checked_out") && !r.cleaned_at);
  const resets = equip.filter((e) => e.kind === "locker" && e.reset_pending);
  const bikesOut = equip.filter((e) => e.kind === "bicycle" && e.in_use);
  const hm = (v: string | null) => (v ? v.slice(0, 5) : null);
  const day = (d: string) => (d === today ? t("วันนี้", "Today") : d === addDays(today, 1) ? t("พรุ่งนี้", "Tomorrow") : fmtDate(d, lang, { weekday: "short", day: "numeric", month: "short" }));

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("งานวันนี้", "Today's work")}</h1>
      <Notice sp={sp} lang={lang} />

      <section className="space-y-2">
        <h2 className="font-semibold">{t("เตรียมห้องและ Welcome Set (3 วันข้างหน้า)", "Prepare rooms and Welcome Sets (next 3 days)")}</h2>
        {toPrepare.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีแขกเข้าใน 3 วันนี้", "No arrivals in the next 3 days")}</p>}
        {toPrepare.map((r) => (
          <div key={r.reservation_room_id} className="card space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold">{t("ห้อง", "Room")} {r.room_code} · {day(r.check_in_date)}</span>
              <span className="text-sm text-mute">{r.guests_count} {t("คน", "guests")} · {Math.round((Date.parse(r.check_out_date) - Date.parse(r.check_in_date)) / 86400000)} {t("คืน", "nights")}</span>
            </div>
            <div className="flex flex-wrap gap-2 text-xs">
              {hm(r.early_check_in_time) && <span className="rounded-full bg-warn-bg px-2 py-0.5 text-warn">Early check-in {hm(r.early_check_in_time)}</span>}
              {hm(r.expected_arrival_time) && <span className="rounded-full bg-soft px-2 py-0.5">{t("มาถึงประมาณ", "Arrives ~")} {hm(r.expected_arrival_time)}</span>}
              {r.luggage_storage && <span className="rounded-full bg-soft px-2 py-0.5">{t("ฝากกระเป๋า", "Luggage")}</span>}
              {r.bikes_requested > 0 && <span className="rounded-full bg-soft px-2 py-0.5">{t("จักรยาน", "Bikes")} {r.bikes_requested}</span>}
              {r.locker_code && <span className="rounded-full bg-soft px-2 py-0.5">Locker {r.locker_code}</span>}
            </div>
            <ul className="grid grid-cols-2 gap-x-3 text-sm">
              {r.needs.map((n) => <li key={n.item_id} className="flex justify-between"><span>{itemName(n, lang)}</span><b>{fmtQty(Number(n.qty))} {unitName(n, lang)}</b></li>)}
            </ul>
            {r.preparation_id ? (
              <p className="text-sm text-sage">✓ {t("จัด Welcome Set แล้ว", "Welcome Set prepared")} {new Date(r.prepared_at!).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" })}</p>
            ) : (
              <form action={prepareAction}>
                <input type="hidden" name="rr" value={r.reservation_room_id} />
                <button className="btn-primary w-full">{t("✓ จัดของครบแล้ว (ตัดสต๊อก)", "✓ All set out (deduct stock)")}</button>
              </form>
            )}
          </div>
        ))}
      </section>

      <section className="space-y-2">
        <h2 className="font-semibold">{t("ทำความสะอาดหลังเช็กเอาต์", "Clean after check-out")}</h2>
        {toClean.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีห้องรอทำความสะอาด", "No rooms waiting")}</p>}
        {toClean.map((r) => (
          <div key={r.reservation_room_id} className="card flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold">{t("ห้อง", "Room")} {r.room_code}</div>
              <div className="text-xs text-mute">
                {t("เช็กเอาต์", "Check-out")} {day(r.check_out_date)} {hm(r.late_check_out_time) ? `· Late ${hm(r.late_check_out_time)}` : "· 12:00"}
                {r.status !== "checked_out" && <span className="text-warn"> · {t("ยังไม่กดเช็กเอาต์", "not checked out yet")}</span>}
              </div>
            </div>
            <form action={cleanedAction}>
              <input type="hidden" name="rr" value={r.reservation_room_id} />
              <button className="btn">{t("ทำความสะอาดแล้ว", "Cleaned")}</button>
            </form>
          </div>
        ))}
      </section>

      {(resets.length > 0 || bikesOut.length > 0) && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("Locker และจักรยาน", "Lockers and bicycles")}</h2>
          {resets.map((e) => (
            <div key={e.id} className="card flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold">Locker {e.label}</div>
                <div className="text-xs text-warn">{t(`แขกห้อง ${e.room_code ?? "-"} เช็กเอาต์แล้ว ให้หมุนเปลี่ยนรหัสหน้าตู้`, `Room ${e.room_code ?? "-"} has left: turn the dial to a new code`)}</div>
              </div>
              <form action={lockerResetAction}>
                <input type="hidden" name="assignment" value={e.assignment_id!} />
                <button className="btn">{t("เปลี่ยนรหัสแล้ว", "Code changed")}</button>
              </form>
            </div>
          ))}
          {bikesOut.map((e) => (
            <div key={e.id} className="card flex items-center justify-between gap-3">
              <div>
                <div className="font-semibold">{e.label}</div>
                <div className="text-xs text-mute">{t(`ห้อง ${e.room_code ?? "-"} ยืมอยู่`, `Out with room ${e.room_code ?? "-"}`)}</div>
              </div>
              <form action={returnBikeAction}>
                <input type="hidden" name="loan" value={e.loan_id!} />
                <button className="btn">{t("คืนแล้ว", "Returned")}</button>
              </form>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

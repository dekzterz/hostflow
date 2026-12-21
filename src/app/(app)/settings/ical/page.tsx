import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { setIcalAction, syncIcalAction } from "../../bookings/actions";
import { SyncSummary } from "../../bookings/SyncSummary";

type Feed = { room_id: string; last_synced_at: string | null; last_status: string; last_error: string | null; last_event_count: number | null };

export default async function IcalSettings({ searchParams }: PageProps<"/settings/ical">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("ต้องมีสิทธิ์ตั้งค่าที่พัก", "Settings permission required")}</p>;
  const [{ data: rooms }, { data: feeds }] = await Promise.all([
    supabase.from("rooms").select("id,code").eq("property_id", prop.property_id).order("sort_order"),
    supabase.from("ical_feeds").select("room_id,last_synced_at,last_status,last_error,last_event_count").eq("property_id", prop.property_id),
  ]);
  const byRoom = new Map(((feeds ?? []) as Feed[]).map((f) => [f.room_id, f]));
  const when = (v: string) => new Date(v).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">Airbnb iCal</h1>
      <div className="card space-y-1 text-sm text-mute">
        <p>{t("นำวันที่จองจาก Airbnb เข้ามาอัตโนมัติเมื่อกดซิงก์ ช่วยกันจองซ้ำกับการจองตรง", "Imports Airbnb booking dates when you press Sync, so direct bookings can't overlap.")}</p>
        <p>{t("ข้อจำกัด: ไม่ใช่เวลาจริง และ Airbnb ไม่ส่งชื่อแขก ราคา หรือจำนวนแขกมา ระบบจะเตือนให้กรอกเอง", "Limits: not real-time, and Airbnb sends no guest name, price or guest count. You'll be reminded to fill them in.")}</p>
        <p>{t("หาลิงก์ได้ที่ Airbnb › ปฏิทิน › ห้องนั้น › ความพร้อมให้บริการ › เชื่อมต่อปฏิทิน › ส่งออกปฏิทิน", "Find the link in Airbnb › Calendar › listing › Availability › Connect calendars › Export calendar")}</p>
        <p>{t("ลิงก์นี้เป็นความลับ ระบบเข้ารหัสเก็บไว้และจะไม่แสดงกลับ", "The link is private: it is stored encrypted and never shown again.")}</p>
      </div>
      <Notice sp={sp} lang={lang} />
      <SyncSummary v={sp.synced} lang={lang} />
      {(rooms ?? []).map((r) => {
        const f = byRoom.get(r.id);
        return (
          <form key={r.id} action={setIcalAction} className="card space-y-2">
            <input type="hidden" name="room_id" value={r.id} />
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{t("ห้อง", "Room")} {r.code}</h2>
              <span className={`text-xs ${f?.last_status === "error" ? "text-bad" : "text-mute"}`}>
                {!f ? t("ยังไม่ได้ใส่ลิงก์", "No link yet")
                  : f.last_status === "never" ? t("ใส่ลิงก์แล้ว ยังไม่เคยซิงก์", "Link saved, never synced")
                  : f.last_status === "ok" ? t(`ซิงก์สำเร็จ ${when(f.last_synced_at!)} (${f.last_event_count ?? 0} รายการ)`, `OK ${when(f.last_synced_at!)} (${f.last_event_count ?? 0} events)`)
                  : t(`ผิดพลาด ${when(f.last_synced_at!)}: ${f.last_error}`, `Error ${when(f.last_synced_at!)}: ${f.last_error}`)}
              </span>
            </div>
            <label className="label" htmlFor={`url-${r.id}`}>{f ? t("เปลี่ยนลิงก์ (เว้นว่างไม่ได้)", "Replace link") : t("ลิงก์ส่งออกปฏิทิน (.ics)", "Export calendar link (.ics)")}</label>
            <input id={`url-${r.id}`} name="url" type="url" required className="field" placeholder="https://www.airbnb.com/calendar/ical/….ics?s=…" autoComplete="off" />
            <button className="btn w-full">{t("บันทึกลิงก์", "Save link")}</button>
          </form>
        );
      })}
      <form action={syncIcalAction}>
        <input type="hidden" name="back" value="/settings/ical" />
        <button className="btn-primary w-full">{t("ซิงก์ทุกห้องตอนนี้", "Sync all rooms now")}</button>
      </form>
    </div>
  );
}

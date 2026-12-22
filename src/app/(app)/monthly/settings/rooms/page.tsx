import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { MODE, pick } from "@/lib/rent";
import { setRoomModeAction } from "../../actions";

/** Room types, rent and meter/bill switches (moved off the billing settings page to keep it short). */
export default async function RoomTypes({ searchParams }: PageProps<"/monthly/settings/rooms">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("คุณไม่มีสิทธิ์แก้การตั้งค่า", "You don't have permission to change settings")}</p>;
  const { data: rooms } = await supabase.from("rooms").select("id,code,rental_mode,monthly_rent,meter_enabled,billing_enabled,water_mode,electric_unit_price,common_fee,water_per_person,water_flat,due_day,prorate_mode")
    .eq("property_id", prop.property_id).order("code");
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("ประเภทห้องและค่าเช่า", "Room types and rent")}</h1>
      <Notice sp={sp} lang={lang} />
      <section className="card space-y-2 text-sm" data-room-types>
        <p className="text-xs text-mute">{t("รายวัน = Airbnb/จองตรง · รายเดือน = ผู้เช่า · ได้ทั้งสองแบบ = ใช้ได้ทั้งคู่ (ระบบกันห้องซ้อนให้) · ห้องเก็บของ = ไม่ให้เช่า", "Daily = Airbnb/direct · Monthly = tenants · Both = either (never double-booked) · Storage = not rented")}</p>
        <p className="text-xs text-mute">{t("จดมิเตอร์ = อยู่ในรอบจดมิเตอร์ประจำเดือน (ใช้คิดต้นทุน) · ออกบิล = สร้างบิลผู้เช่าอัตโนมัติ (เฉพาะห้องรายเดือนที่มีสัญญา ห้องรายวันและห้องเก็บของไม่ถูกออกบิลแม้ติ๊กไว้)", "Meter = in the monthly meter round (for cost) · Bill = automatic tenant bills (monthly rooms with a lease only; daily and storage rooms are never billed)")}</p>
        <ul className="divide-y divide-line">
          {(rooms ?? []).map((r) => (
            <li key={r.id}>
              <form action={setRoomModeAction} className="flex flex-wrap items-center gap-2 py-1.5">
                <input type="hidden" name="room" value={r.id} /><input type="hidden" name="switches" value="1" />
                <b className="w-12">{r.code}</b>
                <select name="mode" defaultValue={r.rental_mode} className="field min-h-9" aria-label={`${r.code} ${t("ประเภท", "type")}`}>
                  {Object.keys(MODE).map((m) => <option key={m} value={m}>{pick(MODE, m, lang)}</option>)}
                </select>
                <input name="monthly_rent" inputMode="decimal" defaultValue={r.monthly_rent ?? ""} placeholder={t("ค่าเช่า", "Rent")} className="field min-h-9 w-24" aria-label={`${r.code} ${t("ค่าเช่า", "rent")}`} />
                <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="meter_enabled" defaultChecked={r.meter_enabled} className="size-4" />{t("จดมิเตอร์", "Meter")}</label>
                <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="billing_enabled" defaultChecked={r.billing_enabled} className="size-4" />{t("ออกบิล", "Bill")}</label>
                <button className="btn min-h-9 px-3">{t("บันทึก", "Save")}</button>
                <Link href={`/monthly/room/${r.id}`} className="text-xs text-sage underline" aria-label={`${r.code} ${t("กฎเฉพาะห้อง", "room rules")}`}>
                  {r.water_mode || r.electric_unit_price || r.common_fee || r.water_per_person || r.water_flat || r.due_day || r.prorate_mode ? t("กฎเฉพาะห้อง ✓", "Room rules ✓") : t("กฎเฉพาะห้อง", "Room rules")}</Link>
              </form>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

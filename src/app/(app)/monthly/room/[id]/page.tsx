import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { roomRulesAction } from "../../actions2b";

export default async function RoomRules({ params, searchParams }: PageProps<"/monthly/room/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("คุณไม่มีสิทธิ์แก้การตั้งค่า", "You don't have permission to change settings")}</p>;
  const [{ data: r }, { data: p }] = await Promise.all([
    supabase.from("rooms").select("id,code,monthly_rent,water_mode,water_flat,water_per_person,electric_unit_price,common_fee,due_day,prorate_mode,prorate_daily_rate").eq("id", id).maybeSingle(),
    supabase.from("properties").select("water_mode_default,water_flat_fee,water_per_person,electric_unit_price,common_fee,bill_due_day,prorate_mode,prorate_daily_rate").eq("id", prop.property_id).single(),
  ]);
  if (!r) notFound();
  const dflt = (v: unknown) => `${t("ว่าง = ใช้ค่าอาคาร", "blank = building")} (${v ?? "-"})`;
  const back = `/monthly/room/${id}`;
  return (
    <div className="space-y-4">
      <Link href="/monthly/settings/rooms" className="text-sm text-sage">← {t("ประเภทห้องและค่าเช่า", "Room types and rent")}</Link>
      <h1 className="text-2xl font-semibold">{t("กฎเฉพาะห้อง", "Room rules")} {r.code}</h1>
      <p className="text-sm text-mute">{t("ใช้กับสัญญาใหม่และสัญญาที่ไม่ได้ตั้งค่าเอง ถ้าสัญญาตั้งค่าเองไว้ ค่าของสัญญาจะชนะ", "Used by leases that don't set their own value. A lease's own value wins.")}</p>
      <Notice sp={sp} lang={lang} />
      <form action={roomRulesAction} className="card grid grid-cols-2 gap-3 text-sm">
        <input type="hidden" name="back" value={back} /><input type="hidden" name="room" value={r.id} />
        <div className="col-span-2"><label className="label" htmlFor="monthly_rent">{t("ค่าเช่าตั้งต้นของห้อง", "Room's usual rent")}</label><input id="monthly_rent" name="monthly_rent" inputMode="decimal" className="field" defaultValue={r.monthly_rent ?? ""} /></div>
        <div><label className="label" htmlFor="water_mode">{t("วิธีคิดค่าน้ำ", "Water charged by")}</label>
          <select id="water_mode" name="water_mode" className="field" defaultValue={r.water_mode ?? ""}>
            <option value="">{t("ตามอาคาร", "Building")} ({p?.water_mode_default})</option><option value="flat">{t("เหมาจ่าย", "Flat")}</option>
            <option value="per_person">{t("ต่อคน", "Per person")}</option><option value="metered">{t("ตามมิเตอร์", "Metered")}</option><option value="none">{t("ไม่คิด", "None")}</option></select></div>
        <div><label className="label" htmlFor="water_flat">{t("ค่าน้ำเหมาจ่าย", "Water flat")}</label><input id="water_flat" name="water_flat" inputMode="decimal" className="field" defaultValue={r.water_flat ?? ""} placeholder={dflt(p?.water_flat_fee)} /></div>
        <div><label className="label" htmlFor="water_per_person">{t("ค่าน้ำต่อคน", "Water per person")}</label><input id="water_per_person" name="water_per_person" inputMode="decimal" className="field" defaultValue={r.water_per_person ?? ""} placeholder={dflt(p?.water_per_person)} /></div>
        <div><label className="label" htmlFor="electric_unit_price">{t("ค่าไฟ/หน่วย", "Electricity / unit")}</label><input id="electric_unit_price" name="electric_unit_price" inputMode="decimal" className="field" defaultValue={r.electric_unit_price ?? ""} placeholder={dflt(p?.electric_unit_price)} /></div>
        <div><label className="label" htmlFor="common_fee">{t("ค่าส่วนกลาง", "Common fee")}</label><input id="common_fee" name="common_fee" inputMode="decimal" className="field" defaultValue={r.common_fee ?? ""} placeholder={dflt(p?.common_fee)} /></div>
        <div><label className="label" htmlFor="due_day">{t("ครบกำหนดวันที่ (สัญญาใหม่)", "Due day (new leases)")}</label><input id="due_day" name="due_day" type="number" min={1} max={28} className="field" defaultValue={r.due_day ?? ""} placeholder={dflt(p?.bill_due_day)} /></div>
        <div><label className="label" htmlFor="prorate_mode">{t("ค่าเช่าเศษเดือน", "Part-month rent")}</label>
          <select id="prorate_mode" name="prorate_mode" className="field" defaultValue={r.prorate_mode ?? ""}>
            <option value="">{t("ตามอาคาร", "Building")} ({p?.prorate_mode})</option><option value="days">{t("ตามสัดส่วนวัน", "By days")}</option>
            <option value="daily_rate">{t("อัตรารายวัน", "Daily rate")}</option><option value="none">{t("เต็มเดือน", "Full month")}</option></select></div>
        <div><label className="label" htmlFor="prorate_daily_rate">{t("อัตรารายวัน", "Daily rate")}</label><input id="prorate_daily_rate" name="prorate_daily_rate" inputMode="decimal" className="field" defaultValue={r.prorate_daily_rate ?? ""} placeholder={dflt(p?.prorate_daily_rate)} /></div>
        <button className="btn-primary col-span-2">{t("บันทึก", "Save")}</button>
      </form>
    </div>
  );
}

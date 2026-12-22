import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { saveGuestGuideAction } from "@/app/(app)/monthly/actions";

/** House rules and guest guide shown on the daily-room check-in link (moved off the billing settings page). */
export default async function GuestGuide({ searchParams }: PageProps<"/settings/guide">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("คุณไม่มีสิทธิ์แก้การตั้งค่า", "You don't have permission to change settings")}</p>;
  const { data: p } = await supabase.from("properties").select("house_rules_th,house_rules_en,guest_guide_th,guest_guide_en").eq("id", prop.property_id).single();
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("กฎและคู่มือที่พัก (ลิงก์เช็กอิน)", "House rules and guide (check-in link)")}</h1>
      <p className="text-sm text-mute">{t("ใช้กับห้องรายวัน (Airbnb / จองตรง) แสดงในลิงก์เช็กอินที่ส่งให้แขก", "For daily rooms (Airbnb / direct): shown on the check-in link you send to guests")}</p>
      <Notice sp={sp} lang={lang} />
      <form action={saveGuestGuideAction} className="card space-y-3 text-sm" data-guest-guide>
        <div><label className="label" htmlFor="house_rules_th">{t("กฎที่พัก (ภาษาไทย) แสดงในลิงก์เช็กอิน", "House rules (Thai), shown on the check-in link")}</label><textarea id="house_rules_th" name="house_rules_th" rows={4} className="field py-2" defaultValue={p?.house_rules_th ?? ""} /></div>
        <div><label className="label" htmlFor="house_rules_en">{t("กฎที่พัก (อังกฤษ)", "House rules (English)")}</label><textarea id="house_rules_en" name="house_rules_en" rows={4} className="field py-2" defaultValue={p?.house_rules_en ?? ""} /></div>
        <div><label className="label" htmlFor="guest_guide_th">{t("คู่มือที่พัก (ภาษาไทย) แสดงในลิงก์เช็กอิน", "Guest guide (Thai), shown on the check-in link")}</label><textarea id="guest_guide_th" name="guest_guide_th" rows={5} maxLength={4000} className="field py-2" placeholder={t("เช่น ทางเข้าตึก ที่จอดรถ ชื่อ Wi-Fi ร้านอาหารใกล้ ๆ", "e.g. building entrance, parking, Wi-Fi name, food nearby")} defaultValue={p?.guest_guide_th ?? ""} /></div>
        <div><label className="label" htmlFor="guest_guide_en">{t("คู่มือที่พัก (อังกฤษ)", "Guest guide (English)")}</label><textarea id="guest_guide_en" name="guest_guide_en" rows={5} maxLength={4000} className="field py-2" defaultValue={p?.guest_guide_en ?? ""} /></div>
        <p className="text-xs text-warn">{t("ห้ามใส่รหัส Locker รหัสประตู หรือรหัสผ่าน Wi-Fi ในคู่มือ เพราะลิงก์เช็กอินอาจถูกส่งต่อ", "Don't put locker codes, door codes or the Wi-Fi password in the guide: check-in links can be forwarded.")}</p>
        <button className="btn-primary w-full">{t("บันทึก", "Save")}</button>
      </form>
    </div>
  );
}

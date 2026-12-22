import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { saveBikeAction } from "../actions";

export default async function BikeSettings({ searchParams }: PageProps<"/settings/bikes">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("ต้องมีสิทธิ์ตั้งค่าที่พัก", "Settings permission required")}</p>;
  const canCode = can(prop, "locker_pin");
  const [{ data: bikes }, { data: rooms }] = await Promise.all([
    supabase.from("bicycles").select("id,name,status,room_id,parking,how_to,code_set_at").eq("property_id", prop.property_id).order("name"),
    supabase.from("rooms").select("id,code").eq("property_id", prop.property_id).in("rental_mode", ["daily", "flex"]).order("sort_order"),
  ]);
  const perRoom = new Map<string, number>();
  for (const b of bikes ?? []) if (b.room_id && b.status !== "inactive") perRoom.set(b.room_id, (perRoom.get(b.room_id) ?? 0) + 1);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("จักรยาน", "Bicycles")}</h1>
      <Notice sp={sp} lang={lang} />
      <p className="card text-sm text-mute">
        {t("ให้แขกยืมฟรี กำหนดว่าคันไหนประจำห้องไหน (สลับได้เมื่อจำเป็น) รหัสล็อกเก็บแบบเข้ารหัส ใช้ในข้อความถึงแขกที่หน้าการจอง",
          "Free for guests. Choose which room each bicycle belongs to (swap when needed). Lock codes are stored encrypted and used in guest messages on the booking page.")}
        {" "}{(rooms ?? []).map((r) => `${t("ห้อง", "Room")} ${r.code}: ${perRoom.get(r.id) ?? 0} ${t("คัน", "")}`).join(" · ")}
      </p>
      {(bikes ?? []).length === 0 && <p className="card text-mute">{t("ยังไม่มีจักรยานในระบบ", "No bicycles yet")}</p>}
      {(bikes ?? []).map((b) => (
        <form key={b.id} action={saveBikeAction} className="card grid gap-3 text-sm sm:grid-cols-2" data-bike-form={b.name}>
          <input type="hidden" name="id" value={b.id} />
          <div><label className="label" htmlFor={`n-${b.id}`}>{t("ชื่อ / หมายเลข", "Name / number")}</label><input id={`n-${b.id}`} name="name" defaultValue={b.name} className="field" required maxLength={60} /></div>
          <div><label className="label" htmlFor={`r-${b.id}`}>{t("ประจำห้อง", "Room")}</label>
            <select id={`r-${b.id}`} name="room" defaultValue={b.room_id ?? ""} className="field">
              <option value="">{t("— ไม่ระบุ —", "— none —")}</option>
              {(rooms ?? []).map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
            </select></div>
          <div><label className="label" htmlFor={`s-${b.id}`}>{t("สถานะ", "Status")}</label>
            <select id={`s-${b.id}`} name="status" defaultValue={b.status} className="field">
              <option value="available">{t("พร้อมใช้", "Available")}</option>
              <option value="repair">{t("ซ่อมบำรุง", "Repair")}</option>
              <option value="inactive">{t("เลิกใช้", "Not used")}</option>
            </select></div>
          <div><label className="label" htmlFor={`p-${b.id}`}>{t("จอดที่", "Parked at")}</label><input id={`p-${b.id}`} name="parking" defaultValue={b.parking ?? ""} className="field" maxLength={300} placeholder={t("เช่น หน้าประตูรั้ว", "e.g. by the front gate")} /></div>
          <div className="sm:col-span-2"><label className="label" htmlFor={`h-${b.id}`}>{t("วิธีใช้และวิธีคืน (ภาษาอังกฤษ ใส่ในข้อความถึงแขก)", "How to use and return (English, goes into the guest message)")}</label>
            <textarea id={`h-${b.id}`} name="how_to" defaultValue={b.how_to ?? ""} className="field min-h-20" maxLength={1000} /></div>
          {canCode && (
            <div className="sm:col-span-2">
              <label className="label" htmlFor={`c-${b.id}`}>{t("รหัสล็อก", "Lock code")} <span className="text-mute">{b.code_set_at ? t("· ตั้งไว้แล้ว (เว้นว่างถ้าไม่เปลี่ยน)", "· set (leave empty to keep)") : t("· ยังไม่ได้ตั้ง", "· not set")}</span></label>
              <div className="flex flex-wrap items-center gap-3">
                <input id={`c-${b.id}`} name="code" inputMode="numeric" pattern="[0-9]{3,8}" autoComplete="off" className="field w-40 font-mono" placeholder={t("3–8 หลัก", "3–8 digits")} />
                {b.code_set_at && <label className="flex items-center gap-2"><input type="checkbox" name="clear_code" value="1" />{t("ลบรหัส", "Remove code")}</label>}
              </div>
            </div>
          )}
          <button className="btn-primary sm:col-span-2">{t("บันทึก", "Save")} {b.name}</button>
        </form>
      ))}
    </div>
  );
}

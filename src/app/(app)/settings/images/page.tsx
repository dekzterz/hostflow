import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { getPropertyImages } from "@/lib/images";
import { ImagePicker } from "./ImagePicker";
import { removeImageAction, saveImageAction } from "./actions";

export default async function ImageSettings({ searchParams }: PageProps<"/settings/images">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const canEdit = prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings);
  const [imgs, { data: rooms }] = await Promise.all([
    getPropertyImages(supabase, prop.property_id),
    supabase.from("rooms").select("id,code,rental_mode").eq("property_id", prop.property_id).order("sort_order").order("code"),
  ]);
  const all = (rooms ?? []) as { id: string; code: string; rental_mode: string }[];
  const daily = all.filter((r) => r.rental_mode === "daily");
  const others = all.filter((r) => r.rental_mode !== "daily");
  const pick = (slot: "logo" | "logo_en" | "cover" | "room", label: string, current: string | null, room?: string) => (
    <ImagePicker key={`${slot}-${room ?? ""}`} lang={lang} slot={slot} room={room} label={label} current={current}
      canEdit={canEdit} save={saveImageAction} remove={removeImageAction} />
  );

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("รูปและโลโก้", "Pictures and logo")}</h1>
      <p className="text-sm text-mute">{t(
        "เปลี่ยนรูปได้เองทุกเมื่อ ระบบย่อรูปให้อัตโนมัติ รูปเห็นได้เฉพาะทีมงานที่เข้าสู่ระบบ ห้ามใช้รูปที่เห็นหน้าคน ป้ายทะเบียน รหัส Locker หรือเอกสารส่วนตัว",
        "Change pictures any time; they are resized for you. Only signed-in staff can see them. Do not use pictures showing faces, licence plates, locker codes or personal documents.")}</p>
      <Notice sp={sp} lang={lang} />
      {!canEdit && <p className="rounded-xl bg-soft p-3 text-sm">{t("ดูได้อย่างเดียว เฉพาะเจ้าของหรือผู้ดูแลที่มีสิทธิ์ตั้งค่าเท่านั้นที่เปลี่ยนรูปได้", "View only. Only the owner or an admin with settings permission can change pictures.")}</p>}

      <section className="card space-y-4">
        {pick("logo", t("โลโก้ภาษาไทย (ใช้เมื่อเลือกภาษาไทย แนวนอนหรือจัตุรัสก็ได้)", "Thai logo (shown in Thai; wide or square)"), imgs.logo)}
        {pick("logo_en", t("โลโก้ภาษาอังกฤษ (ใช้เมื่อเลือกภาษาอังกฤษ ไม่ใส่ก็ได้ จะใช้โลโก้ไทยแทน)", "English logo (shown in English; optional, the Thai logo is used if empty)"), imgs.logoEn)}
        {pick("cover", t("รูปหน้าปก (แนวนอน ใช้บนหน้าแรก)", "Cover photo (landscape, shown on the home page)"), imgs.cover)}
      </section>

      {daily.length > 0 && (
        <section className="card space-y-4">
          <h2 className="font-semibold">{t("รูปห้องรายวัน (Airbnb)", "Daily (Airbnb) room photos")}</h2>
          {daily.map((r) => pick("room", t(`ห้อง ${r.code}`, `Room ${r.code}`), imgs.rooms.get(r.id) ?? null, r.id))}
        </section>
      )}

      {others.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer font-semibold">{t(`รูปห้องอื่น (${others.length} ห้อง ไม่บังคับ)`, `Other rooms (${others.length}, optional)`)}</summary>
          <div className="mt-4 space-y-4">
            {others.map((r) => pick("room", t(`ห้อง ${r.code}`, `Room ${r.code}`), imgs.rooms.get(r.id) ?? null, r.id))}
          </div>
        </details>
      )}
    </div>
  );
}

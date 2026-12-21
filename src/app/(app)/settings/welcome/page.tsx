import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { saveRulesAction } from "../actions";

export default async function WelcomeRules({ searchParams }: PageProps<"/settings/welcome">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const canEdit = prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings);
  const { data: rules } = await supabase
    .from("welcome_rules")
    .select("id,qty,basis,active,inventory_items(name_th,name_en,unit_th,unit_en)")
    .eq("property_id", prop.property_id)
    .order("id");

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("กฎ Welcome Set", "Welcome Set rules")}</h1>
      <p className="text-sm text-mute">{t("การเปลี่ยนกฎมีผลกับการจองที่ยังไม่ได้จัดของ ของที่จัดไปแล้วไม่เปลี่ยน การจัดเพิ่มกรณีพิเศษทำที่หน้าการจองแต่ละรายการ ไม่ต้องแก้กฎนี้", "Changes apply to bookings not yet prepared. One-off extras are added on the booking itself, not here.")}</p>
      <Notice sp={sp} lang={lang} />
      <form action={saveRulesAction} className="space-y-3">
        {(rules ?? []).map((r) => {
          const it = r.inventory_items as unknown as { name_th: string; name_en: string | null; unit_th: string; unit_en: string | null };
          return (
            <fieldset key={r.id} className="card space-y-2" disabled={!canEdit}>
              <input type="hidden" name="rule_id" value={r.id} />
              <div className="flex items-center justify-between">
                <legend className="font-medium">{lang === "en" ? it.name_en || it.name_th : it.name_th}</legend>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="active" value={r.id} defaultChecked={r.active} className="size-5 accent-[var(--sage)]" />
                  {t("ใช้งาน", "Active")}
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label">{t("จำนวน", "Qty")} ({lang === "en" ? it.unit_en || it.unit_th : it.unit_th})</label>
                  <input name="qty" type="number" min={0} step="0.01" defaultValue={String(r.qty)} className="field" />
                </div>
                <div>
                  <label className="label">{t("คิดตาม", "Per")}</label>
                  <select name="basis" defaultValue={r.basis} className="field">
                    <option value="per_guest_per_night">{t("ต่อคนต่อคืน", "guest per night")}</option>
                    <option value="per_guest_per_stay">{t("ต่อคนต่อการจอง", "guest per stay")}</option>
                    <option value="per_room_per_stay">{t("ต่อห้องต่อการจอง", "room per stay")}</option>
                  </select>
                </div>
              </div>
            </fieldset>
          );
        })}
        {canEdit ? <button className="btn-primary w-full">{t("บันทึกกฎ", "Save rules")}</button>
          : <p className="text-sm text-mute">{t("ดูได้อย่างเดียว ต้องมีสิทธิ์ตั้งค่า", "View only: settings permission required")}</p>}
      </form>
    </div>
  );
}

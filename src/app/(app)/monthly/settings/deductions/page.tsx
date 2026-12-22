import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { presetAction } from "../../actions2b";

/** Usual deposit deductions: helpers for the refund form (moved off the billing settings page). */
export default async function Deductions({ searchParams }: PageProps<"/monthly/settings/deductions">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("คุณไม่มีสิทธิ์แก้การตั้งค่า", "You don't have permission to change settings")}</p>;
  const { data: presets } = await supabase.from("deposit_deduction_presets").select("id,name_th,name_en,amount,active").eq("property_id", prop.property_id).order("sort").order("name_th");
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("รายการหักเงินประกันที่ใช้บ่อย", "Usual deposit deductions")}</h1>
      <Notice sp={sp} lang={lang} />
      <section className="card space-y-2 text-sm" id="presets">
        <p className="text-xs text-mute">{t("ใช้เป็นตัวช่วยกรอกตอนคืนเงินประกัน ไม่หักเงินเอง", "Helps fill the refund form; nothing is deducted by itself")}</p>
        <ul className="divide-y divide-line">
          {(presets ?? []).map((x) => (
            <li key={x.id} className={`flex items-center justify-between gap-2 py-1.5 ${x.active ? "" : "opacity-50"}`}>
              <span>{x.name_th}{x.name_en ? ` · ${x.name_en}` : ""} · ฿{x.amount}</span>
              <form action={presetAction}><input type="hidden" name="preset" value={x.id} /><input type="hidden" name="op" value={x.active ? "off" : "on"} />
                <button className="btn min-h-8 px-2 text-xs">{x.active ? t("ปิด", "Hide") : t("เปิด", "Show")}</button></form>
            </li>
          ))}
        </ul>
        <form action={presetAction} className="grid grid-cols-3 gap-2">
          <input name="name_th" className="field" placeholder={t("ชื่อ (ไทย)", "Name (Thai)")} required aria-label={t("ชื่อ (ไทย)", "Name (Thai)")} />
          <input name="name_en" className="field" placeholder="English" aria-label="English" />
          <input name="amount" inputMode="decimal" className="field" placeholder={t("บาท", "Baht")} required aria-label={t("บาท", "Baht")} />
          <button className="btn col-span-3">{t("เพิ่มรายการ", "Add")}</button>
        </form>
      </section>
    </div>
  );
}

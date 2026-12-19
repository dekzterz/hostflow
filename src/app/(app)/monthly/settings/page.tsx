import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { MODE, pick } from "@/lib/rent";
import { saveBillingSettingsAction, setRoomModeAction } from "../actions";

export default async function BillingSettings({ searchParams }: PageProps<"/monthly/settings">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("คุณไม่มีสิทธิ์แก้การตั้งค่า", "You don't have permission to change settings")}</p>;
  const [{ data: p }, { data: rooms }] = await Promise.all([
    supabase.from("properties").select("electric_unit_price,water_unit_price,water_flat_fee,common_fee,bill_due_day,bill_note,invoice_prefix,pay_to,house_rules_th,house_rules_en").eq("id", prop.property_id).single(),
    supabase.from("rooms").select("id,code,rental_mode,monthly_rent").eq("property_id", prop.property_id).order("code"),
  ]);
  const pay = (p?.pay_to ?? []) as { bank: string; account_name: string; account_no: string }[];

  return (
    <div className="space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ห้องรายเดือน", "Monthly rooms")}</Link>
      <h1 className="text-2xl font-semibold">{t("ตั้งค่าบิลและห้อง", "Billing and rooms")}</h1>
      <Notice sp={sp} lang={lang} />
      <form action={saveBillingSettingsAction} className="card space-y-3 text-sm">
        <h2 className="font-semibold">{t("ค่าตั้งต้นของอาคาร (แต่ละสัญญาแก้เองได้)", "Building defaults (each lease can override)")}</h2>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="electric_unit_price">{t("ค่าไฟ/หน่วย", "Electricity / unit")}</label><input id="electric_unit_price" name="electric_unit_price" inputMode="decimal" className="field" defaultValue={p?.electric_unit_price ?? ""} /></div>
          <div><label className="label" htmlFor="water_unit_price">{t("ค่าน้ำ/หน่วย (ถ้าตามมิเตอร์)", "Water / unit (metered)")}</label><input id="water_unit_price" name="water_unit_price" inputMode="decimal" className="field" defaultValue={p?.water_unit_price ?? ""} /></div>
          <div><label className="label" htmlFor="water_flat_fee">{t("ค่าน้ำเหมาจ่าย/เดือน", "Water flat / month")}</label><input id="water_flat_fee" name="water_flat_fee" inputMode="decimal" className="field" defaultValue={p?.water_flat_fee ?? ""} /></div>
          <div><label className="label" htmlFor="common_fee">{t("ค่าส่วนกลาง/เดือน", "Common fee / month")}</label><input id="common_fee" name="common_fee" inputMode="decimal" className="field" defaultValue={p?.common_fee ?? ""} /></div>
          <div><label className="label" htmlFor="bill_due_day">{t("ครบกำหนดทุกวันที่", "Due day")}</label><input id="bill_due_day" name="bill_due_day" type="number" min={1} max={28} className="field" defaultValue={p?.bill_due_day ?? 5} /></div>
          <div><label className="label" htmlFor="invoice_prefix">{t("ตัวนำหน้าเลขบิล", "Bill number prefix")}</label><input id="invoice_prefix" name="invoice_prefix" className="field uppercase" maxLength={8} defaultValue={p?.invoice_prefix ?? "INV"} /></div>
        </div>
        <div><label className="label" htmlFor="bill_note">{t("หมายเหตุท้ายบิล", "Note on bills")}</label><textarea id="bill_note" name="bill_note" rows={2} className="field py-2" defaultValue={p?.bill_note ?? ""} /></div>
        <fieldset className="space-y-2">
          <legend className="label">{t("บัญชีรับโอน (แสดงในลิงก์บิลของผู้เช่า)", "Pay-to accounts (shown on the tenant bill link)")}</legend>
          {[0, 1, 2].map((i) => (
            <div key={i} className="grid grid-cols-3 gap-2">
              <input name={`bank_${i}`} className="field" placeholder={t("ธนาคาร", "Bank")} defaultValue={pay[i]?.bank ?? ""} aria-label={`${t("ธนาคาร", "Bank")} ${i + 1}`} />
              <input name={`acc_name_${i}`} className="field" placeholder={t("ชื่อบัญชี", "Account name")} defaultValue={pay[i]?.account_name ?? ""} aria-label={`${t("ชื่อบัญชี", "Account name")} ${i + 1}`} />
              <input name={`acc_no_${i}`} className="field" placeholder={t("เลขบัญชี", "Account no.")} defaultValue={pay[i]?.account_no ?? ""} aria-label={`${t("เลขบัญชี", "Account no.")} ${i + 1}`} />
            </div>
          ))}
        </fieldset>
        <div><label className="label" htmlFor="house_rules_th">{t("กฎที่พัก (ภาษาไทย) แสดงในลิงก์เช็กอิน", "House rules (Thai), shown on the check-in link")}</label><textarea id="house_rules_th" name="house_rules_th" rows={4} className="field py-2" defaultValue={p?.house_rules_th ?? ""} /></div>
        <div><label className="label" htmlFor="house_rules_en">{t("กฎที่พัก (อังกฤษ)", "House rules (English)")}</label><textarea id="house_rules_en" name="house_rules_en" rows={4} className="field py-2" defaultValue={p?.house_rules_en ?? ""} /></div>
        <button className="btn-primary w-full">{t("บันทึก", "Save")}</button>
      </form>

      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("ประเภทห้อง", "Room types")}</h2>
        <p className="text-xs text-mute">{t("รายวัน = Airbnb/จองตรง · รายเดือน = ผู้เช่า · ได้ทั้งสองแบบ = ใช้ได้ทั้งคู่ (ระบบกันห้องซ้อนให้) · ห้องเก็บของ = ไม่ให้เช่า", "Daily = Airbnb/direct · Monthly = tenants · Both = either (never double-booked) · Storage = not rented")}</p>
        <ul className="divide-y divide-line">
          {(rooms ?? []).map((r) => (
            <li key={r.id}>
              <form action={setRoomModeAction} className="flex items-center gap-2 py-1.5">
                <input type="hidden" name="room" value={r.id} />
                <b className="w-12">{r.code}</b>
                <select name="mode" defaultValue={r.rental_mode} className="field min-h-9" aria-label={`${r.code} ${t("ประเภท", "type")}`}>
                  {Object.keys(MODE).map((m) => <option key={m} value={m}>{pick(MODE, m, lang)}</option>)}
                </select>
                <input name="monthly_rent" inputMode="decimal" defaultValue={r.monthly_rent ?? ""} placeholder={t("ค่าเช่า", "Rent")} className="field min-h-9 w-24" aria-label={`${r.code} ${t("ค่าเช่า", "rent")}`} />
                <button className="btn min-h-9 px-3">{t("บันทึก", "Save")}</button>
              </form>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

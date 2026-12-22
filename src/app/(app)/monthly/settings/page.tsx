import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { MODE, pick } from "@/lib/rent";
import { saveBillingSettingsAction, setRoomModeAction } from "../actions";
import { presetAction, rulesSettingsAction } from "../actions2b";
import { confirmPromptPayAction, setPromptPayAction } from "../promptpay-actions";
import { promptPaySvg } from "@/lib/promptpay-qr";
import { maskPromptPayId } from "@/lib/promptpay";

export default async function BillingSettings({ searchParams }: PageProps<"/monthly/settings">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("คุณไม่มีสิทธิ์แก้การตั้งค่า", "You don't have permission to change settings")}</p>;
  const [{ data: p }, { data: rooms }, { data: presets }, { data: ppRow, error: ppErr }] = await Promise.all([
    supabase.from("properties").select("electric_unit_price,water_unit_price,water_flat_fee,common_fee,bill_due_day,bill_note,invoice_prefix,pay_to,house_rules_th,house_rules_en,guest_guide_th,guest_guide_en,water_mode_default,water_per_person,prorate_mode,prorate_daily_rate,partial_month_fees,monthly_billing_from,late_fee_mode,late_fee_per_day,late_fee_grace_days,late_fee_max,contract_landlord_name,contract_landlord_address,contract_place,contract_term_months,contract_notice_days,utility_notice_day,early_exit_forfeit,meter_read_day,meter_high_factor,meter_low_factor,meter_max_units,meter_photo_keep_months").eq("id", prop.property_id).single(),
    supabase.from("rooms").select("id,code,rental_mode,monthly_rent,meter_enabled,billing_enabled,water_mode,electric_unit_price,common_fee,water_per_person,water_flat,due_day,prorate_mode").eq("property_id", prop.property_id).order("code"),
    supabase.from("deposit_deduction_presets").select("id,name_th,name_en,amount,active").eq("property_id", prop.property_id).order("sort").order("name_th"),
    // Separate query: if the PromptPay columns are not in this database yet, the rest of the page still loads its real values.
    supabase.from("properties").select("promptpay_id,promptpay_name,promptpay_confirmed_at").eq("id", prop.property_id).maybeSingle(),
  ]);
  const pay = (p?.pay_to ?? []) as { bank: string; account_name: string; account_no: string }[];
  const ppId: string | null = ppRow?.promptpay_id ?? null;
  const ppOk = !!(ppId && ppRow?.promptpay_confirmed_at);
  const testQr = ppId && !ppOk ? await promptPaySvg(ppId, 1) : null;
  const isOwner = prop.role === "owner";

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/monthly/rent" className="text-sm text-sage">← {t("จัดการค่าเช่าประจำเดือน", "Monthly rent")}</Link>
      <h1 className="text-2xl font-semibold">{t("ตั้งค่าบิลและห้อง", "Billing and rooms")}</h1>
      <Notice sp={sp} lang={lang} />
      {ppErr ? <p className="card text-sm text-mute" id="promptpay">{t("QR พร้อมเพย์ยังไม่เปิดในฐานข้อมูลนี้ (รออนุมัติการอัปเดตฐานข้อมูล)", "PromptPay QR isn't enabled in this database yet (waiting for approval)")}</p> : (
      <section id="promptpay" className="card scroll-mt-20 space-y-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t("QR พร้อมเพย์ในบิล", "PromptPay QR on bills")}</h2>
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${ppOk ? "bg-ok-bg text-ok" : ppId ? "bg-warn-bg text-warn" : "bg-soft text-mute"}`}>
            {ppOk ? t("ยืนยันแล้ว ผู้เช่าเห็น QR", "Confirmed, tenants see the QR") : ppId ? t("รอเจ้าของยืนยัน ผู้เช่ายังไม่เห็น QR", "Waiting for the owner, tenants don't see a QR yet") : t("ยังไม่ได้ตั้ง", "Not set")}
          </span>
        </div>
        <p className="text-xs text-mute">{t("QR จะใส่ยอดคงเหลือของแต่ละบิลให้อัตโนมัติ การแสดงหรือสแกน QR ไม่ถือว่าได้รับเงิน บิลจะเป็น \"จ่ายแล้ว\" เมื่อคุณตรวจสลิปและยืนยันเท่านั้น", "The QR carries each bill's remaining balance. Showing or scanning it is not payment: a bill is paid only after you check the slip and confirm.")}</p>
        {ppId && (
          <p>{t("เลขปัจจุบัน", "Current number")}: <b className="tabular-nums">{maskPromptPayId(ppId)}</b> · {t("ชื่อผู้รับ", "Receiver")}: <b>{ppRow?.promptpay_name}</b></p>
        )}
        {testQr && (
          <div className="space-y-2 rounded-xl border border-line p-3">
            <p className="font-medium">{t("ขั้นตอนยืนยัน: สแกน QR ทดสอบ 1 บาทนี้ด้วยแอปธนาคารของคุณเอง", "To confirm: scan this 1-baht test QR with your own bank app")}</p>
            <ol className="list-decimal space-y-1 pl-5 text-xs text-mute">
              <li>{t(`ดูว่าแอปแสดงชื่อผู้รับตรงกับ "${ppRow?.promptpay_name}" และยอด 1.00 บาท`, `Check the app shows "${ppRow?.promptpay_name}" and 1.00 baht`)}</li>
              <li>{t("ไม่ต้องโอนจริงก็ได้ กดยกเลิกในแอปได้เลย", "You don't have to pay; you can cancel in the app")}</li>
              <li>{t("ถ้าชื่อตรง กดปุ่มยืนยันด้านล่าง ถ้าไม่ตรง แก้เลขแล้วทดสอบใหม่", "If the name matches, confirm below; if not, fix the number and test again")}</li>
            </ol>
            <div className="mx-auto w-48 rounded-lg bg-white p-1" role="img" aria-label={t("QR พร้อมเพย์ทดสอบ 1 บาท", "PromptPay test QR, 1 baht")} dangerouslySetInnerHTML={{ __html: testQr }} />
            {isOwner ? (
              <form action={confirmPromptPayAction}>
                <input type="hidden" name="promptpay_id" value={ppId ?? ""} />
                <button className="btn-primary w-full">{t("ชื่อผู้รับถูกต้อง ยืนยันใช้เลขนี้", "The receiver is right, use this number")}</button>
              </form>
            ) : (
              <p className="text-xs text-mute">{t("เฉพาะเจ้าของที่พักเป็นผู้ยืนยันได้", "Only the owner can confirm")}</p>
            )}
          </div>
        )}
        <form action={setPromptPayAction} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className="label" htmlFor="promptpay_id">{t("เลขพร้อมเพย์ (เบอร์มือถือ / เลข 13 หลัก)", "PromptPay (mobile / 13-digit ID)")}</label>
              <input id="promptpay_id" name="promptpay_id" inputMode="numeric" autoComplete="off" className="field tabular-nums" placeholder={ppId ? maskPromptPayId(ppId) : "08x-xxx-xxxx"} required /></div>
            <div><label className="label" htmlFor="promptpay_name">{t("ชื่อผู้รับตามที่แอปธนาคารแสดง", "Receiver name as the bank app shows it")}</label>
              <input id="promptpay_name" name="promptpay_name" maxLength={80} className="field" defaultValue={ppRow?.promptpay_name ?? ""} required /></div>
          </div>
          <p className="text-xs text-mute">{t("บันทึกเลขใหม่แล้วต้องสแกนทดสอบและยืนยันอีกครั้งทุกครั้ง ทุกการเปลี่ยนแปลงถูกบันทึกในประวัติการแก้ไข", "Each new number must be tested and confirmed again. Every change is in the audit log.")}</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary flex-1">{ppId ? t("บันทึกเลขใหม่", "Save new number") : t("บันทึกแล้วไปขั้นทดสอบ", "Save, then test")}</button>
          </div>
        </form>
        {ppId && (
          <form action={setPromptPayAction}>
            <input type="hidden" name="op" value="clear" />
            <button className="btn w-full">{t("เลิกแสดง QR (ลบเลขพร้อมเพย์)", "Stop showing a QR (remove the number)")}</button>
          </form>
        )}
      </section>
      )}
      <form action={saveBillingSettingsAction} className="card scroll-mt-20 space-y-3 text-sm" id="defaults">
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
        <div><label className="label" htmlFor="guest_guide_th">{t("คู่มือที่พัก (ภาษาไทย) แสดงในลิงก์เช็กอิน", "Guest guide (Thai), shown on the check-in link")}</label><textarea id="guest_guide_th" name="guest_guide_th" rows={5} maxLength={4000} className="field py-2" placeholder={t("เช่น ทางเข้าตึก ที่จอดรถ ชื่อ Wi-Fi ร้านอาหารใกล้ ๆ", "e.g. building entrance, parking, Wi-Fi name, food nearby")} defaultValue={p?.guest_guide_th ?? ""} /></div>
        <div><label className="label" htmlFor="guest_guide_en">{t("คู่มือที่พัก (อังกฤษ)", "Guest guide (English)")}</label><textarea id="guest_guide_en" name="guest_guide_en" rows={5} maxLength={4000} className="field py-2" defaultValue={p?.guest_guide_en ?? ""} /></div>
        <p className="text-xs text-warn">{t("ห้ามใส่รหัส Locker รหัสประตู หรือรหัสผ่าน Wi-Fi ในคู่มือ เพราะลิงก์เช็กอินอาจถูกส่งต่อ", "Don't put locker codes, door codes or the Wi-Fi password in the guide: check-in links can be forwarded.")}</p>
        <button className="btn-primary w-full">{t("บันทึก", "Save")}</button>
      </form>


      <form action={rulesSettingsAction} className="card scroll-mt-20 space-y-3 text-sm" id="rules">
        <h2 className="font-semibold">{t("กฎคิดเงินรายเดือน", "Monthly billing rules")}</h2>
        <p className="text-xs text-mute">{t("ลำดับการใช้ค่า: สัญญา → ห้อง → อาคาร (ค่าที่เจาะจงกว่าชนะ)", "Which value is used: lease → room → building (the most specific wins)")}</p>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="water_mode_default">{t("วิธีคิดค่าน้ำ", "Water charged by")}</label>
            <select id="water_mode_default" name="water_mode_default" className="field" defaultValue={p?.water_mode_default ?? "flat"}>
              <option value="flat">{t("เหมาจ่ายต่อห้อง", "Flat per room")}</option><option value="per_person">{t("ต่อคน", "Per person")}</option>
              <option value="metered">{t("ตามมิเตอร์", "Metered")}</option><option value="none">{t("ไม่คิด", "Not charged")}</option></select></div>
          <div><label className="label" htmlFor="water_per_person">{t("ค่าน้ำต่อคน/เดือน", "Water per person / month")}</label><input id="water_per_person" name="water_per_person" inputMode="decimal" className="field" defaultValue={p?.water_per_person ?? ""} /></div>
          <div><label className="label" htmlFor="prorate_mode">{t("ค่าเช่าเศษเดือน (เข้า/ออกกลางเดือน)", "Part-month rent")}</label>
            <select id="prorate_mode" name="prorate_mode" className="field" defaultValue={p?.prorate_mode ?? "days"}>
              <option value="days">{t("ตามสัดส่วนวัน", "By days")}</option><option value="daily_rate">{t("วันละ (อัตรารายวัน)", "Daily rate")}</option><option value="none">{t("คิดเต็มเดือน", "Full month")}</option></select></div>
          <div><label className="label" htmlFor="prorate_daily_rate">{t("อัตรารายวันสำหรับเศษเดือน", "Daily rate for part months")}</label><input id="prorate_daily_rate" name="prorate_daily_rate" inputMode="decimal" className="field" defaultValue={p?.prorate_daily_rate ?? ""} /></div>
          <div className="col-span-2"><label className="label" htmlFor="partial_month_fees">{t("ค่าน้ำ/ส่วนกลาง ในเดือนที่อยู่ไม่เต็มเดือน", "Water / common fee in a part month")}</label>
            <select id="partial_month_fees" name="partial_month_fees" className="field" defaultValue={p?.partial_month_fees ?? "full"}>
              <option value="full">{t("คิดเต็ม", "Full")}</option><option value="half">{t("คิดครึ่งหนึ่ง", "Half")}</option><option value="days">{t("ตามสัดส่วนวัน", "By days")}</option><option value="none">{t("ไม่คิด", "Not charged")}</option></select></div>
          <div className="col-span-2"><label className="label" htmlFor="monthly_billing_from">{t("เริ่มออกบิลรายเดือนใน HostFlow ตั้งแต่เดือน (เดือนก่อนหน้าออกบิลในระบบเดิมแล้ว)", "HostFlow bills monthly tenants from (earlier months were billed in the old system)")}</label>
            <input id="monthly_billing_from" name="monthly_billing_from" type="month" className="field" defaultValue={p?.monthly_billing_from?.slice(0, 7) ?? ""} /></div>
        </div>
        <h3 className="pt-2 font-semibold"><Icon name="camera" className="inline size-[1.1em] align-[-0.15em]" /> {t("รอบจดมิเตอร์", "Meter round")}</h3>
        <p className="text-xs text-mute">{t("วันออกบิลใช้ช่อง \"แจ้งค่าน้ำไฟภายในวันที่\" (ว่าง = 25) วันครบกำหนดใช้ช่องด้านบน คำเตือนเป็นแค่การเตือน ไม่บล็อกการบันทึก", "Bill day uses \"Utilities notified by day\" (empty = 25); due day is above. Warnings never block saving.")}</p>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="meter_read_day">{t("จดมิเตอร์ทุกวันที่", "Read meters on day")}</label><input id="meter_read_day" name="meter_read_day" type="number" min={1} max={28} className="field" defaultValue={p?.meter_read_day ?? 24} /></div>
          <div><label className="label" htmlFor="meter_photo_keep_months">{t("เก็บรูปมิเตอร์ (เดือน)", "Keep meter photos (months)")}</label><input id="meter_photo_keep_months" name="meter_photo_keep_months" type="number" min={1} max={120} className="field" defaultValue={p?.meter_photo_keep_months ?? 24} /></div>
          <div><label className="label" htmlFor="meter_high_factor">{t("เตือนสูง: เกินค่าเฉลี่ยกี่เท่า", "High warning: × average")}</label><input id="meter_high_factor" name="meter_high_factor" inputMode="decimal" className="field" defaultValue={p?.meter_high_factor ?? 2} /></div>
          <div><label className="label" htmlFor="meter_low_factor">{t("เตือนต่ำ: ต่ำกว่าค่าเฉลี่ยกี่เท่า", "Low warning: × average")}</label><input id="meter_low_factor" name="meter_low_factor" inputMode="decimal" className="field" defaultValue={p?.meter_low_factor ?? 0.3} /></div>
          <div className="col-span-2"><label className="label" htmlFor="meter_max_units">{t("ห้องที่ยังไม่มีประวัติ: เตือนเมื่อเกิน (หน่วย/เดือน)", "No history yet: warn above (units / month)")}</label><input id="meter_max_units" name="meter_max_units" type="number" min={1} className="field" defaultValue={p?.meter_max_units ?? 2000} /></div>
        </div>
        <h3 className="pt-2 font-semibold">{t("ค่าปรับชำระช้า", "Late fee")}</h3>
        <p className="text-xs text-mute">{t("ระบบไม่คิดค่าปรับเอง โหมด แนะนำ จะแสดงยอดที่ควรปรับในหน้าออกบิล ให้คุณเลือกเพิ่มเองทีละบิล", "HostFlow never charges a late fee by itself. Suggest shows an amount on the Bills page; you add it yourself.")}</p>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="late_fee_mode">{t("โหมด", "Mode")}</label>
            <select id="late_fee_mode" name="late_fee_mode" className="field" defaultValue={p?.late_fee_mode ?? "off"}><option value="off">{t("ปิด", "Off")}</option><option value="suggest">{t("แนะนำ (ไม่คิดเอง)", "Suggest only")}</option></select></div>
          <div><label className="label" htmlFor="late_fee_per_day">{t("บาท/วัน", "Baht per day")}</label><input id="late_fee_per_day" name="late_fee_per_day" inputMode="decimal" className="field" defaultValue={p?.late_fee_per_day ?? ""} /></div>
          <div><label className="label" htmlFor="late_fee_grace_days">{t("ผ่อนผัน (วัน)", "Grace days")}</label><input id="late_fee_grace_days" name="late_fee_grace_days" type="number" min={0} max={60} className="field" defaultValue={p?.late_fee_grace_days ?? 0} /></div>
          <div><label className="label" htmlFor="late_fee_max">{t("สูงสุดต่อบิล", "Max per bill")}</label><input id="late_fee_max" name="late_fee_max" inputMode="decimal" className="field" defaultValue={p?.late_fee_max ?? ""} /></div>
        </div>
        <h3 className="pt-2 font-semibold">{t("ข้อมูลในสัญญาเช่าและบิล", "Contract and bill details")}</h3>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2"><label className="label" htmlFor="contract_landlord_name">{t("ชื่อผู้ให้เช่า (พิมพ์ในสัญญา)", "Landlord name (on the contract)")}</label><input id="contract_landlord_name" name="contract_landlord_name" className="field" defaultValue={p?.contract_landlord_name ?? ""} /></div>
          <div className="col-span-2"><label className="label" htmlFor="contract_landlord_address">{t("ที่อยู่ผู้ให้เช่า", "Landlord address")}</label><input id="contract_landlord_address" name="contract_landlord_address" className="field" defaultValue={p?.contract_landlord_address ?? ""} /></div>
          <div className="col-span-2"><label className="label" htmlFor="contract_place">{t("สถานที่ทำสัญญา / ชำระเงิน", "Where the contract is made / paid")}</label><input id="contract_place" name="contract_place" className="field" defaultValue={p?.contract_place ?? ""} /></div>
          <div><label className="label" htmlFor="contract_term_months">{t("ระยะสัญญา (เดือน)", "Term (months)")}</label><input id="contract_term_months" name="contract_term_months" type="number" min={1} max={60} className="field" defaultValue={p?.contract_term_months ?? 3} /></div>
          <div><label className="label" htmlFor="contract_notice_days">{t("แจ้งย้ายออกล่วงหน้า (วัน)", "Notice (days)")}</label><input id="contract_notice_days" name="contract_notice_days" type="number" min={0} max={365} className="field" defaultValue={p?.contract_notice_days ?? 30} /></div>
          <div><label className="label" htmlFor="utility_notice_day">{t("แจ้งค่าน้ำไฟภายในวันที่", "Utilities notified by day")}</label><input id="utility_notice_day" name="utility_notice_day" type="number" min={1} max={31} className="field" defaultValue={p?.utility_notice_day ?? ""} /></div>
          <label className="col-span-2 flex items-center gap-2"><input type="checkbox" name="early_exit_forfeit" defaultChecked={p?.early_exit_forfeit ?? true} className="size-5" />
            {t("สัญญาระบุ: ย้ายออกก่อนครบสัญญาไม่ได้เงินประกันคืน (ระบบแค่เตือน ไม่ยึดเงินเอง)", "Contract says: leaving before the term ends forfeits the deposit (warning only)")}</label>
        </div>
        <button className="btn-primary w-full">{t("บันทึกกฎคิดเงิน", "Save rules")}</button>
      </form>

      <section className="card space-y-2 text-sm" id="presets">
        <h2 className="font-semibold">{t("รายการหักเงินประกันที่ใช้บ่อย", "Usual deposit deductions")}</h2>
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
      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("ประเภทห้อง", "Room types")}</h2>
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

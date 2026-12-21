import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { saveReceiptAction } from "../actions";

export default async function ReceiptSettings({ searchParams }: PageProps<"/settings/receipt">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const canEdit = prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings);
  const { data: p } = await supabase
    .from("properties")
    .select("legal_name,address,phone,tax_id,receipt_payee_name,receipt_prefix")
    .eq("id", prop.property_id)
    .single();

  const f = (name: keyof NonNullable<typeof p>, th: string, en: string, multiline = false) => (
    <div>
      <label className="label" htmlFor={name}>{t(th, en)}</label>
      {multiline
        ? <textarea id={name} name={name} rows={3} defaultValue={p?.[name] ?? ""} className="field py-2" />
        : <input id={name} name={name} defaultValue={p?.[name] ?? ""} className="field" />}
    </div>
  );

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("หัวใบเสร็จ", "Receipt header")}</h1>
      <p className="text-sm text-mute">{t("ข้อมูลนี้จะถูกบันทึกลงในใบเสร็จตอนออก ใบเสร็จที่ออกไปแล้วจะไม่เปลี่ยนตามเมื่อแก้ภายหลัง (ยังไม่ใช่ใบกำกับภาษีเต็มรูป)", "Copied into each receipt when issued; issued receipts never change later. (Not a full tax invoice.)")}</p>
      <Notice sp={sp} lang={lang} />
      <form action={saveReceiptAction} className="card space-y-3">
        <fieldset disabled={!canEdit} className="space-y-3">
          {f("legal_name", "ชื่อบนใบเสร็จ", "Name on receipt")}
          {f("address", "ที่อยู่", "Address", true)}
          {f("phone", "โทรศัพท์", "Phone")}
          {f("receipt_payee_name", "ผู้รับเงิน", "Received by")}
          {f("tax_id", "เลขประจำตัวผู้เสียภาษี (ถ้ามี)", "Tax ID (optional)")}
          {f("receipt_prefix", "ตัวนำหน้าเลขใบเสร็จ", "Receipt number prefix")}
          <p className="text-xs text-mute">{t("ตัวอย่างเลขใบเสร็จ", "Example")}: {(p?.receipt_prefix ?? "RN")}{new Date().getFullYear()}-0001</p>
        </fieldset>
        {canEdit && <button className="btn-primary w-full">{t("บันทึก", "Save")}</button>}
      </form>
      <p className="text-xs text-mute">{t("ใบเสร็จยังไม่แสดงโลโก้ (เพิ่มได้ภายหลังถ้าต้องการ) ออกใบเสร็จได้จากหน้าการจอง ในส่วน การเงินของการจองนี้", "Receipts don't show a logo yet (can be added later). Issue receipts from a booking's Money section.")}</p>
    </div>
  );
}

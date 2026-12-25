import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { BILL_MSG_KEYS, DEFAULT_BILL_MSG, type BillMsgKey, type BillMsgTemplates } from "@/lib/bill-message";
import { saveBillMessageAction } from "../actions";
import { BillMessageFields } from "./BillMessageFields";

/** The text the owner copies to tell a tenant about a bill. */
export default async function BillMessage({ searchParams }: PageProps<"/settings/bill-message">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card">{t("คุณไม่มีสิทธิ์แก้การตั้งค่า", "You don't have permission to change settings")}</p>;
  const { data: p } = await supabase.from("properties").select(BILL_MSG_KEYS.join(",")).eq("id", prop.property_id).maybeSingle<BillMsgTemplates>();
  const bill = typeof sp.bill === "string" && /^[0-9a-f-]{36}$/.test(sp.bill) ? sp.bill : null;
  const initial = Object.fromEntries(BILL_MSG_KEYS.map((k) => [k, p?.[k] || DEFAULT_BILL_MSG[k]])) as Record<BillMsgKey, string>;
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      {bill ? <Link href={`/monthly/bill/${bill}`} className="text-sm text-sage">← {t("กลับไปที่บิล", "Back to the bill")}</Link>
        : <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>}
      <h1 className="text-2xl font-semibold">{t("ข้อความแจ้งบิลผู้เช่า", "Bill message to tenants")}</h1>
      <p className="text-sm text-mute">{t("ใช้กับทุกห้อง คำใน { } ระบบจะใส่ข้อมูลของแต่ละบิลให้เอง", "Used for every room. Words in { } are filled in from each bill.")}</p>
      <Notice sp={sp} lang={lang} />
      <form action={saveBillMessageAction} className="space-y-4">
        {bill && <input type="hidden" name="bill" value={bill} />}
        <BillMessageFields initial={initial} uiLang={lang} />
        <button className="btn-primary w-full">{t("บันทึก", "Save")}</button>
      </form>
    </div>
  );
}

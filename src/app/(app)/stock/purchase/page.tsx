import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { stockItems, itemName, unitName } from "@/lib/stock";
import { PurchaseForm } from "./PurchaseForm";

export default async function Purchase() {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "inventory_edit")) return <p className="card">{t("ต้องมีสิทธิ์แก้สต๊อก", "Stock permission required")}</p>;
  const { data: opening } = await supabase.from("stock_counts").select("id").eq("property_id", prop.property_id).eq("is_opening", true).eq("status", "confirmed").limit(1);
  if (!opening?.length) redirect("/stock/count");
  const items = await stockItems(supabase, prop.property_id);
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/stock" className="text-sm text-sage">← {t("สต๊อก", "Stock")}</Link>
      <h1 className="text-2xl font-semibold">{t("รับของเข้า", "Receive goods")}</h1>
      <p className="text-sm text-mute">{t("กรอก 1 ใบเสร็จต่อครั้ง ระบบเพิ่มสต๊อก คำนวณต้นทุนเฉลี่ย และลงรายจ่ายให้ 1 รายการ ถ้ากดบันทึกซ้ำจะไม่ซ้ำ", "One receipt at a time: adds stock, updates average cost, records one expense. Pressing save twice never doubles it.")}</p>
      <PurchaseForm lang={lang} today={todayInBangkok()} items={items.map((i) => ({ id: i.id, name: itemName(i, lang), unit: unitName(i, lang) }))} />
    </div>
  );
}

import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { stockItems, itemName, unitName } from "@/lib/stock";
import { CountForm } from "./CountForm";

export default async function Count() {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "inventory_edit")) return <p className="card">{t("ต้องมีสิทธิ์แก้สต๊อก", "Stock permission required")}</p>;
  const [items, { data: opening }] = await Promise.all([
    stockItems(supabase, prop.property_id),
    supabase.from("stock_counts").select("id").eq("property_id", prop.property_id).eq("is_opening", true).eq("status", "confirmed").limit(1),
  ]);
  const isOpening = !opening?.length;
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/stock" className="text-sm text-sage">← {t("สต๊อก", "Stock")}</Link>
      <h1 className="text-2xl font-semibold">{isOpening ? t("นับสต๊อกตั้งต้น", "Opening stock count") : t("นับสต๊อก", "Stock count")}</h1>
      <p className="text-sm text-mute">
        {isOpening
          ? t("นับของที่อยู่ในห้องเก็บของจริงตอนนี้ทุกรายการ ไม่มีให้ใส่ 0 ยืนยันได้ครั้งเดียว และจะเป็นจุดเริ่มต้นของสต๊อกทั้งหมด", "Count every item on the shelf now (0 if none). This can be confirmed once and starts the stock ledger.")
          : t("ใส่เฉพาะรายการที่นับ ระบบบันทึกส่วนต่างเป็นรายการปรับยอด ประวัติเดิมไม่ถูกแก้", "Enter only the items you counted. The difference is saved as an adjustment; history is never edited.")}
      </p>
      <CountForm lang={lang} opening={isOpening} items={items.map((i) => ({ id: i.id, name: itemName(i, lang), unit: unitName(i, lang), on_hand: i.on_hand }))} />
    </div>
  );
}

import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { itemName, unitName, fmtQty } from "@/lib/stock";

const TYPE: Record<string, [string, string]> = {
  opening: ["ยอดตั้งต้น", "Opening"], receive: ["รับของเข้า", "Received"], consume: ["จัด Welcome Set", "Welcome Set"],
  adjust: ["ปรับจากการนับ", "Count adjustment"], reverse: ["คืนสต๊อก (ยกเลิกการจัด)", "Returned (undo)"],
};

export default async function History() {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const { data } = await supabase.from("stock_movements")
    .select("id,type,qty,created_at,note,inventory_items(name_th,name_en,unit_th,unit_en)")
    .eq("property_id", prop.property_id).order("id", { ascending: false }).limit(150);
  const rows = (data ?? []) as unknown as { id: number; type: string; qty: number; created_at: string; note: string | null; inventory_items: { name_th: string; name_en: string | null; unit_th: string; unit_en: string | null } }[];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/stock" className="text-sm text-sage">← {t("สต๊อก", "Stock")}</Link>
      <h1 className="text-2xl font-semibold">{t("ประวัติสต๊อก", "Stock history")}</h1>
      <p className="text-sm text-mute">{t("ทุกรายการเข้า-ออกถูกบันทึกถาวร แก้หรือลบย้อนหลังไม่ได้ การแก้ไขทำโดยเพิ่มรายการใหม่", "Every movement is permanent; corrections are new entries, never edits.")}</p>
      {rows.length === 0 ? <p className="card text-sm text-mute">{t("ยังไม่มีรายการ", "No entries yet")}</p> : (
        <ul className="card divide-y divide-line p-0 text-sm">
          {rows.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2 px-4 py-2">
              <span>
                <span className="block">{itemName(m.inventory_items, lang)}</span>
                <span className="text-xs text-mute">{lang === "en" ? TYPE[m.type][1] : TYPE[m.type][0]} · {new Date(m.created_at).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" })}</span>
              </span>
              <span className={Number(m.qty) < 0 ? "text-bad" : "text-sage"}>{Number(m.qty) > 0 ? "+" : ""}{fmtQty(Number(m.qty))} {unitName(m.inventory_items, lang)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

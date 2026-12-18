import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { stockItems, itemName, unitName, fmtQty } from "@/lib/stock";
import { fmtDate, fmtMoney } from "@/lib/booking";

export default async function Stock({ searchParams }: PageProps<"/stock">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const edit = can(prop, "inventory_edit");
  const seeMoney = edit || can(prop, "finance_view");
  const [items, { data: opening }, { data: purchases }] = await Promise.all([
    stockItems(supabase, prop.property_id),
    supabase.from("stock_counts").select("id,confirmed_at").eq("property_id", prop.property_id).eq("is_opening", true).eq("status", "confirmed").limit(1),
    seeMoney
      ? supabase.from("purchases").select("id,vendor,purchased_on,receipt_no,total_amount,photo_path").eq("property_id", prop.property_id).order("purchased_on", { ascending: false }).limit(10)
      : Promise.resolve({ data: [] as { id: string; vendor: string; purchased_on: string; receipt_no: string | null; total_amount: number; photo_path: string | null }[] }),
  ]);
  const hasOpening = !!opening?.length;
  const photoUrls = new Map<string, string>();
  for (const p of purchases ?? []) {
    if (!p.photo_path) continue;
    const { data } = await supabase.storage.from("receipts").createSignedUrl(p.photo_path, 300);
    if (data?.signedUrl) photoUrls.set(p.id, data.signedUrl);
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t("สต๊อก", "Stock")}</h1>
      <Notice sp={sp} lang={lang} />
      {!hasOpening && (
        <div className="rounded-2xl bg-warn-bg p-4 text-sm text-warn">
          {t("ยังไม่มีสต๊อกตั้งต้น ให้นับของจริงในห้องเก็บของแล้วกด \"นับสต๊อก\" ก่อนเริ่มรับของหรือจัด Welcome Set", "No opening stock yet. Count what is really on the shelf and press \"Count stock\" first.")}
        </div>
      )}
      {edit && (
        <div className="grid grid-cols-2 gap-2">
          <Link href="/stock/count" className={hasOpening ? "btn" : "btn-primary"}>{hasOpening ? t("นับสต๊อก", "Count stock") : t("นับสต๊อกตั้งต้น", "Count opening stock")}</Link>
          {hasOpening ? <Link href="/stock/purchase" className="btn-primary">+ {t("รับของเข้า", "Receive goods")}</Link>
            : <span className="btn opacity-50" aria-disabled>{t("รับของเข้า (หลังนับตั้งต้น)", "Receive (after opening count)")}</span>}
        </div>
      )}

      <section className="card p-0">
        <ul className="divide-y divide-line">
          {items.map((i) => (
            <li key={i.id} className="p-4">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium">{itemName(i, lang)}</span>
                <span className={`text-lg font-semibold ${i.available < 0 ? "text-bad" : i.available <= i.reorder_point && i.reorder_point > 0 ? "text-warn" : ""}`}>
                  {fmtQty(i.available)} <span className="text-sm font-normal text-mute">{unitName(i, lang)}</span>
                </span>
              </div>
              <div className="mt-1 grid grid-cols-3 gap-2 text-xs text-mute">
                <span>{t("ของจริง", "On hand")} <b className="text-ink">{fmtQty(i.on_hand)}</b></span>
                <span>{t("กันไว้ให้การจอง", "Held for bookings")} <b className="text-ink">{fmtQty(i.reserved)}</b></span>
                <span>{t("พร้อมใช้", "Available")} <b className="text-ink">{fmtQty(i.available)}</b></span>
              </div>
              {i.available < 0 && <p className="mt-1 text-xs text-bad">{t("ไม่พอสำหรับการจองที่มีอยู่ ควรซื้อเพิ่ม", "Not enough for existing bookings: buy more")}</p>}
              {seeMoney && i.avg_unit_cost !== null && <p className="mt-1 text-xs text-mute">{t("ต้นทุนเฉลี่ย", "Average cost")} ฿{Number(i.avg_unit_cost).toFixed(2)} / {unitName(i, lang)}</p>}
            </li>
          ))}
        </ul>
      </section>
      <p className="text-xs text-mute">{t("ของจริง = ที่อยู่บนชั้นตอนนี้ (ลดเมื่อกด \"จัดแล้ว\" เท่านั้น) · กันไว้ = ที่ต้องใช้กับการจองที่ยังไม่ได้จัด · พร้อมใช้ = ของจริง − กันไว้", "On hand = on the shelf now (drops only when a set is marked prepared) · Held = needed for bookings not yet prepared · Available = on hand − held")}</p>

      {seeMoney && (
        <section className="card space-y-2 text-sm">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">{t("การซื้อล่าสุด", "Recent purchases")}</h2>
            <Link href="/stock/history" className="text-sage">{t("ประวัติสต๊อกทั้งหมด", "Full stock history")}</Link>
          </div>
          {purchases?.length ? (
            <ul className="divide-y divide-line">
              {purchases.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 py-2">
                  <span>{p.vendor}{p.receipt_no ? ` #${p.receipt_no}` : ""} <span className="text-mute">· {fmtDate(p.purchased_on, lang)}</span></span>
                  <span className="flex items-center gap-3">
                    ฿{fmtMoney(p.total_amount)}
                    {photoUrls.get(p.id) && <a href={photoUrls.get(p.id)} target="_blank" rel="noopener noreferrer" className="text-sage">{t("รูป", "Photo")}</a>}
                  </span>
                </li>
              ))}
            </ul>
          ) : <p className="text-mute">{t("ยังไม่มีการซื้อ", "No purchases yet")}</p>}
        </section>
      )}
      {!seeMoney && <Link href="/stock/history" className="text-sm text-sage">{t("ประวัติสต๊อกทั้งหมด", "Full stock history")}</Link>}
    </div>
  );
}

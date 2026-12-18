import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";

type BoardRow = { room_code: string; check_in_date: string; check_out_date: string; guests_count: number; prepared: boolean; status: string };
type Level = { item_id: string; on_hand: number; reserved: number };

export default async function Home() {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();

  const [{ data: board }, { data: levels }, { data: items }, { data: opening }] = await Promise.all([
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: today, p_to: today }),
    supabase.from("inventory_levels").select("item_id,on_hand,reserved").eq("property_id", prop.property_id),
    supabase.from("inventory_items").select("id,name_th,name_en,unit_th,unit_en").eq("property_id", prop.property_id).eq("active", true),
    supabase.from("stock_counts").select("id").eq("property_id", prop.property_id).eq("is_opening", true).eq("status", "confirmed").limit(1),
  ]);

  const rows = (board ?? []) as BoardRow[];
  const arrivals = rows.filter((r) => r.check_in_date === today && r.status !== "cancelled");
  const departures = rows.filter((r) => r.check_out_date === today && r.status !== "cancelled");
  const lv = new Map(((levels ?? []) as Level[]).map((l) => [l.item_id, l]));
  const dateLabel = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "full", timeZone: "Asia/Bangkok" }).format(new Date());

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-mute">{dateLabel}</p>
        <h1 className="text-2xl font-semibold">{t("วันนี้", "Today")}</h1>
      </div>

      {!opening?.length && (
        <Link href="/stock/count" className="block rounded-2xl bg-warn-bg p-4 text-sm text-warn">
          {t(
            "ยังไม่ได้ยืนยันยอดสต๊อกตั้งต้น ตัวเลขสต๊อกด้านล่างจะเป็น 0 จนกว่าจะนับของจริงและยืนยัน แตะที่นี่เพื่อนับสต๊อกตั้งต้น ›",
            "Opening stock is not confirmed yet. Stock below stays 0 until a real count is confirmed. Tap here to count it ›",
          )}
        </Link>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div className="card">
          <div className="text-sm text-mute">{t("เช็กอินวันนี้", "Check-ins today")}</div>
          <div className="text-3xl font-semibold">{arrivals.length}</div>
        </div>
        <div className="card">
          <div className="text-sm text-mute">{t("เช็กเอาต์วันนี้", "Check-outs today")}</div>
          <div className="text-3xl font-semibold">{departures.length}</div>
        </div>
      </div>

      <section className="card">
        <h2 className="mb-3 font-semibold">{t("สต๊อก Welcome Set", "Welcome Set stock")}</h2>
        {items?.length ? (
          <ul className="divide-y divide-line">
            {items.map((i) => {
              const l = lv.get(i.id);
              const onHand = Number(l?.on_hand ?? 0);
              const reserved = Number(l?.reserved ?? 0);
              return (
                <li key={i.id} className="flex items-center justify-between py-2 text-sm">
                  <span>{lang === "en" ? i.name_en || i.name_th : i.name_th}</span>
                  <span className="text-right">
                    <b>{onHand - reserved}</b> {t("พร้อมใช้", "available")}
                    <span className="block text-xs text-mute">
                      {t("จริง", "on hand")} {onHand} · {t("กันไว้", "reserved")} {reserved}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-mute">{t("ยังไม่มีรายการของ", "No items yet")}</p>
        )}
      </section>

      <p className="text-xs text-mute">
        {t(
          "เวอร์ชันนี้ถึงงานย่อย 1F: การจอง ปฏิทิน งานประจำวัน สต๊อก การเงิน และใบเสร็จ ส่วน ตม.30 และระบบสำรองข้อมูลจะเพิ่มในงานย่อยถัดไป",
          "This build covers up to step 1F: bookings, calendar, daily work, stock, money and receipts. TM.30 and backups arrive next.",
        )}
      </p>
    </div>
  );
}

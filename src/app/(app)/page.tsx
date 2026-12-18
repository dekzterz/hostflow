import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { addDays } from "@/lib/booking";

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

  const { data: tm } = can(prop, "tm30")
    ? await supabase.rpc("tm30_list", { p_property: prop.property_id, p_from: addDays(today, -1) })
    : { data: [] };
  const tmOpen = ((tm ?? []) as { status: string; check_in_date: string; booking_status: string }[])
    .filter((x) => x.status !== "reported" && (x.booking_status === "checked_in" || x.check_in_date <= addDays(today, 1)));
  const tmLate = tmOpen.filter((x) => x.status === "overdue").length;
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

      {tmOpen.length > 0 && (
        <Link href="/tm30" className={`block rounded-2xl p-4 text-sm ${tmLate ? "bg-bad-bg text-bad" : "bg-warn-bg text-warn"}`}>
          {tmLate
            ? t(`ตม.30 เลยกำหนด 24 ชม. แล้ว ${tmLate} คน แตะเพื่อดู ›`, `${tmLate} TM.30 report(s) are past 24 hours. Tap to open ›`)
            : t(`ตม.30 ต้องแจ้ง ${tmOpen.length} คน (วันนี้–พรุ่งนี้) แตะเพื่อดู ›`, `${tmOpen.length} TM.30 report(s) due today–tomorrow. Tap to open ›`)}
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
          "เวอร์ชัน Phase 1: การจอง ปฏิทิน งานประจำวัน สต๊อก การเงิน ใบเสร็จ และ ตม.30",
          "Phase 1 build: bookings, calendar, daily work, stock, money, receipts and TM.30.",
        )}
      </p>
    </div>
  );
}

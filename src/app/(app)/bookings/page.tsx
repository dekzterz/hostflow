import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { STATUS, CHANNEL, fmtDate, fmtMoney, nights, bookingWarnings } from "@/lib/booking";
import { BOOKING_COLS, guestsFor, type BookingRow } from "./data";
import { syncIcalAction } from "./actions";
import { SyncSummary } from "./SyncSummary";

export default async function Bookings({ searchParams }: PageProps<"/bookings">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "bookings")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูการจอง ดูงานประจำวันได้ที่หน้าปฏิทิน", "You don't have booking permission. See the calendar for daily work.")}</p>;
  const view = sp.view === "past" ? "past" : "upcoming";
  const today = todayInBangkok();

  let q = supabase.from("reservations").select(BOOKING_COLS).eq("property_id", prop.property_id);
  q = view === "upcoming"
    ? q.gte("check_out_date", today).in("status", ["confirmed", "checked_in"]).order("check_in_date").limit(200)
    : q.or(`check_out_date.lt.${today},status.in.(checked_out,cancelled,no_show)`).order("check_in_date", { ascending: false }).limit(100);
  const [{ data }, { data: feeds }] = await Promise.all([
    q,
    can(prop, "settings")
      ? supabase.from("ical_feeds").select("last_synced_at,last_status").eq("property_id", prop.property_id)
      : Promise.resolve({ data: null }),
  ]);
  const rows = (data ?? []) as unknown as BookingRow[];
  const guests = await guestsFor(supabase, rows.map((r) => r.id));
  const primary = new Map(guests.filter((g) => g.is_primary).map((g) => [g.reservation_id, g.guests?.full_name ?? null]));
  const lastSync = (feeds ?? []).map((f) => f.last_synced_at).filter(Boolean).sort().at(0) as string | undefined;
  const syncErr = (feeds ?? []).some((f) => f.last_status === "error");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("การจอง", "Bookings")}</h1>
        <Link href="/bookings/new" className="btn-primary">+ {t("เพิ่มการจอง", "New booking")}</Link>
      </div>
      <Notice sp={sp} lang={lang} />
      <SyncSummary v={sp.synced} lang={lang} />

      <form action={syncIcalAction} className="card flex items-center justify-between gap-3 text-sm">
        <div>
          <div className="font-medium">Airbnb iCal</div>
          <div className="text-xs text-mute">
            {lastSync
              ? t(`ซิงก์ล่าสุด ${new Date(lastSync).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" })}`, `Last sync ${new Date(lastSync).toLocaleString("en-GB", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" })}`)
              : t("ยังไม่เคยซิงก์ (หรือไม่มีสิทธิ์ดูสถานะ)", "Never synced (or no permission to see status)")}
            {syncErr && <span className="text-bad"> · {t("มีข้อผิดพลาด", "has errors")}</span>}
            <br />{t("ไม่ใช่เวลาจริง ข้อมูลอัปเดตเมื่อกดซิงก์", "Not real-time: updates when you press Sync")}
          </div>
        </div>
        <button className="btn shrink-0">{t("ซิงก์ตอนนี้", "Sync now")}</button>
      </form>

      <div className="flex gap-2 text-sm" role="tablist">
        {(["upcoming", "past"] as const).map((v) => (
          <Link key={v} href={`/bookings?view=${v}`} role="tab" aria-selected={view === v}
            className={`rounded-full px-4 py-2 ${view === v ? "bg-sage text-sage-ink" : "bg-soft"}`}>
            {v === "upcoming" ? t("กำลังจะมา / เข้าพักอยู่", "Upcoming / in-house") : t("ที่ผ่านมา / ยกเลิก", "Past / cancelled")}
          </Link>
        ))}
      </div>

      {rows.length === 0 ? (
        <p className="card text-sm text-mute">{t("ยังไม่มีการจองในรายการนี้", "No bookings here yet")}</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => {
            const name = primary.get(r.id) ?? null;
            const warn = bookingWarnings({ ...r, primary_name: name }, lang);
            const st = STATUS[r.status];
            return (
              <li key={r.id}>
                <Link href={`/bookings/${r.id}`} className="card block space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{t("ห้อง", "Room")} {r.reservation_rooms.map((x) => x.rooms?.code).join(", ")} · {name ?? t("(ไม่มีชื่อ)", "(no name)")}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${st[2]}`}>{lang === "en" ? st[1] : st[0]}</span>
                  </div>
                  <div className="text-sm text-mute">
                    {fmtDate(r.check_in_date, lang)} → {fmtDate(r.check_out_date, lang)} · {nights(r.check_in_date, r.check_out_date)} {t("คืน", "night(s)")} · {r.adults + r.children} {t("คน", "guest(s)")} · {lang === "en" ? CHANNEL[r.channel][1] : CHANNEL[r.channel][0]} · ฿{fmtMoney(r.gross_amount)}
                  </div>
                  {warn.length > 0 && <div className="text-xs text-warn">⚠ {warn.join(" · ")}</div>}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { addDays, fmtDate } from "@/lib/booking";
import { ScrollToToday } from "./ScrollToToday";
import { guestsFor } from "../bookings/data";

type Board = { reservation_room_id: string; room_code: string; check_in_date: string; check_out_date: string; guests_count: number; status: string };

export default async function Calendar({ searchParams }: PageProps<"/calendar">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const month = typeof sp.m === "string" && /^\d{4}-\d{2}$/.test(sp.m) ? sp.m : today.slice(0, 7);
  const first = `${month}-01`;
  const next = addDays(first, 32).slice(0, 7) + "-01";
  const prev = addDays(first, -1).slice(0, 7);
  const last = addDays(next, -1);
  const days: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);

  // Daily (Airbnb) rooms by default; ?all=1 adds the monthly rooms with their tenants.
  const showAll = sp.all === "1";
  const [{ data: allRooms }, { data: board }, { data: occ }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode").eq("property_id", prop.property_id).neq("rental_mode", "storage").order("sort_order"),
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: first, p_to: last }),
    supabase.from("room_occupancies").select("room_id,lease_id,period").eq("property_id", prop.property_id)
      .not("lease_id", "is", null).overlaps("period", `[${first},${next})`),
  ]);
  // monthly tenants: period "[start,end)" where an empty end means open-ended
  const leases = (occ ?? []).map((o) => {
    const [a, b] = String(o.period).replace(/[[\]()]/g, "").split(",");
    return { room_id: o.room_id as string, lease_id: o.lease_id as string, start: a, end: b || "9999-12-31" };
  });
  const dailyRooms = (allRooms ?? []).filter((r) => r.rental_mode === "daily" || r.rental_mode === "flex");
  const rooms = showAll || dailyRooms.length === 0 ? allRooms : dailyRooms;
  const leaseAt = (room: string, d: string) => leases.find((x) => x.room_id === room && x.start <= d && d < x.end);
  const canLease = can(prop, "guests") || can(prop, "finance_view");
  const stays = (board ?? []) as Board[];
  const canBook = can(prop, "bookings");
  let link = new Map<string, string>();
  if (stays.length) {
    const { data } = await supabase.from("reservation_rooms").select("id,reservation_id").in("id", stays.map((s) => s.reservation_room_id));
    link = new Map((data ?? []).map((r) => [r.id, r.reservation_id]));
  }
  // Guest names only for people allowed to see guests (the database also enforces this).
  const names = new Map<string, string>();
  if (can(prop, "guests") && link.size) for (const g of await guestsFor(supabase, [...new Set(link.values())])) if (g.is_primary && g.guests) names.set(g.reservation_id, g.guests.full_name);
  const guestOf = (s: Board) => names.get(link.get(s.reservation_room_id) ?? "") ?? null;
  const ST: Record<string, [string, string, string]> = {
    confirmed: ["จองแล้ว รอเช็กอิน", "Booked, not checked in", "bg-sky/25 text-ink"],
    checked_in: ["เช็กอินแล้ว", "Checked in", "bg-sage text-sage-ink"],
    checked_out: ["เช็กเอาต์แล้ว", "Checked out", "bg-soft text-mute"],
  };
  const stCls = (s: Board) => (ST[s.status] ?? ST.confirmed)[2];
  const stTxt = (s: Board) => t((ST[s.status] ?? ST.confirmed)[0], (ST[s.status] ?? ST.confirmed)[1]);
  const shownCodes = new Set((rooms ?? []).map((r) => r.code));
  const list = stays.filter((s) => shownCodes.has(s.room_code) && s.status !== "cancelled" && s.status !== "no_show").sort((a, b) => (a.check_in_date < b.check_in_date ? -1 : 1));
  const at = (code: string, d: string) => stays.find((s) => s.room_code === code && s.check_in_date <= d && d < s.check_out_date);
  const outOn = (code: string, d: string) => stays.some((s) => s.room_code === code && s.check_out_date === d);
  const wd = (d: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { weekday: "narrow", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("ปฏิทินห้องพักรายวัน", "Daily room calendar")}</h1>
          <p className="text-sm text-mute">{showAll ? t("ทุกห้อง รวมผู้เช่ารายเดือน", "Every room, monthly tenants included") : t(`ห้อง Airbnb ${(rooms ?? []).map((r) => r.code).join(", ")}`, `Airbnb rooms ${(rooms ?? []).map((r) => r.code).join(", ")}`)}</p>
        </div>
        <span className="flex gap-2">
          {canBook && <Link href="/bookings/new" className="btn-primary min-h-10 text-sm"><Icon name="bed" className="size-4" />{t("เพิ่มการจอง", "New booking")}</Link>}
          {dailyRooms.length > 0 && <Link href={`/calendar?m=${month}${showAll ? "" : "&all=1"}`} className="btn min-h-10 text-sm" data-cal-all={showAll ? "1" : "0"}>{showAll ? t("เฉพาะห้อง Airbnb", "Airbnb rooms only") : t("แสดงทุกห้อง", "Show every room")}</Link>}
        </span>
      </div>
      <nav className="flex items-center justify-between gap-1 rounded-2xl border border-line bg-panel p-1">
        <Link href={`/calendar?m=${prev}${showAll ? "&all=1" : ""}`} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-hover" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{fmtDate(first, lang, { month: "long", year: "numeric" })}</span>
        <Link href={`/calendar?m=${next.slice(0, 7)}${showAll ? "&all=1" : ""}`} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-hover" aria-label={t("เดือนถัดไป", "Next month")}>›</Link>
      </nav>
      <div className="overflow-x-auto rounded-xl border border-line bg-panel">
        <table className="border-separate border-spacing-0 text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 z-[1] bg-panel px-2 py-1 text-left">{t("ห้อง", "Room")}</th>
              {days.map((d) => (
                <th key={d} id={d === today ? "cal-today" : undefined} className={`min-w-9 px-0.5 py-1 font-normal ${d === today ? "text-sage font-bold" : "text-mute"}`}>
                  <div>{wd(d)}</div><div>{Number(d.slice(8))}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(rooms ?? []).map((r) => (
              <tr key={r.id}>
                <th className="sticky left-0 z-[1] border-t border-line bg-panel px-2 py-2 text-left">{r.code}</th>
                {days.map((d) => {
                  const ls = leaseAt(r.id, d);
                  if (ls) {
                    const title = `${r.code} ${t("รายเดือน", "Monthly")} ${ls.start} → ${ls.end === "9999-12-31" ? "…" : ls.end}`;
                    const inner = <span className={`flex h-9 items-center justify-center bg-soft text-mute ${ls.start === d ? "rounded-l-lg" : ""}`}>{ls.start === d || d === first ? <Icon name="home" className="size-4" /> : null}</span>;
                    return <td key={d} className="border-t border-line p-0" title={title}>{canLease ? <Link href={`/monthly/lease/${ls.lease_id}`} aria-label={title}>{inner}</Link> : inner}</td>;
                  }
                  const s = at(r.code, d);
                  const start = s && s.check_in_date === d;
                  const turnover = start && outOn(r.code, d);
                  const cls = s ? stCls(s) : "";
                  const label = start ? <span className="inline-flex items-center gap-0.5">{s.guests_count}<Icon name="users" className="size-3.5" /></span> : null;
                  const title = s ? `${r.code} · ${guestOf(s) ?? t("แขก", "Guest")} · ${fmtDate(s.check_in_date, lang)} → ${fmtDate(s.check_out_date, lang)} · ${stTxt(s)}` : `${r.code} ${fmtDate(d, lang)}`;
                  const inner = <span className={`flex h-9 items-center justify-center ${cls} ${start ? "rounded-l-lg" : ""} ${turnover ? "border-l-2 border-warn" : ""}`}>{label}</span>;
                  const href = s ? (canBook && link.get(s.reservation_room_id) ? `/bookings/${link.get(s.reservation_room_id)}` : null)
                    : canBook && d >= today ? `/bookings/new?room=${r.id}&in=${d}` : null;
                  return (
                    <td key={d} className="border-t border-line p-0" title={title}>
                      {href ? <Link href={href} aria-label={title}>{inner}</Link> : inner}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ScrollToToday />
      <section className="card space-y-2" data-stays={list.length}>
        <h2 className="font-semibold">{t("การเข้าพักเดือนนี้", "Stays this month")}</h2>
        {list.length === 0 ? <p className="text-sm text-mute">{t("ยังไม่มีการจองในเดือนนี้", "No bookings this month")}</p> : (
          <ul className="divide-y divide-line">
            {list.map((s) => {
              const rid = link.get(s.reservation_room_id);
              const body = (
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                  <b className="w-14 shrink-0">{t("ห้อง", "Room")} {s.room_code}</b>
                  <span className="min-w-0 flex-1">{guestOf(s) ?? t("แขก", "Guest")} · {t(`${s.guests_count} คน`, `${s.guests_count} guest(s)`)}
                    <span className="block text-xs text-mute">{t("เข้า", "In")} {fmtDate(s.check_in_date, lang, { dateStyle: "medium" })} → {t("ออก", "Out")} {fmtDate(s.check_out_date, lang, { dateStyle: "medium" })}</span></span>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${stCls(s)}`}>{stTxt(s)}</span>
                </span>
              );
              return <li key={s.reservation_room_id}>{canBook && rid ? <Link href={`/bookings/${rid}`} className="block hover:bg-hover/50">{body}</Link> : body}</li>;
            })}
          </ul>
        )}
      </section>
      <ul className="flex flex-wrap gap-3 text-xs text-mute">
        <li><span className="mr-1 inline-block size-3 rounded bg-sky/25 align-middle" />{t("จองแล้ว รอเช็กอิน", "Booked")}</li>
        <li><span className="mr-1 inline-block size-3 rounded bg-sage align-middle" />{t("เช็กอินแล้ว", "Checked in")}</li>
        <li><span className="mr-1 inline-block size-3 rounded border border-line bg-soft align-middle" />{t("เช็กเอาต์แล้ว", "Checked out")}</li>
        {showAll && <li><Icon name="home" className="inline size-4 align-[-3px]" /> {t("ผู้เช่ารายเดือน", "Monthly tenant")}</li>}
        <li><span className="mr-1 inline-block h-3 border-l-2 border-warn align-middle" />{t("วันเปลี่ยนแขก (เช็กเอาต์-เช็กอินวันเดียวกัน)", "Same-day turnover")}</li>
        {canBook && <li>{t("แตะช่องว่างเพื่อเพิ่มการจอง", "Tap an empty day to add a booking")}</li>}
      </ul>
    </div>
  );
}

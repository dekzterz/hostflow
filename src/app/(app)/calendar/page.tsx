import Link from "next/link";
import { Icon } from "@/components/Icon";
import { MonthPicker } from "@/components/MonthPicker";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { addDays, fmtDate } from "@/lib/booking";
import { ScrollToToday } from "./ScrollToToday";
import { guestsFor } from "../bookings/data";

type Board = { reservation_room_id: string; room_code: string; check_in_date: string; check_out_date: string; guests_count: number; status: string };
type Bar = { key: string; from: number; to: number; cutL: boolean; cutR: boolean; href: string | null; title: string; tone: string; main: string; sub: string; data: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const nights = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** Monday of the week that holds d (weeks start on Monday). */
const monday = (d: string) => addDays(d, -((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Reservation calendar: each stay is one bar across its nights (also across months and years). Airbnb rooms by default. */
export default async function Calendar({ searchParams }: PageProps<"/calendar">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const week = sp.view === "week";
  const showAll = sp.all === "1";
  const month = typeof sp.m === "string" && /^\d{4}-\d{2}$/.test(sp.m) ? sp.m : today.slice(0, 7);
  const anchor = typeof sp.d === "string" && DAY.test(sp.d) ? sp.d : month === today.slice(0, 7) ? today : `${month}-01`;
  const first = week ? monday(anchor) : `${month}-01`;
  const last = week ? addDays(first, 6) : addDays(addDays(`${month}-01`, 32).slice(0, 7) + "-01", -1);
  const days: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) days.push(d);
  const idx = (d: string) => days.indexOf(d);

  const [{ data: allRooms }, { data: board }, { data: occ }, { data: stale }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode").eq("property_id", prop.property_id).neq("rental_mode", "storage").order("sort_order"),
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: first, p_to: last }),
    supabase.from("room_occupancies").select("room_id,lease_id,period").eq("property_id", prop.property_id)
      .not("lease_id", "is", null).overlaps("period", `[${first},${addDays(last, 1)})`),
    // Bookings whose check-out day has passed but still say "booked, not checked in": listed to check, never changed by guesswork.
    supabase.from("reservations").select("id,check_in_date,check_out_date,status,channel,reservation_rooms(rooms(code))")
      .eq("property_id", prop.property_id).eq("status", "confirmed").lt("check_out_date", today).order("check_out_date", { ascending: false }).limit(50),
  ]);
  const dailyRooms = (allRooms ?? []).filter((r) => r.rental_mode === "daily" || r.rental_mode === "flex");
  const rooms = showAll || dailyRooms.length === 0 ? allRooms ?? [] : dailyRooms;
  const leases = (occ ?? []).map((o) => {
    const [a, b] = String(o.period).replace(/[[\]()]/g, "").split(",");
    return { room_id: o.room_id as string, lease_id: o.lease_id as string, start: a, end: b || "9999-12-31" };
  });
  const canLease = can(prop, "guests") || can(prop, "finance_view");
  const canBook = can(prop, "bookings");
  const stays = ((board ?? []) as Board[]).filter((s) => s.status !== "cancelled" && s.status !== "no_show");
  let link = new Map<string, string>();
  if (stays.length) {
    const { data } = await supabase.from("reservation_rooms").select("id,reservation_id").in("id", stays.map((s) => s.reservation_room_id));
    link = new Map((data ?? []).map((r) => [r.id, r.reservation_id]));
  }
  const names = new Map<string, string>();
  if (can(prop, "guests") && link.size) for (const g of await guestsFor(supabase, [...new Set(link.values())])) if (g.is_primary && g.guests) names.set(g.reservation_id, g.guests.full_name);
  const guestOf = (s: Board) => names.get(link.get(s.reservation_room_id) ?? "") ?? null;
  const ST: Record<string, [string, string, string]> = {
    confirmed: ["จองแล้ว รอเช็กอิน", "Booked", "border border-[var(--river)] bg-[color-mix(in_oklab,var(--sky,#38bdf8)_22%,var(--panel))] text-ink"],
    checked_in: ["เช็กอินแล้ว", "Checked in", "bg-[var(--river)] text-white"],
    checked_out: ["เช็กเอาต์แล้ว", "Checked out", "border border-line bg-soft text-mute"],
  };
  const st = (s: Board) => ST[s.status] ?? ST.confirmed;

  // Bars per room, cut to the days on screen. A stay covers its nights: check-in day up to the day before check-out.
  const barsFor = (r: { id: string; code: string }): Bar[] => {
    const out: Bar[] = [];
    for (const s of stays.filter((x) => x.room_code === r.code)) {
      const a = s.check_in_date < first ? first : s.check_in_date, lastNight = addDays(s.check_out_date, -1), b = lastNight > last ? last : lastNight;
      if (a > b) continue;
      const n = nights(s.check_in_date, s.check_out_date), rid = link.get(s.reservation_room_id);
      const who = guestOf(s) ?? t("แขก", "Guest");
      out.push({
        key: s.reservation_room_id, from: idx(a), to: idx(b), cutL: s.check_in_date < first, cutR: lastNight > last,
        href: canBook && rid ? `/bookings/${rid}` : null, tone: st(s)[2], data: s.status,
        title: `${r.code} · ${who} · ${s.guests_count} ${t("คน", "guests")} · ${n} ${t("คืน", "nights")} · ${fmtDate(s.check_in_date, lang, { dateStyle: "medium" })} → ${fmtDate(s.check_out_date, lang, { dateStyle: "medium" })} · ${t(st(s)[0], st(s)[1])}`,
        main: who, sub: `${s.guests_count} ${t("คน", "ppl")} · ${n} ${t("คืน", "n")}`,
      });
    }
    if (showAll) for (const l of leases.filter((x) => x.room_id === r.id)) {
      const a = l.start < first ? first : l.start, endDay = addDays(l.end === "9999-12-31" ? "9999-12-30" : l.end, -1), b = endDay > last ? last : endDay;
      if (a > b) continue;
      out.push({ key: `l-${l.lease_id}`, from: idx(a), to: idx(b), cutL: l.start < first, cutR: endDay > last, href: canLease ? `/monthly/lease/${l.lease_id}` : null,
        tone: "border border-line bg-soft text-mute", data: "monthly", title: `${r.code} ${t("ผู้เช่ารายเดือน", "Monthly tenant")}`, main: t("ผู้เช่ารายเดือน", "Monthly tenant"), sub: "" });
    }
    return out;
  };
  const covered = (bars: Bar[], i: number) => bars.some((b) => b.from <= i && i <= b.to);
  // Same-day turnover: one stay leaves and another arrives on the same day.
  const turnover = (code: string, d: string) => stays.some((s) => s.room_code === code && s.check_out_date === d) && stays.some((s) => s.room_code === code && s.check_in_date === d);
  // Double bookings (should never happen; the database blocks them) and stale bookings, for the owner to check.
  const clashes: string[] = [];
  for (const r of rooms) {
    const xs = stays.filter((s) => s.room_code === r.code).sort((a, b) => (a.check_in_date < b.check_in_date ? -1 : 1));
    for (let i = 1; i < xs.length; i++) if (xs[i].check_in_date < xs[i - 1].check_out_date) clashes.push(`${r.code}: ${fmtDate(xs[i].check_in_date, lang, { dateStyle: "medium" })}`);
  }
  const staleList = (stale ?? []) as unknown as { id: string; check_in_date: string; check_out_date: string; channel: string; reservation_rooms: { rooms: { code: string } | null }[] }[];
  const wd = (d: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { weekday: "short", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const weekend = (d: string) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());
  const q = (p: Record<string, string>) => {
    const u = new URLSearchParams({ ...(week ? { view: "week", d: first } : { m: month }), ...(showAll ? { all: "1" } : {}), ...p });
    for (const [k, v] of [...u.entries()]) if (!v) u.delete(k);
    return `/calendar?${u}`;
  };
  const cols = `minmax(4.5rem,6rem) repeat(${days.length}, minmax(${week ? "6rem" : "3.25rem"}, 1fr))`;
  const list = stays.filter((s) => rooms.some((r) => r.code === s.room_code)).sort((a, b) => (a.check_in_date < b.check_in_date ? -1 : 1));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("ปฏิทินการจอง", "Reservation calendar")}</h1>
          <p className="text-sm text-mute">{showAll ? t("ทุกห้อง รวมผู้เช่ารายเดือน", "Every room, monthly tenants included") : t(`ห้อง Airbnb ${rooms.map((r) => r.code).join(", ")}`, `Airbnb rooms ${rooms.map((r) => r.code).join(", ")}`)}</p>
        </div>
        <span className="flex flex-wrap gap-2">
          {canBook && <Link href="/bookings/new" className="btn-primary min-h-11 text-sm"><Icon name="bed" className="size-4" />{t("เพิ่มการจอง", "New booking")}</Link>}
          {dailyRooms.length > 0 && <Link href={q({ all: showAll ? "" : "1" })} className="btn min-h-11 text-sm" data-cal-all={showAll ? "1" : "0"}>{showAll ? t("เฉพาะห้อง Airbnb", "Airbnb rooms only") : t("แสดงทุกห้อง", "Show every room")}</Link>}
        </span>
      </div>

      <div className="flex flex-wrap items-start gap-2">
        <div className="flex rounded-xl border-[1.5px] border-field p-0.5" role="group" aria-label={t("มุมมอง", "View")}>
          <Link href={q({ view: "", d: "", m: week ? first.slice(0, 7) : month })} aria-current={!week ? "page" : undefined} data-cal-view="month"
            className={`grid min-h-10 place-items-center rounded-lg px-4 text-sm ${!week ? "bg-sage font-semibold text-sage-ink" : "hover:bg-hover"}`}>{t("รายเดือน", "Month")}</Link>
          <Link href={q({ view: "week", m: "", d: month === today.slice(0, 7) ? today : `${month}-01` })} aria-current={week ? "page" : undefined} data-cal-view="week"
            className={`grid min-h-10 place-items-center rounded-lg px-4 text-sm ${week ? "bg-sage font-semibold text-sage-ink" : "hover:bg-hover"}`}>{t("รายสัปดาห์", "Week")}</Link>
        </div>
        <div className="w-full min-w-0 sm:w-auto sm:flex-1">
          {week ? (
            <nav className="flex items-center gap-1 rounded-2xl border border-line bg-panel p-1 shadow-sm" data-week={first}>
              <Link href={q({ d: addDays(first, -7) })} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-hover" aria-label={t("สัปดาห์ก่อน", "Previous week")}>‹</Link>
              <span className="flex flex-1 items-center justify-center gap-2 font-semibold"><Icon name="calendar" className="size-5 text-sage" />{fmtDate(first, lang, { day: "numeric", month: "short" })} – {fmtDate(last, lang, { day: "numeric", month: "short", year: "numeric" })}</span>
              <Link href={q({ d: addDays(first, 7) })} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-hover" aria-label={t("สัปดาห์ถัดไป", "Next week")}>›</Link>
            </nav>
          ) : (
            <MonthPicker month={month} current={today.slice(0, 7)} currentLabel={t("กลับเดือนนี้", "Back to this month")} base="/calendar" param="m" query={showAll ? { all: "1" } : {}} lang={lang} />
          )}
          {week && !days.includes(today) && <Link href={q({ d: today })} className="mt-1.5 inline-flex min-h-9 items-center text-sm font-medium text-sage hover:underline">↺ {t("กลับสัปดาห์นี้", "Back to this week")}</Link>}
        </div>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-line bg-panel shadow-sm" data-timeline>
        <div className="min-w-max">
        <div className="grid" style={{ gridTemplateColumns: cols }}>
          <div className="sticky left-0 z-[2] border-b border-line bg-panel px-3 py-2 text-xs font-semibold text-mute">{t("ห้อง", "Room")}</div>
          {days.map((d) => (
            <div key={d} id={d === today ? "cal-today" : undefined}
              className={`border-b border-l border-line px-1 py-2 text-center text-xs ${d === today ? "bg-sage font-bold text-sage-ink" : weekend(d) ? "bg-[color-mix(in_oklab,var(--gold)_12%,var(--panel))] text-ink" : "text-mute"}`}>
              <div>{wd(d)}</div><div className="text-base font-semibold">{Number(d.slice(8))}</div>
              {(d === first || d.endsWith("-01")) && <div className="text-[10px]">{fmtDate(d, lang, { month: "short" })}</div>}
            </div>
          ))}
        </div>
          {rooms.map((r) => {
            const bars = barsFor(r);
            return (
              <div key={r.id} className="grid" style={{ gridTemplateColumns: cols }} data-cal-room={r.code}>
                <div className="sticky left-0 z-[3] flex min-h-16 items-center border-b border-line bg-panel px-3 font-bold" style={{ gridColumn: 1, gridRow: 1 }}>{r.code}</div>
                {days.map((d, i) => {
                  const free = !covered(bars, i);
                  const cls = `min-h-16 border-b border-l border-line ${d === today ? "bg-sage2/60" : weekend(d) ? "bg-[color-mix(in_oklab,var(--gold)_7%,var(--panel))]" : ""} ${turnover(r.code, d) ? "shadow-[inset_3px_0_0_var(--warn,#b7791f)]" : ""}`;
                  return free && canBook && d >= today
                    ? <Link key={d} href={`/bookings/new?room=${r.id}&in=${d}`} className={`${cls} group grid place-items-center hover:bg-hover`} style={{ gridColumn: i + 2, gridRow: 1 }} aria-label={t(`เพิ่มการจองห้อง ${r.code} วันที่ ${fmtDate(d, lang, { dateStyle: "medium" })}`, `Add booking ${r.code} ${d}`)} data-cal-free={d}>
                        <span className="text-lg text-sage opacity-0 group-hover:opacity-100">+</span></Link>
                    : <div key={d} className={cls} style={{ gridColumn: i + 2, gridRow: 1 }} />;
                })}
                {bars.map((b) => {
                  const inner = (
                    <span className={`flex h-full min-w-0 flex-col justify-center overflow-hidden px-2 leading-tight shadow-sm ${b.tone} ${b.cutL ? "rounded-l-none" : "rounded-l-xl"} ${b.cutR ? "rounded-r-none" : "rounded-r-xl"}`}>
                      <span className="truncate text-sm font-semibold">{b.main}</span>
                      {b.sub && (b.to - b.from >= 1 || week) && <span className="truncate text-[11px] opacity-85">{b.sub}</span>}
                    </span>
                  );
                  return (
                    <div key={b.key} className="pointer-events-none relative z-[1] min-w-0 self-center px-0.5" style={{ gridColumn: `${b.from + 2} / ${b.to + 3}`, gridRow: 1, height: "3rem" }} title={b.title} data-cal-bar={b.data}>
                      {b.href ? <Link href={b.href} aria-label={b.title} className="pointer-events-auto block h-full">{inner}</Link> : <span className="pointer-events-auto block h-full">{inner}</span>}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <ScrollToToday />

      <ul className="flex flex-wrap gap-x-4 gap-y-2 text-xs text-mute" aria-label={t("ความหมายสี", "Legend")}>
        <li className="flex items-center gap-1.5"><span className={`inline-block h-3 w-6 rounded ${ST.confirmed[2]}`} />{t("จองแล้ว รอเช็กอิน", "Booked")}</li>
        <li className="flex items-center gap-1.5"><span className={`inline-block h-3 w-6 rounded ${ST.checked_in[2]}`} />{t("เช็กอินแล้ว", "Checked in")}</li>
        <li className="flex items-center gap-1.5"><span className={`inline-block h-3 w-6 rounded ${ST.checked_out[2]}`} />{t("เช็กเอาต์แล้ว", "Checked out")}</li>
        <li className="flex items-center gap-1.5"><span className="inline-block h-3 w-1 rounded bg-warn" />{t("วันเปลี่ยนแขก (ออก-เข้าวันเดียวกัน)", "Same-day turnover")}</li>
        <li className="flex items-center gap-1.5"><span className="inline-block h-3 w-6 rounded bg-[color-mix(in_oklab,var(--gold)_20%,var(--panel))]" />{t("เสาร์-อาทิตย์", "Weekend")}</li>
        {canBook && <li>{t("แตะช่องว่างเพื่อเพิ่มการจอง · แตะแถบเพื่อดูรายละเอียด", "Tap an empty day to add a booking · tap a bar for details")}</li>}
      </ul>

      {(staleList.length > 0 || clashes.length > 0) && (
        <section className="card space-y-2 border-warn/50" data-cal-check={staleList.length + clashes.length}>
          <h2 className="font-semibold text-warn">{t("รายการรอตรวจสอบ", "To check")}</h2>
          {clashes.map((c) => <p key={c} className="text-sm text-bad">{t("จองซ้อนกัน ห้อง", "Overlapping bookings, room")} {c}</p>)}
          {staleList.length > 0 && <>
            <p className="text-xs text-mute">{t("เลยวันเช็กเอาต์แล้วแต่ยังเป็น จองแล้ว รอเช็กอิน ระบบไม่เปลี่ยนสถานะเอง กรุณาเปิดดูแล้วเลือกว่าเข้าพักจริง ไม่มาพัก หรือยกเลิก", "Past check-out but still 'booked'. The system doesn't change it by itself; open each and set what really happened.")}</p>
            <ul className="divide-y divide-line text-sm">
              {staleList.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-cal-stale={s.id}>
                  <span><b>{t("ห้อง", "Room")} {s.reservation_rooms.map((x) => x.rooms?.code).filter(Boolean).join(", ") || "-"}</b> · {fmtDate(s.check_in_date, lang, { dateStyle: "medium" })} → {fmtDate(s.check_out_date, lang, { dateStyle: "medium" })} · {s.channel}</span>
                  {canBook && <Link href={`/bookings/${s.id}`} className="btn min-h-10 text-sm">{t("ตรวจสอบ", "Check")}</Link>}
                </li>
              ))}
            </ul>
          </>}
        </section>
      )}

      <section className="card space-y-2" data-stays={list.length}>
        <h2 className="font-semibold">{week ? t("การเข้าพักสัปดาห์นี้", "Stays this week") : t("การเข้าพักเดือนนี้", "Stays this month")}</h2>
        {list.length === 0 ? <p className="text-sm text-mute">{t("ยังไม่มีการจองในช่วงนี้", "No bookings in this period")}</p> : (
          <ul className="divide-y divide-line">
            {list.map((s) => {
              const rid = link.get(s.reservation_room_id);
              const body = (
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                  <b className="w-16 shrink-0">{t("ห้อง", "Room")} {s.room_code}</b>
                  <span className="min-w-0 flex-1">{guestOf(s) ?? t("แขก", "Guest")} · {t(`${s.guests_count} คน · ${nights(s.check_in_date, s.check_out_date)} คืน`, `${s.guests_count} guest(s) · ${nights(s.check_in_date, s.check_out_date)} night(s)`)}
                    <span className="block text-xs text-mute">{t("เข้า", "In")} {fmtDate(s.check_in_date, lang, { dateStyle: "medium" })} → {t("ออก", "Out")} {fmtDate(s.check_out_date, lang, { dateStyle: "medium" })}</span></span>
                  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${st(s)[2]}`}>{t(st(s)[0], st(s)[1])}</span>
                </span>
              );
              return <li key={s.reservation_room_id}>{canBook && rid ? <Link href={`/bookings/${rid}`} className="block rounded-lg hover:bg-hover/50">{body}</Link> : body}</li>;
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

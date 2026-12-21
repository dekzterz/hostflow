import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { addDays, fmtDate } from "@/lib/booking";
import { ScrollToToday } from "./ScrollToToday";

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

  const [{ data: rooms }, { data: board }, { data: occ }] = await Promise.all([
    supabase.from("rooms").select("id,code").eq("property_id", prop.property_id).order("sort_order"),
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: first, p_to: last }),
    supabase.from("room_occupancies").select("room_id,lease_id,period").eq("property_id", prop.property_id)
      .not("lease_id", "is", null).overlaps("period", `[${first},${next})`),
  ]);
  // monthly tenants: period "[start,end)" where an empty end means open-ended
  const leases = (occ ?? []).map((o) => {
    const [a, b] = String(o.period).replace(/[[\]()]/g, "").split(",");
    return { room_id: o.room_id as string, lease_id: o.lease_id as string, start: a, end: b || "9999-12-31" };
  });
  const leaseAt = (room: string, d: string) => leases.find((x) => x.room_id === room && x.start <= d && d < x.end);
  const canLease = can(prop, "guests") || can(prop, "finance_view");
  const stays = (board ?? []) as Board[];
  const canBook = can(prop, "bookings");
  let link = new Map<string, string>();
  if (canBook && stays.length) {
    const { data } = await supabase.from("reservation_rooms").select("id,reservation_id").in("id", stays.map((s) => s.reservation_room_id));
    link = new Map((data ?? []).map((r) => [r.id, r.reservation_id]));
  }
  const at = (code: string, d: string) => stays.find((s) => s.room_code === code && s.check_in_date <= d && d < s.check_out_date);
  const outOn = (code: string, d: string) => stays.some((s) => s.room_code === code && s.check_out_date === d);
  const wd = (d: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { weekday: "narrow", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Link href={`/calendar?m=${prev}`} className="btn" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <h1 className="text-xl font-semibold">{fmtDate(first, lang, { month: "long", year: "numeric" })}</h1>
        <Link href={`/calendar?m=${next.slice(0, 7)}`} className="btn" aria-label={t("เดือนถัดไป", "Next month")}>›</Link>
      </div>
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
                  const cls = s ? (s.status === "checked_in" ? "bg-sage text-sage-ink" : "bg-sage2") : "";
                  const label = start ? <span className="inline-flex items-center gap-0.5">{s.guests_count}<Icon name="users" className="size-3.5" /></span> : null;
                  const title = s ? `${r.code} ${s.check_in_date} → ${s.check_out_date}` : `${r.code} ${d}`;
                  const inner = <span className={`flex h-9 items-center justify-center ${cls} ${start ? "rounded-l-lg" : ""} ${turnover ? "border-l-2 border-warn" : ""}`}>{label}</span>;
                  const href = s ? (link.get(s.reservation_room_id) ? `/bookings/${link.get(s.reservation_room_id)}` : null)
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
      <ul className="flex flex-wrap gap-3 text-xs text-mute">
        <li><span className="mr-1 inline-block size-3 rounded bg-sage2 align-middle" />{t("จองแล้ว", "Booked")}</li>
        <li><span className="mr-1 inline-block size-3 rounded bg-sage align-middle" />{t("เข้าพักอยู่", "In-house")}</li>
        <li><span className="mr-1 inline-block size-3 rounded bg-soft align-middle" /><Icon name="home" className="inline size-4 align-[-3px]" /> {t("ผู้เช่ารายเดือน", "Monthly tenant")}</li>
        <li><span className="mr-1 inline-block h-3 border-l-2 border-warn align-middle" />{t("วันเปลี่ยนแขก (เช็กเอาต์-เช็กอินวันเดียวกัน)", "Same-day turnover")}</li>
        {canBook && <li>{t("แตะช่องว่างเพื่อเพิ่มการจอง", "Tap an empty day to add a booking")}</li>}
      </ul>
    </div>
  );
}

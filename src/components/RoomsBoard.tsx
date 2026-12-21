"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { Icon, type IconName } from "@/components/Icon";
import { FILTERS, countBy, matches, type BoardRoom, type Filter, type RoomStatus } from "@/lib/rooms-board";

type Perms = { guests: boolean; money: boolean; bookings: boolean; tm30: boolean; settings: boolean };
type View = "card" | "floor" | "table";

const STATUS: Record<RoomStatus, { th: string; en: string; tone: string }> = {
  off: { th: "ปิดใช้งาน", en: "Switched off", tone: "bg-soft text-mute" },
  vacant: { th: "ว่าง", en: "Vacant", tone: "bg-soft text-mute" },
  overdue: { th: "ค้างชำระเกินกำหนด", en: "Overdue", tone: "bg-bad-bg text-bad" },
  review: { th: "สลิปรอตรวจ", en: "Slip to check", tone: "bg-warn-bg text-warn" },
  due: { th: "รอชำระ", en: "Awaiting payment", tone: "bg-warn-bg text-warn" },
  nometer: { th: "ยังไม่จดมิเตอร์", en: "Meter not read", tone: "bg-sage2 text-sage" },
  clear: { th: "เรียบร้อย", en: "All clear", tone: "bg-ok-bg text-ok" },
  arrive: { th: "เข้าพักวันนี้", en: "Arriving today", tone: "bg-sage2 text-sage" },
  depart: { th: "ออกวันนี้", en: "Leaving today", tone: "bg-warn-bg text-warn" },
  inhouse: { th: "มีแขกพัก", en: "Guest staying", tone: "bg-ok-bg text-ok" },
  free: { th: "ว่างวันนี้", en: "Free today", tone: "bg-soft text-mute" },
  store: { th: "ห้องเก็บของ", en: "Storage", tone: "bg-soft text-mute" },
};
const FILTER_TEXT: Record<Filter, { th: string; en: string }> = {
  all: { th: "ทั้งหมด", en: "All" }, overdue: { th: "ค้างเกินกำหนด", en: "Overdue" }, review: { th: "สลิปรอตรวจ", en: "Slips" },
  due: { th: "รอชำระ", en: "Awaiting payment" }, nometer: { th: "ยังไม่จดมิเตอร์", en: "Meter not read" }, vacant: { th: "ว่าง", en: "Vacant" },
  clear: { th: "เรียบร้อย", en: "Clear" }, daily: { th: "รายวัน (Airbnb)", en: "Daily (Airbnb)" }, storage: { th: "ห้องเก็บของ", en: "Storage" },
};
const KIND_ICON: Record<BoardRoom["kind"], IconName> = { monthly: "building", daily: "bed", storage: "box" };

type Action = { href: string; icon: IconName; th: string; en: string };

/** Shortcuts per room type. Every one opens a page that already exists; nothing here changes data. */
function actions(r: BoardRoom, p: Perms, month: string): Action[] {
  const a: (Action | false)[] = [];
  if (r.kind === "monthly") {
    if (r.leaseId) a.push((p.guests || p.money) && { href: `/monthly/lease/${r.leaseId}`, icon: "idcard", th: "สัญญาและผู้เช่า", en: "Lease and tenant" });
    else a.push(p.guests && r.status !== "off" && { href: `/monthly/new?room=${r.id}`, icon: "users", th: "เพิ่มผู้เช่า", en: "Add tenant" });
    a.push(p.money && r.meterRequired && { href: `/monthly/meters/round/${r.id}?month=${month}`, icon: "bolt", th: "จดมิเตอร์", en: "Read meter" });
    a.push(p.money && r.slips > 0 && { href: "/monthly/slips", icon: "card", th: "ตรวจสลิป", en: "Check slip" });
    a.push(p.money && !!r.leaseId && { href: `/monthly/bills?month=${month}`, icon: "bill", th: "บิลเดือนนี้", en: "This month's bills" });
    a.push(p.settings && { href: `/monthly/room/${r.id}`, icon: "settings", th: "กฎของห้อง", en: "Room rules" });
  } else if (r.kind === "daily") {
    a.push(p.bookings && { href: "/bookings", icon: "bed", th: "การจอง", en: "Bookings" });
    a.push({ href: "/calendar", icon: "calendar", th: "ปฏิทิน", en: "Calendar" });
    a.push((r.status === "arrive" || r.status === "inhouse") && p.tm30 && { href: "/tm30", icon: "idcard", th: "ตม.30", en: "TM.30" });
    a.push({ href: "/work", icon: "sparkle", th: "งานแม่บ้าน", en: "Housekeeping" });
    a.push(p.money && r.meterRequired && { href: `/monthly/meters/round/${r.id}?month=${month}`, icon: "bolt", th: "จดมิเตอร์", en: "Read meter" });
  } else {
    a.push(p.money && r.meterRequired && { href: `/monthly/meters/round/${r.id}?month=${month}`, icon: "bolt", th: "จดมิเตอร์", en: "Read meter" });
    a.push(p.settings && { href: `/monthly/room/${r.id}`, icon: "settings", th: "กฎของห้อง", en: "Room rules" });
  }
  return a.filter((x): x is Action => !!x);
}

export function RoomsBoard({ rooms, lang, month, money, perms, start = "all" }: { start?: Filter; rooms: BoardRoom[]; lang: string; today: string; month: string; money: boolean; perms: Perms }) {
  const en = lang === "en";
  const tx = (o: { th: string; en: string }) => (en ? o.en : o.th);
  const [view, setView] = useState<View>("card");
  const [filter, setFilter] = useState<Filter>(start);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const counts = useMemo(() => countBy(rooms), [rooms]);
  const shown = rooms.filter((r) => matches(r, filter, q));
  const floors = [...new Set(shown.map((r) => r.floor))].sort((a, b) => a - b);
  const baht = (n: number) => `฿${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  const sel = rooms.find((r) => r.id === open) ?? null;

  const badge = (s: RoomStatus) => <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[s].tone}`}>{tx(STATUS[s])}</span>;

  const sub = (r: BoardRoom) => {
    if (r.kind === "storage") return en ? "Not billed, not counted as vacant" : "ไม่ออกบิล ไม่นับเป็นห้องว่าง";
    if (r.kind === "daily") return r.guests ? (en ? `${r.guests} guest(s)` : `แขก ${r.guests} คน`) : en ? "Airbnb / direct" : "Airbnb / จองตรง";
    if (!r.leaseId) return en ? "No tenant" : "ไม่มีผู้เช่า";
    return r.tenant ?? (en ? "Tenant" : "มีผู้เช่า");
  };

  const card = (r: BoardRoom, small?: boolean) => (
    <button key={r.id} type="button" onClick={() => setOpen(r.id)} aria-haspopup="dialog"
      className={`card flex w-full min-w-0 flex-col items-start gap-1.5 text-left transition hover:border-sage ${small ? "p-2.5" : "p-3"} ${r.status === "off" ? "opacity-60" : ""}`}>
      <div className="flex w-full items-center gap-2">
        <Icon name={KIND_ICON[r.kind]} className="size-4 text-mute" />
        <span className="text-lg font-semibold">{r.code}</span>
        {r.leaving && <span className="ml-auto text-xs text-warn">{en ? "Moving out" : "แจ้งย้ายออก"}</span>}
        {!r.leaving && r.endingSoon && <span className="ml-auto text-xs text-mute">{en ? "Lease ends soon" : "ใกล้หมดสัญญา"}</span>}
      </div>
      {badge(r.status)}
      {!small && <p className="w-full truncate text-sm text-mute">{sub(r)}</p>}
      {!small && money && r.owed > 0 && <p className="text-sm font-semibold">{baht(r.owed)}</p>}
    </button>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">{en ? "Search room or tenant" : "ค้นหาเลขห้องหรือชื่อผู้เช่า"}</span>
          <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mute" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} className="field w-full pl-9"
            placeholder={perms.guests ? (en ? "Room no. or tenant name" : "เลขห้อง หรือชื่อผู้เช่า") : en ? "Room no." : "เลขห้อง"} />
        </label>
        <div role="group" aria-label={en ? "View" : "มุมมอง"} className="flex rounded-xl border border-line bg-panel p-1 text-sm">
          {(["card", "floor", "table"] as View[]).map((v) => (
            <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
              className={`min-h-9 rounded-lg px-3 ${v === "table" ? "hidden lg:block" : ""} ${view === v ? "bg-sage text-sage-ink" : "text-mute hover:bg-hover"}`}>
              {v === "card" ? (en ? "Cards" : "การ์ด") : v === "floor" ? (en ? "By floor" : "ตามชั้น") : en ? "Table" : "ตาราง"}
            </button>
          ))}
        </div>
      </div>

      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label={en ? "Filter" : "ตัวกรอง"}>
        {FILTERS.filter((f) => f === "all" || counts[f] > 0 || filter === f).map((f) => (
          <button key={f} type="button" onClick={() => setFilter(f)} aria-pressed={filter === f}
            className={`min-h-9 shrink-0 rounded-full border px-3 text-sm ${filter === f ? "border-sage bg-sage text-sage-ink" : "border-line bg-panel text-ink hover:bg-hover"}`}>
            {tx(FILTER_TEXT[f])} <span className="opacity-70">{counts[f]}</span>
          </button>
        ))}
      </div>

      {shown.length === 0 && <p className="card text-center text-mute">{en ? "No rooms match." : "ไม่พบห้องที่ตรงกับการค้นหา"}</p>}

      {(view === "card" || (view === "table" && shown.length > 0)) && (
        <div className={`grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 ${view === "table" ? "lg:hidden" : ""}`}>
          {shown.map((r) => card(r))}
        </div>
      )}

      {view === "floor" && floors.map((f) => (
        <section key={f} className="space-y-2">
          <h2 className="text-sm font-semibold text-mute">{en ? `Floor ${f}` : `ชั้น ${f}`} · {shown.filter((r) => r.floor === f).length} {en ? "rooms" : "ห้อง"}</h2>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
            {shown.filter((r) => r.floor === f).map((r) => card(r, true))}
          </div>
        </section>
      ))}

      {view === "table" && shown.length > 0 && (
        <div className="card hidden overflow-x-auto p-0 lg:block">
          <table className="w-full text-sm">
            <thead className="bg-soft text-left text-mute">
              <tr>
                <th className="px-3 py-2">{en ? "Room" : "ห้อง"}</th><th className="px-3 py-2">{en ? "Type" : "ประเภท"}</th>
                <th className="px-3 py-2">{en ? "Status" : "สถานะ"}</th><th className="px-3 py-2">{en ? "Tenant / guests" : "ผู้เช่า / แขก"}</th>
                <th className="px-3 py-2">{en ? "Meter" : "มิเตอร์"}</th>
                {money && <th className="px-3 py-2 text-right">{en ? "Owed" : "ค้างชำระ"}</th>}
                <th className="px-3 py-2"><span className="sr-only">{en ? "Shortcuts" : "ปุ่มลัด"}</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} className="border-t border-line">
                  <td className="px-3 py-2 font-semibold">{r.code}</td>
                  <td className="px-3 py-2">{r.kind === "monthly" ? (en ? "Monthly" : "รายเดือน") : r.kind === "daily" ? (en ? "Daily" : "รายวัน") : en ? "Storage" : "เก็บของ"}</td>
                  <td className="px-3 py-2">{badge(r.status)}</td>
                  <td className="max-w-56 truncate px-3 py-2">{sub(r)}</td>
                  <td className="px-3 py-2">{!r.meterRequired ? "–" : r.meterDone ? (en ? `Read${r.units !== null ? ` · ${r.units} units` : ""}` : `จดแล้ว${r.units !== null ? ` · ${r.units} หน่วย` : ""}`) : <span className="text-warn">{en ? "Not yet" : "ยังไม่จด"}</span>}</td>
                  {money && <td className="px-3 py-2 text-right">{r.owed > 0 ? baht(r.owed) : "–"}</td>}
                  <td className="px-3 py-2 text-right">
                    <div className="flex justify-end gap-1">
                      {actions(r, perms, month).slice(0, 3).map((a) => (
                        <Link key={a.href + a.th} href={a.href} title={tx(a)} aria-label={`${tx(a)} ${r.code}`} className="grid size-9 place-items-center rounded-lg text-sage hover:bg-sage2">
                          <Icon name={a.icon} className="size-4" />
                        </Link>
                      ))}
                      <button type="button" onClick={() => setOpen(r.id)} aria-label={`${en ? "More for room" : "เพิ่มเติม ห้อง"} ${r.code}`} className="grid size-9 place-items-center rounded-lg text-mute hover:bg-hover">
                        <Icon name="chevron" className="size-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {sel && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => setOpen(null)}>
          <div role="dialog" aria-modal="true" aria-labelledby="room-sheet-title" onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-3 rounded-t-2xl bg-panel p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl">
            <div className="flex items-center gap-2">
              <Icon name={KIND_ICON[sel.kind]} className="size-5 text-mute" />
              <h2 id="room-sheet-title" className="text-xl font-semibold">{en ? "Room" : "ห้อง"} {sel.code}</h2>
              <button type="button" onClick={() => setOpen(null)} className="btn ml-auto min-h-9 px-3 text-sm">{en ? "Close" : "ปิด"}</button>
            </div>
            <div className="flex flex-wrap items-center gap-2">{badge(sel.status)}<span className="text-sm text-mute">{sub(sel)}</span></div>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              {sel.meterRequired && <div className="rounded-xl bg-soft p-2"><dt className="text-xs text-mute">{en ? "Meter this month" : "มิเตอร์เดือนนี้"}</dt><dd className="font-semibold">{sel.meterDone ? (en ? "Read" : "จดแล้ว") : en ? "Not yet" : "ยังไม่จด"}{sel.units !== null ? ` · ${sel.units} ${en ? "units" : "หน่วย"}` : ""}</dd></div>}
              {money && sel.kind === "monthly" && sel.leaseId && <div className="rounded-xl bg-soft p-2"><dt className="text-xs text-mute">{en ? "Owed" : "ค้างชำระ"}</dt><dd className="font-semibold">{baht(sel.owed)}</dd></div>}
              {sel.leaseEnd && (perms.guests || money) && <div className="rounded-xl bg-soft p-2"><dt className="text-xs text-mute">{en ? "Lease ends" : "สัญญาสิ้นสุด"}</dt><dd className="font-semibold">{sel.leaseEnd}</dd></div>}
            </dl>
            <div className="grid grid-cols-2 gap-2">
              {actions(sel, perms, month).map((a) => (
                <Link key={a.href + a.th} href={a.href} className="btn justify-start gap-2 text-sm"><Icon name={a.icon} className="size-5" />{tx(a)}</Link>
              ))}
            </div>
            {actions(sel, perms, month).length === 0 && <p className="text-sm text-mute">{en ? "No shortcuts for your role." : "ไม่มีปุ่มลัดสำหรับสิทธิ์ของคุณ"}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

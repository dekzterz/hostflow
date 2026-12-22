import { cookies } from "next/headers";
import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { monthName, shiftMonth } from "@/lib/rent";
import { normalizeRound } from "@/lib/meter";
import { BOARD_STATE, boardState, daysUntil, type BoardState } from "@/lib/board";
import { cycleMonth, pickMonth } from "@/lib/cycle";

type Lease = {
  id: string; room_id: string; lease_no: string; status: string; start_date: string; end_date: string | null; move_out_date: string | null;
  monthly_rent: number; pending_fields: string[] | null;
  lease_occupants: { is_primary: boolean; guests: { full_name: string; phone: string | null } | null }[];
};
type Bill = { id: string; lease_id: string; status: string; total: number; paid: number; due_date: string | null };
type Line = { invoice_id: string; kind: string; quantity: number; amount: number };

const FILTERS: { key: string; th: string; en: string; dot?: string; match: (s: BoardState) => boolean }[] = [
  { key: "all", th: "ทั้งหมด", en: "All", match: () => true },
  { key: "unpaid", dot: "bg-warn", th: "รอชำระ", en: "Unpaid", match: (s) => s === "unpaid" || s === "partial" },
  { key: "slip", dot: "bg-sky", th: "สลิปรอตรวจ", en: "Slip to check", match: (s) => s === "slip" },
  { key: "late", dot: "bg-bad", th: "เลยกำหนด", en: "Late", match: (s) => s === "late" },
  { key: "paid", dot: "bg-ok", th: "จ่ายแล้ว", en: "Paid", match: (s) => s === "paid" },
  { key: "meter", dot: "bg-warn", th: "รอจดมิเตอร์", en: "Meter to read", match: (s) => s === "meter" },
  { key: "nobill", dot: "bg-mute", th: "รอออกบิล", en: "Bill not issued", match: (s) => s === "draft" || s === "nobill" },
  { key: "vacant", dot: "bg-line", th: "ว่าง / แจ้งออก", en: "Vacant / leaving", match: (s) => s === "vacant" || s === "notice" },
];

type SP = Record<string, string | string[] | undefined>;

/** ห้องพักและผู้เช่า (/monthly): every monthly room with its tenant and this month's bill state. Tap a room for everything about it. */
export async function RoomBoardView({ sp, base, top }: { sp: SP; base: string; top?: React.ReactNode }) {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "guests") && !can(prop, "finance_view"))
    return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลผู้เช่า", "You don't have permission to see tenants")}</p>;
  const money = can(prop, "finance_view");
  const people = can(prop, "guests");
  const today = todayInBangkok();
  // The billing round by default; ?month=YYYY-MM shows another month (bills and meters of that month).
  const current = await cycleMonth(supabase, prop.property_id, today);
  const month = pickMonth(sp.month, current);
  const filter = FILTERS.find((f) => f.key === sp.f) ?? FILTERS[0];
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 40) : "";
  // Card or table: the last choice is remembered (cookie + account), a link with ?view= wins.
  const saved = (await cookies()).get("hf-view")?.value;
  const view = sp.view === "table" || sp.view === "cards" ? sp.view : saved === "table" ? "table" : "cards";
  const floorQ = typeof sp.floor === "string" && /^\d{1,2}$/.test(sp.floor) ? Number(sp.floor) : null;
  const typeQ = typeof sp.type === "string" && /^[0-9a-f-]{36}$/.test(sp.type) ? sp.type : "";

  const [{ data: rooms }, { data: leases }, { data: bal }, { data: slips }, { data: roll }, { data: storage }, { data: bills }, { data: round }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode,monthly_rent,status,floor,room_type_id").eq("property_id", prop.property_id)
      .in("rental_mode", ["monthly", "flex"]).order("code"),
    supabase.from("leases").select("id,room_id,lease_no,status,start_date,end_date,move_out_date,monthly_rent,pending_fields,lease_occupants(is_primary,guests(full_name,phone))")
      .eq("property_id", prop.property_id).in("status", ["active", "notice"]),
    money ? supabase.from("invoice_balances").select("lease_id,balance,overdue").eq("property_id", prop.property_id).in("status", ["issued", "partial"]).not("lease_id", "is", null)
      : Promise.resolve({ data: [] as { lease_id: string; balance: number; overdue: boolean }[] }),
    money ? supabase.from("payment_slips").select("id,lease_id").eq("property_id", prop.property_id).eq("status", "pending") : Promise.resolve({ data: [] as { id: string; lease_id: string }[] }),
    money ? supabase.rpc("rent_roll", { p_property: prop.property_id }) : Promise.resolve({ data: null }),
    supabase.from("rooms").select("code").eq("property_id", prop.property_id).eq("rental_mode", "storage").order("code"),
    money ? supabase.from("invoices").select("id,lease_id,status,total,paid,due_date").eq("property_id", prop.property_id)
      .eq("kind", "monthly").eq("period_month", `${month}-01`).neq("status", "void")
      : Promise.resolve({ data: [] as Bill[] }),
    supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" }),
  ]);
  const billList = (bills ?? []) as Bill[];
  const { data: typeRows } = await supabase.from("room_types").select("id,name").eq("property_id", prop.property_id).order("name");
  const floors = [...new Set((rooms ?? []).map((r) => r.floor).filter((f): f is number => f != null))].sort((a, b) => a - b);
  const types = (typeRows ?? []).filter((x) => (rooms ?? []).some((r) => r.room_type_id === x.id));
  const { data: lineRows } = money && billList.length
    ? await supabase.from("invoice_lines").select("invoice_id,kind,quantity,amount").in("invoice_id", billList.map((b) => b.id)).in("kind", ["rent", "electric", "water"])
    : { data: [] as Line[] };

  const rr = roll as { monthly_rent_total: number; rentable: number } | null;
  const byRoom = new Map(((leases ?? []) as unknown as Lease[]).map((l) => [l.room_id, l]));
  const owed = new Map<string, { sum: number; late: boolean }>();
  for (const b of bal ?? []) {
    const o = owed.get(b.lease_id) ?? { sum: 0, late: false };
    owed.set(b.lease_id, { sum: o.sum + Number(b.balance), late: o.late || b.overdue });
  }
  const slipLeases = new Set((slips ?? []).map((s) => s.lease_id));
  const billByLease = new Map(billList.map((b) => [b.lease_id, b]));
  const linesByBill = new Map<string, Line[]>();
  for (const l of (lineRows ?? []) as Line[]) linesByBill.set(l.invoice_id, [...(linesByBill.get(l.invoice_id) ?? []), l]);
  const meterTodo = new Set<string>();
  if (round) for (const r of normalizeRound(round as Record<string, unknown>).rooms) if (r.required && r.state !== "done") meterTodo.add(r.room_id);

  const totalOwed = [...owed.values()].reduce((a, b) => a + b.sum, 0);
  const collected = billList.reduce((a, b) => a + Number(b.paid), 0);
  const active = (rooms ?? []).filter((r) => r.status === "active");
  const vacant = active.filter((r) => !byRoom.has(r.id)).length;
  const occupancy = active.length ? Math.round((byRoom.size / active.length) * 100) : 0;

  const rows = (rooms ?? []).map((r) => {
    const l = byRoom.get(r.id);
    const bill = l ? billByLease.get(l.id) : undefined;
    const o = l ? owed.get(l.id) : undefined;
    const state = boardState({
      active: r.status === "active", lease: !!l, notice: l?.status === "notice",
      bill: bill ? bill.status : null, late: !!o?.late, slip: !!l && slipLeases.has(l.id), meterTodo: meterTodo.has(r.id), money,
    });
    const primary = l?.lease_occupants.find((x) => x.is_primary)?.guests;
    const lines = bill ? linesByBill.get(bill.id) ?? [] : [];
    const part = (k: string) => lines.filter((x) => x.kind === k).reduce((a, x) => ({ q: a.q + Number(x.quantity), amt: a.amt + Number(x.amount) }), { q: 0, amt: 0 });
    return { r, l, bill, o, state, who: primary?.full_name, phone: primary?.phone ?? null, rent: part("rent"), elec: part("electric"), water: part("water") };
  });
  const meterLeft = rows.filter((x) => meterTodo.has(x.r.id)).length;
  const counts = new Map(FILTERS.map((f) => [f.key, rows.filter((x) => f.match(x.state)).length]));
  const shown = rows.filter((x) => filter.match(x.state) && (floorQ === null || x.r.floor === floorQ) && (!typeQ || x.r.room_type_id === typeQ) && (!q || x.r.code.toLowerCase().includes(q.toLowerCase()) || (x.who ?? "").toLowerCase().includes(q.toLowerCase())));
  const expiring = rows.filter((x) => x.l?.end_date && x.l.status === "active" && daysUntil(today, x.l.end_date) <= 30)
    .sort((a, b) => (a.l!.end_date! < b.l!.end_date! ? -1 : 1));
  const href = (p: Record<string, string>) => {
    const u = new URLSearchParams({ ...(filter.key !== "all" ? { f: filter.key } : {}), ...(q ? { q } : {}), ...(view === "table" ? { view } : {}),
      ...(floorQ !== null ? { floor: String(floorQ) } : {}), ...(typeQ ? { type: typeQ } : {}), ...(month !== current ? { month } : {}), ...p });
    for (const [k, v] of [...u.entries()]) if (!v) u.delete(k);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };

  const paidRooms = rows.filter((x) => x.state === "paid").length;
  const amount = (n: number) => `฿${Number.isInteger(n) ? n.toLocaleString("en-US") : fmtMoney(n)}`;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">{t("ผังห้องพักและจัดการบิล", "Room board and bills")}</h1>
          <p className="text-sm text-mute">{t("ดูบิลและมิเตอร์ทีละเดือน", "Bills and meters, one month at a time")}</p>
        </div>
        {can(prop, "settings") && <Link href="/monthly/settings" className="btn min-h-9 shrink-0 text-sm"><Icon name="settings" className="inline size-[1.1em] align-[-0.15em]" /> {t("ตั้งค่าบิล", "Billing settings")}</Link>}
      </div>
      <Notice sp={sp} lang={lang} />
      <nav className="flex items-center justify-between gap-1 rounded-xl bg-soft p-1" data-board-month={month}>
        <Link href={href({ month: shiftMonth(month, -1) })} prefetch={false} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-panel" aria-label={t("เดือนก่อน", "Previous month")} data-month-prev>‹</Link>
        <div className="text-center">
          <span className="font-semibold">{t("รอบบิล", "Billing round")} {monthName(month, lang)}</span>
          {month !== current && <Link href={href({ month: "" })} prefetch={false} className="block text-xs text-sage underline" data-month-now>{t(`กลับเดือนปัจจุบัน (${monthName(current, lang)})`, `Back to this round (${monthName(current, lang)})`)}</Link>}
        </div>
        <Link href={href({ month: shiftMonth(month, 1) })} prefetch={false} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-panel" aria-label={t("เดือนถัดไป", "Next month")} data-month-next>›</Link>
      </nav>
      {month !== current && <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn" data-month-note>{t("กำลังดูเดือนอื่น: บิลและมิเตอร์เป็นของเดือนนี้ ส่วนชื่อผู้เช่าและยอดค้างรวมเป็นข้อมูลปัจจุบัน", "Another month: bills and meters are for this month; tenant names and total owed are as of today.")}</p>}
      {top}

      {expiring.length > 0 && (
        <details open className="rounded-2xl border border-bad/25 bg-bad-bg/50 p-3 shadow-sm" data-expiring={expiring.length}>
          <summary className="flex cursor-pointer list-none items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-bad text-white"><Icon name="calendar" className="size-5" /></span>
            <span className="min-w-0 flex-1">
              <b className="block text-bad">{t("สัญญาเช่าใกล้หมด (ภายใน 30 วัน)", "Leases ending within 30 days")}</b>
              <span className="block text-xs text-mute">{t("แตะห้องเพื่อดูสัญญา หรือกดพับเก็บไว้ก่อนได้", "Tap a room to see its lease, or fold this away")}</span>
            </span>
            <span className="shrink-0 rounded-full bg-bad px-3 py-1 text-sm font-semibold text-white">{t(`${expiring.length} ห้อง`, `${expiring.length} rooms`)}</span>
          </summary>
          <ul className="mt-3 space-y-2">
            {expiring.map((x) => {
              const d = daysUntil(today, x.l!.end_date!);
              return (
                <li key={x.r.id} className="flex items-center justify-between gap-2 rounded-xl border border-bad/15 bg-panel px-3 py-2.5 text-sm">
                  <span className="min-w-0">
                    <b className="block truncate">{t("ห้อง", "Room")} {x.r.code}{people && x.who ? ` · ${x.who}` : ""}</b>
                    <span className="block text-xs font-medium text-bad">
                      {d < 0 ? t(`ครบสัญญาแล้ว ${-d} วัน`, `Ended ${-d} days ago`) : d === 0 ? t("ครบสัญญาวันนี้", "Ends today") : t(`ครบสัญญา ${fmtDate(x.l!.end_date!, lang, { dateStyle: "medium" })} (อีก ${d} วัน)`, `Ends ${fmtDate(x.l!.end_date!, lang, { dateStyle: "medium" })} (${d} days)`)}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-1.5">
                    {people && x.phone && <a href={`tel:${x.phone.replace(/[^\d+]/g, "")}`} className="inline-flex min-h-9 items-center gap-1 rounded-full border border-ok/40 bg-ok-bg px-3 text-xs font-semibold text-ok"><Icon name="phone" className="size-4" />{t("โทร", "Call")}</a>}
                    <Link href={`/monthly/lease/${x.l!.id}`} className="inline-flex min-h-9 items-center rounded-full bg-bad px-3 text-xs font-semibold text-white">{t("ดูสัญญา", "Lease")}</Link>
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" data-summary>
        <Stat k="rooms" label={t("ห้องทั้งหมด", "Rooms")} value={String(active.length)} sub={t(`ว่าง ${vacant} ห้อง`, `${vacant} vacant`)} />
        <Stat k="occupancy" label={t("มีผู้เช่า", "Occupied")} value={String(byRoom.size)} sub={t(`เข้าพัก ${occupancy}%`, `${occupancy}% let`)} />
        {money && <Stat k="rent" label={t("ค่าเช่ารวม/เดือน", "Rent / month")} value={amount(rr?.monthly_rent_total ?? 0)} sub={t(`${rr?.rentable ?? 0} ห้องให้เช่า`, `${rr?.rentable ?? 0} rentable`)} />}
        {money && <Stat k="collected" tone="ok" label={t("ชำระแล้ว", "Paid")} value={amount(collected)} sub={t(`${paidRooms} ห้อง`, `${paidRooms} rooms`)} />}
        {money && <Stat k="owed" tone={totalOwed > 0 ? "bad" : undefined} label={t("รอชำระ / ค้างชำระ", "Unpaid / overdue")} value={amount(totalOwed)}
          sub={t(`เลยกำหนด ${counts.get("late") ?? 0} · สลิปรอตรวจ ${(slips ?? []).length}`, `${counts.get("late") ?? 0} late · ${(slips ?? []).length} slips`)} />}
        <Stat k="meter" tone={meterLeft ? "warn" : undefined} label={t("ยังไม่จดมิเตอร์", "Meters not read")} value={t(`${meterLeft} ห้อง`, `${meterLeft}`)} href={`/monthly/meters/sheet?month=${month}`} sub={t("เปิดตารางจดมิเตอร์ ›", "Open meter sheet ›")} />
      </div>

      <Link href={`/monthly/rent?month=${month}`} className="flex min-h-12 items-center justify-between gap-2 rounded-2xl border border-line bg-panel px-4 text-sm font-semibold" data-rent-link>
        <span className="flex items-center gap-2"><Icon name="bill" className="size-5 text-sage" />{t("จดมิเตอร์ ออกบิล พิมพ์ใบแจ้ง รับเงิน", "Meters, bills, printing, payments")}</span>
        <span className="text-sage">{t("จัดการค่าเช่าประจำเดือน ›", "Monthly rent ›")}</span>
      </Link>

      {(rr || (storage ?? []).length > 0) && (
        <p className="text-xs text-mute">
          {rr && t(`ค่าเช่าต่อเดือนปัจจุบัน ฿${fmtMoney(rr.monthly_rent_total)} จากห้องให้เช่า ${rr.rentable} ห้อง`, `Current rent ฿${fmtMoney(rr.monthly_rent_total)}/month from ${rr.rentable} rentable rooms`)}
          {rr && (storage ?? []).length > 0 && " · "}
          {(storage ?? []).length > 0 && t(`ห้องเก็บของ ${(storage ?? []).map((r) => r.code).join(", ")} (ไม่ออกบิล ไม่นับเป็นห้องว่างหรือรายได้)`, `Storage ${(storage ?? []).map((r) => r.code).join(", ")} (not billed, not counted as vacant or income)`)}
        </p>
      )}

      <nav aria-label={t("กรองตามสถานะ", "Filter by status")} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 text-sm">
        {FILTERS.filter((f) => money || ["all", "meter", "vacant"].includes(f.key)).map((f) => (
          <Link key={f.key} href={href({ f: f.key === "all" ? "" : f.key })} data-filter={f.key}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 font-medium ${f.key === filter.key ? "border-ink bg-ink text-bg" : "border-line bg-panel"}`}>
            {f.dot && <span aria-hidden className={`size-2.5 rounded-full ${f.dot}`} />}{t(f.th, f.en)} <span className="opacity-70">{counts.get(f.key)}</span>
          </Link>
        ))}
      </nav>
      <form action={base} className="flex flex-wrap gap-2">
        {filter.key !== "all" && <input type="hidden" name="f" value={filter.key} />}
        {view === "table" && <input type="hidden" name="view" value="table" />}
        {floors.length > 1 && (
          <select name="floor" defaultValue={floorQ ?? ""} className="field w-auto rounded-2xl" aria-label={t("ชั้น", "Floor")}>
            <option value="">{t("ทุกชั้น", "All floors")}</option>
            {floors.map((f) => <option key={f} value={f}>{t(`ชั้น ${f}`, `Floor ${f}`)}</option>)}
          </select>
        )}
        {types.length > 1 && (
          <select name="type" defaultValue={typeQ} className="field w-auto rounded-2xl" aria-label={t("ประเภทห้อง", "Room type")}>
            <option value="">{t("ทุกประเภท", "All types")}</option>
            {types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
        <input name="q" defaultValue={q} className="field min-w-0 flex-1 rounded-2xl" placeholder={t("ค้นหาเลขห้อง หรือชื่อผู้เช่า", "Search room or tenant")} aria-label={t("ค้นหา", "Search")} />
        <button className="btn rounded-2xl"><Icon name="search" className="size-5" /><span className="sr-only">{t("ค้นหา", "Search")}</span></button>
        {(q || floorQ !== null || typeQ) && <Link href={href({ q: "", floor: "", type: "" })} className="btn rounded-2xl">{t("ล้าง", "Clear")}</Link>}
        <span className="flex overflow-hidden rounded-2xl border border-line" data-view-toggle>
          <Link href={`/prefs/view?v=cards&next=${encodeURIComponent(href({ view: "cards" }))}`} prefetch={false} data-view="cards" className={`px-3 py-2 text-sm ${view === "cards" ? "bg-ink text-bg" : ""}`}>{t("การ์ด", "Cards")}</Link>
          <Link href={`/prefs/view?v=table&next=${encodeURIComponent(href({ view: "table" }))}`} prefetch={false} data-view="table" className={`px-3 py-2 text-sm ${view === "table" ? "bg-ink text-bg" : ""}`}>{t("ตาราง", "Table")}</Link>
        </span>
      </form>

      {view === "table" ? (
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="bg-soft text-left text-xs text-mute">
              <tr><th className="p-2">{t("ห้อง", "Room")}</th><th className="p-2">{t("ผู้เช่า", "Tenant")}</th><th className="p-2">{t("สถานะ", "Status")}</th>
                {money && <><th className="p-2 text-right">{t("ค่าห้อง", "Rent")}</th><th className="p-2 text-right">{t("ไฟ", "Electric")}</th><th className="p-2 text-right">{t("น้ำ", "Water")}</th><th className="p-2 text-right">{t("ค้าง", "Owed")}</th></>}
                <th className="p-2" /></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((x) => (
                <tr key={x.r.id} data-room={x.r.code} data-state={x.state}>
                  <td className="p-2 font-semibold">{x.r.code}</td>
                  <td className="p-2">{x.l ? (people ? x.who ?? "-" : t("(ซ่อนชื่อ)", "(hidden)")) : <span className="text-mute">-</span>}</td>
                  <td className="p-2"><StateBadge s={x.state} lang={lang} /></td>
                  {money && <>
                    <td className="p-2 text-right">{x.bill ? amount(x.rent.amt) : "-"}</td>
                    <td className="p-2 text-right">{x.bill && x.elec.amt ? `${x.elec.q}u ${amount(x.elec.amt)}` : "-"}</td>
                    <td className="p-2 text-right">{x.bill && x.water.amt ? amount(x.water.amt) : "-"}</td>
                    <td className={`p-2 text-right font-semibold ${x.o?.late ? "text-bad" : ""}`}>{x.o?.sum ? amount(x.o.sum) : "-"}</td>
                  </>}
                  <td className="p-2 text-right"><Link className="text-sage underline" href={x.l ? `/monthly/lease/${x.l.id}` : `/monthly/new?room=${x.r.id}`}>{x.l ? t("เปิด", "Open") : t("เพิ่มผู้เช่า", "Add")}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((x) => {
            const due = x.o?.sum || (x.bill ? Number(x.bill.total) : x.l ? Number(x.l.monthly_rent) : Number(x.r.monthly_rent ?? 0));
            return (
              <li key={x.r.id} className={`space-y-3 rounded-2xl border-2 bg-panel p-4 shadow-sm ${BOARD_STATE[x.state][3]}`} data-room={x.r.code} data-state={x.state}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2"><b className="text-xl">{t("ห้อง", "Room")} {x.r.code}</b><StateBadge s={x.state} lang={lang} /></div>
                    <div className="mt-0.5 truncate text-sm text-mute">
                      {x.l ? (people ? x.who ?? "-" : t("(ซ่อนชื่อ)", "(name hidden)")) : x.r.status !== "active" ? t("ปิดใช้งาน", "Inactive") : t("ยังไม่มีผู้เช่า", "No tenant yet")}
                      {x.l?.status === "notice" && x.l.move_out_date ? ` · ${t("ย้ายออก", "out")} ${fmtDate(x.l.move_out_date, lang)}` : ""}
                    </div>
                  </div>
                  {money && (
                    <div className="shrink-0 text-right">
                      <div className="text-xs text-mute">{x.o?.sum ? t("ยอดค้างชำระ:", "Owed:") : x.bill ? t("ยอดบิล:", "Bill:") : t("ค่าเช่า/เดือน:", "Rent/mo:")}</div>
                      <div className={`text-2xl font-bold tabular-nums ${x.o?.late ? "text-bad" : !x.l ? "text-mute/60" : ""}`}>{amount(due)}</div>
                    </div>
                  )}
                </div>
                {money && (
                  <div className="flex items-center justify-between gap-2 rounded-xl bg-soft px-3 py-2 text-xs text-mute">
                    <span>{t("ค่าห้อง", "Rent")} <b className="text-ink">{amount(x.bill ? x.rent.amt : Number(x.l?.monthly_rent ?? x.r.monthly_rent ?? 0))}</b></span>
                    <span>{t("ไฟ", "Elec")} {x.elec.q}u <b className="text-ink">{amount(x.elec.amt)}</b></span>
                    <span>{t("น้ำ", "Water")} <b className="text-ink">{amount(x.water.amt)}</b></span>
                    {x.bill && <span>{t("รวม", "Total")} <b className="text-ink">{amount(Number(x.bill.total))}</b></span>}
                  </div>
                )}
                <div className="grid grid-cols-3 gap-2 text-sm font-semibold">
                  {x.l ? <Link href={`/monthly/lease/${x.l.id}`} className="grid min-h-11 place-items-center rounded-xl bg-soft px-1 text-center">{t("ข้อมูล/สัญญา", "Lease")}</Link>
                    : <Link href={`/monthly/new?room=${x.r.id}`} className="grid min-h-11 place-items-center rounded-xl bg-soft px-1 text-center">{t("เพิ่มผู้เช่า", "Add tenant")}</Link>}
                  <Link href={`/monthly/meters/round/${x.r.id}?month=${month}`} className={`flex min-h-11 items-center justify-center gap-1 rounded-xl border px-1 text-center ${x.state === "meter" ? "border-warn bg-warn-bg text-warn" : "border-ok/40 bg-ok-bg text-ok"}`}><Icon name="bolt" className="size-4 shrink-0" />{t("จดมิเตอร์", "Meter")}</Link>
                  {money && x.bill ? <Link href={`/monthly/bill/${x.bill.id}`} className="flex min-h-11 items-center justify-center gap-1 rounded-xl bg-ink px-1 text-center text-bg"><Icon name="bill" className="size-4 shrink-0" />{x.state === "paid" ? t("ใบเสร็จ", "Receipt") : t("บิล & QR", "Bill & QR")}</Link>
                    : <span className="grid min-h-11 place-items-center rounded-xl bg-soft px-1 text-center text-mute" aria-disabled="true">{t("ยังไม่มีบิล", "No bill yet")}</span>}
                </div>
                {(x.l || x.bill) && (
                  <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line pt-2 text-xs" data-shortcuts>
                    {money && x.bill && x.bill.status !== "draft" && <Link href={`/doc/invoice/${x.bill.id}`} className="link inline-flex min-h-9 items-center gap-1"><Icon name="printer" className="size-4" />{t("พิมพ์ใบแจ้ง", "Print bill")}</Link>}
                    {can(prop, "finance_edit") && x.l && x.o?.sum ? <Link href={`/monthly/lease/${x.l.id}#pay`} className="link inline-flex min-h-9 items-center gap-1"><Icon name="wallet" className="size-4" />{t("บันทึกรับเงิน", "Record payment")}</Link> : null}
                    {can(prop, "contracts") && <Link href={`/monthly/documents?q=${encodeURIComponent(x.r.code)}`} className="link inline-flex min-h-9 items-center gap-1"><Icon name="file" className="size-4" />{t("สัญญา", "Contract")}</Link>}
                    {prop.role === "owner" && <Link href={`/monthly/history?room=${encodeURIComponent(x.r.code)}`} className="link inline-flex min-h-9 items-center gap-1"><Icon name="history" className="size-4" />{t("ประวัติ", "History")}</Link>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {shown.length === 0 && (rooms ?? []).length > 0 && <p className="card text-sm text-mute">{t("ไม่มีห้องที่ตรงกับตัวกรอง", "No rooms match this filter")}</p>}
      {(rooms ?? []).length === 0 && (
        <p className="card text-sm text-mute">
          {t("ยังไม่มีห้องรายเดือน ไปที่ ตั้งค่าบิล เพื่อเปลี่ยนประเภทห้อง หรือ นำเข้าข้อมูล จากระบบเดิม", "No monthly rooms yet. Change room types in Billing settings, or import from the old system.")}
        </p>
      )}
    </div>
  );
}

function Stat({ k, label, value, sub, tone, href }: { k: string; label: string; value: string; sub?: string; tone?: "ok" | "bad" | "warn"; href?: string }) {
  const color = tone === "ok" ? "text-ok" : tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "";
  const body = (
    <>
      <div className="text-xs text-mute">{label}</div>
      <div className={`mt-1 text-2xl font-bold tabular-nums ${color}`}>{value}</div>
      {sub && <div className="mt-0.5 truncate text-xs text-mute">{sub}</div>}
    </>
  );
  const cls = "block min-w-0 rounded-2xl border border-line bg-panel p-3 shadow-sm";
  return href ? <Link href={href} className={`${cls} card`} data-stat={k}>{body}</Link> : <div className={cls} data-stat={k}>{body}</div>;
}

function StateBadge({ s, lang }: { s: BoardState; lang: string }) {
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${BOARD_STATE[s][2]}`}><span aria-hidden className="size-2 rounded-full bg-current" />{lang === "en" ? BOARD_STATE[s][1] : BOARD_STATE[s][0]}</span>;
}


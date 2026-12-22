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
  const view = sp.view === "table" || sp.view === "cards" || sp.view === "floor" ? sp.view : saved === "table" || saved === "floor" ? saved : "cards";
  // Which rooms: all, monthly, daily (Airbnb) or storage.
  const KINDS = ["all", "monthly", "daily", "storage"] as const;
  const kind = (KINDS as readonly string[]).includes(String(sp.k)) ? (sp.k as (typeof KINDS)[number]) : "all";
  const floorQ = typeof sp.floor === "string" && /^\d{1,2}$/.test(sp.floor) ? Number(sp.floor) : null;
  const typeQ = typeof sp.type === "string" && /^[0-9a-f-]{36}$/.test(sp.type) ? sp.type : "";

  const [{ data: rooms }, { data: leases }, { data: bal }, { data: slips }, { data: roll }, { data: storage }, { data: bills }, { data: round }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode,monthly_rent,status,floor,room_type_id").eq("property_id", prop.property_id).order("code"),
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
  // Daily (Airbnb) rooms: who is in, arriving or leaving today.
  const { data: stays } = await supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: today, p_to: today });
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

  type Stay = { room_code: string; check_in_date: string; check_out_date: string; guests_count: number; status: string };
  const stayByRoom = new Map<string, Stay[]>();
  for (const x of ((stays ?? []) as Stay[]).filter((x) => x.status !== "cancelled")) stayByRoom.set(x.room_code, [...(stayByRoom.get(x.room_code) ?? []), x]);
  const kindOf = (mode: string) => (mode === "daily" ? "daily" : mode === "storage" ? "storage" : "monthly") as "monthly" | "daily" | "storage";

  const monthlyRooms = (rooms ?? []).filter((r) => kindOf(r.rental_mode) === "monthly");
  const totalOwed = [...owed.values()].reduce((a, b) => a + b.sum, 0);
  const collected = billList.filter((b) => b.status !== "draft").reduce((a, b) => a + Number(b.paid), 0);
  const billedTotal = billList.filter((b) => b.status !== "draft").reduce((a, b) => a + Number(b.total), 0);
  const issuedN = billList.filter((b) => b.status !== "draft").length;
  const active = monthlyRooms.filter((r) => r.status === "active");
  const vacant = active.filter((r) => !byRoom.has(r.id)).length;

  const rows = (rooms ?? []).map((r) => {
    const k = kindOf(r.rental_mode);
    const l = k === "monthly" ? byRoom.get(r.id) : undefined;
    const bill = l ? billByLease.get(l.id) : undefined;
    const o = l ? owed.get(l.id) : undefined;
    const state = boardState({
      active: r.status === "active", lease: !!l, notice: l?.status === "notice",
      bill: bill ? bill.status : null, late: !!o?.late, slip: !!l && slipLeases.has(l.id), meterTodo: meterTodo.has(r.id), money,
    });
    const primary = l?.lease_occupants.find((x) => x.is_primary)?.guests;
    const lines = bill ? linesByBill.get(bill.id) ?? [] : [];
    const part = (kk: string) => lines.filter((x) => x.kind === kk).reduce((a, x) => ({ q: a.q + Number(x.quantity), amt: a.amt + Number(x.amount) }), { q: 0, amt: 0 });
    const st = stayByRoom.get(r.code) ?? [];
    const day = k !== "daily" ? null
      : st.find((x) => x.check_in_date === today) ? "arrive" : st.find((x) => x.check_out_date === today) ? "depart" : st.length ? "inhouse" : "free";
    return { r, k, l, bill, o, state, day, guests: st.reduce((a, x) => Math.max(a, Number(x.guests_count)), 0),
      who: primary?.full_name, phone: primary?.phone ?? null, rent: part("rent"), elec: part("electric"), water: part("water") };
  });
  type Row = (typeof rows)[number];
  const meterLeft = rows.filter((x) => meterTodo.has(x.r.id)).length;
  const monthlyRows = rows.filter((x) => x.k === "monthly");
  const counts = new Map(FILTERS.map((f) => [f.key, monthlyRows.filter((x) => f.match(x.state)).length]));
  const kindCount = { all: rows.length, monthly: monthlyRows.length, daily: rows.filter((x) => x.k === "daily").length, storage: rows.filter((x) => x.k === "storage").length };
  const shown = rows.filter((x) => (kind === "all" || x.k === kind) && (filter.key === "all" || (x.k === "monthly" && filter.match(x.state)))
    && (floorQ === null || x.r.floor === floorQ) && (!typeQ || x.r.room_type_id === typeQ)
    && (!q || x.r.code.toLowerCase().includes(q.toLowerCase()) || (x.who ?? "").toLowerCase().includes(q.toLowerCase())));
  const expiring = monthlyRows.filter((x) => x.l?.end_date && x.l.status === "active" && daysUntil(today, x.l.end_date) <= 30)
    .sort((a, b) => (a.l!.end_date! < b.l!.end_date! ? -1 : 1));
  const href = (p: Record<string, string>) => {
    const u = new URLSearchParams({ ...(kind !== "all" ? { k: kind } : {}), ...(filter.key !== "all" ? { f: filter.key } : {}), ...(q ? { q } : {}), ...(view !== "cards" ? { view } : {}),
      ...(floorQ !== null ? { floor: String(floorQ) } : {}), ...(typeQ ? { type: typeQ } : {}), ...(month !== current ? { month } : {}), ...p });
    for (const [k, v] of [...u.entries()]) if (!v) u.delete(k);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };

  const paidRooms = monthlyRows.filter((x) => x.state === "paid").length;
  const amount = (n: number) => `฿${Number.isInteger(n) ? n.toLocaleString("en-US") : fmtMoney(n)}`;
  const DAY: Record<string, [string, string, string]> = {
    arrive: ["เข้าพักวันนี้", "Arriving today", "bg-sage2 text-sage"], depart: ["ออกวันนี้", "Leaving today", "bg-warn-bg text-warn"],
    inhouse: ["มีแขกพัก", "Guest staying", "bg-ok-bg text-ok"], free: ["ว่างวันนี้", "Free today", "bg-soft text-mute"],
  };
  const pill = (txt: string, cls: string) => <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${cls}`}><span aria-hidden className="size-2 rounded-full bg-current" />{txt}</span>;
  const tab = (on: boolean) => `inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-sm font-medium ${on ? "border-sage bg-sage text-sage-ink" : "border-line bg-panel hover:border-sage"}`;
  const nameOf = (x: Row) => (x.l ? (people ? x.who ?? "-" : t("(ซ่อนชื่อ)", "(name hidden)")) : null);

  const card = (x: Row) => {
    if (x.k !== "monthly") {
      return (
        <li key={x.r.id} className="flex flex-col gap-3 rounded-2xl border border-line bg-panel p-4 shadow-sm" data-room={x.r.code} data-kind={x.k} data-state={x.day ?? "storage"}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2"><b className="text-xl">{t("ห้อง", "Room")} {x.r.code}</b>
                {x.k === "daily" ? pill(t(DAY[x.day!][0], DAY[x.day!][1]), DAY[x.day!][2]) : pill(t("ห้องเก็บของ", "Storage"), "bg-soft text-mute")}</div>
              <div className="mt-0.5 text-sm text-mute">{x.k === "daily" ? `Airbnb · ${x.guests ? t(`${x.guests} คน`, `${x.guests} guest(s)`) : t("ไม่มีแขกวันนี้", "No guest today")}` : t("ไม่ให้เช่า ไม่ออกบิล", "Not rented, not billed")}</div>
            </div>
            <Icon name={x.k === "daily" ? "bed" : "box"} className="size-6 shrink-0 text-mute" />
          </div>
          <div className="mt-auto grid grid-cols-2 gap-2 text-sm font-semibold">
            {x.k === "daily" ? <Link href="/calendar" className="btn min-h-11 px-2">{t("ปฏิทิน", "Calendar")}</Link> : <span />}
            <Link href={`/monthly/meters/round/${x.r.id}?month=${month}`} className={`btn min-h-11 px-2 ${meterTodo.has(x.r.id) ? "border-warn text-warn" : ""}`}><Icon name="bolt" className="size-4" />{meterTodo.has(x.r.id) ? t("จดมิเตอร์", "Read meter") : t("จดแล้ว", "Meter read")}</Link>
          </div>
        </li>
      );
    }
    // Monthly room: the label says which amount it is (rent in the lease, this month's bill, or what is still owed).
    const label = x.o?.sum ? t("ค้างชำระ", "Owed") : x.bill && x.bill.status !== "draft" ? t("ยอดบิลเดือนนี้", "This month's bill") : x.l ? t("ค่าเช่าตามสัญญา", "Rent in lease") : t("ค่าเช่า/เดือน", "Rent / month");
    const value = x.o?.sum ? x.o.sum : x.bill && x.bill.status !== "draft" ? Number(x.bill.total) : Number(x.l?.monthly_rent ?? x.r.monthly_rent ?? 0);
    return (
      <li key={x.r.id} className={`flex flex-col gap-3 rounded-2xl border-2 bg-panel p-4 shadow-sm ${BOARD_STATE[x.state][3]}`} data-room={x.r.code} data-kind="monthly" data-state={x.state}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><b className="text-xl">{t("ห้อง", "Room")} {x.r.code}</b><StateBadge s={x.state} lang={lang} /></div>
            <div className="mt-0.5 text-sm text-mute">
              {nameOf(x) ?? (x.r.status !== "active" ? t("ปิดใช้งาน", "Inactive") : t("ยังไม่มีผู้เช่า", "No tenant yet"))}
              {x.l?.status === "notice" && x.l.move_out_date ? ` · ${t("ย้ายออก", "out")} ${fmtDate(x.l.move_out_date, lang)}` : ""}
            </div>
          </div>
          {money && (value > 0 || x.l) && (
            <div className="shrink-0 text-right">
              <div className="text-xs text-mute">{label}</div>
              <div className={`text-xl font-bold tabular-nums ${x.o?.late ? "text-bad" : ""}`}>{amount(value)}</div>
            </div>
          )}
        </div>
        {money && x.bill && x.bill.status !== "draft" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-soft px-3 py-2 text-xs text-mute">
            <span>{t("ค่าห้อง", "Rent")} <b className="text-ink">{amount(x.rent.amt)}</b></span>
            <span>{t("ไฟ", "Elec")} {x.elec.q} {t("หน่วย", "u")} <b className="text-ink">{amount(x.elec.amt)}</b></span>
            <span>{t("น้ำ", "Water")} <b className="text-ink">{amount(x.water.amt)}</b></span>
            <span>{t("จ่ายแล้ว", "Paid")} <b className="text-ink">{amount(Number(x.bill.paid))}</b></span>
          </div>
        )}
        <div className="mt-auto grid grid-cols-3 gap-2 text-sm font-semibold">
          {x.l ? <Link href={`/monthly/lease/${x.l.id}`} className="btn min-h-11 px-1">{t("ผู้เช่า/สัญญา", "Lease")}</Link>
            : <Link href={`/monthly/new?room=${x.r.id}`} className="btn min-h-11 px-1">{t("เพิ่มผู้เช่า", "Add tenant")}</Link>}
          <Link href={`/monthly/meters/round/${x.r.id}?month=${month}`} className={`btn min-h-11 px-1 ${x.state === "meter" ? "border-warn text-warn" : ""}`}><Icon name="bolt" className="size-4 shrink-0" />{t("มิเตอร์", "Meter")}</Link>
          {money && x.bill ? <Link href={`/monthly/bill/${x.bill.id}`} className="btn-primary min-h-11 px-1"><Icon name="bill" className="size-4 shrink-0" />{x.state === "paid" ? t("ใบเสร็จ", "Receipt") : x.bill.status === "draft" ? t("บิลร่าง", "Draft") : t("บิล", "Bill")}</Link>
            : <span className="grid min-h-11 place-items-center rounded-xl bg-soft px-1 text-center text-xs font-medium text-mute">{x.l ? t("ยังไม่มีบิล", "No bill yet") : "—"}</span>}
        </div>
        {can(prop, "finance_edit") && x.l && x.o?.sum ? <Link href={`/monthly/lease/${x.l.id}#pay`} className="link inline-flex items-center gap-1 text-sm"><Icon name="wallet" className="size-4" />{t("บันทึกรับเงิน", "Record payment")} ›</Link> : null}
      </li>
    );
  };
  const grid = "grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,19rem),1fr))]";
  const floorGroups = [...new Set(shown.map((x) => x.r.floor ?? 0))].sort((a, b) => a - b);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">{t("ผังห้องพัก", "Room board")}</h1>
          <p className="text-sm text-mute">{t("ทุกห้อง ผู้เช่า และบิลของเดือนที่เลือก", "Every room, tenant and the chosen month's bill")}</p>
        </div>
        <span className="flex gap-2">
          <Link href={`/monthly/rent?month=${month}`} className="btn-primary min-h-10 text-sm" data-rent-link><Icon name="bill" className="size-4" />{t("ค่าเช่าประจำเดือน", "Monthly rent")}</Link>
          {can(prop, "settings") && <Link href="/monthly/settings" className="icon-btn" aria-label={t("ตั้งค่าบิล", "Billing settings")} title={t("ตั้งค่าบิล", "Billing settings")}><Icon name="settings" className="size-5" /></Link>}
        </span>
      </div>
      <Notice sp={sp} lang={lang} />
      <nav className="flex items-center justify-between gap-1 rounded-2xl border border-line bg-panel p-1" data-board-month={month}>
        <Link href={href({ month: shiftMonth(month, -1) })} prefetch={false} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-hover" aria-label={t("เดือนก่อน", "Previous month")} data-month-prev>‹</Link>
        <div className="text-center">
          <span className="font-semibold">{t("รอบบิล", "Billing round")} {monthName(month, lang)}</span>
          {month !== current && <Link href={href({ month: "" })} prefetch={false} className="block text-xs text-sage underline" data-month-now>{t(`กลับเดือนปัจจุบัน (${monthName(current, lang)})`, `Back to this round (${monthName(current, lang)})`)}</Link>}
        </div>
        <Link href={href({ month: shiftMonth(month, 1) })} prefetch={false} className="grid size-11 place-items-center rounded-xl text-xl hover:bg-hover" aria-label={t("เดือนถัดไป", "Next month")} data-month-next>›</Link>
      </nav>
      {month !== current && <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn" data-month-note>{t("กำลังดูเดือนอื่น: บิลและมิเตอร์เป็นของเดือนนี้ ส่วนชื่อผู้เช่าและยอดค้างรวมเป็นข้อมูลปัจจุบัน", "Another month: bills and meters are for this month; tenant names and total owed are as of today.")}</p>}
      {top}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" data-summary>
        <Stat k="rooms" label={t("ห้องรายเดือน", "Monthly rooms")} value={String(active.length)} sub={t(`มีผู้เช่า ${byRoom.size} · ว่าง ${vacant}`, `${byRoom.size} let · ${vacant} vacant`)} />
        {money && <Stat k="rent" label={t("ค่าเช่าตามสัญญา/เดือน", "Rent in leases / month")} value={amount(rr?.monthly_rent_total ?? 0)} sub={t("ยังไม่รวมค่าน้ำไฟ", "Before water and electricity")} />}
        {money && <Stat k="billed" label={t("ยอดบิลเดือนนี้", "This month's bills")} value={issuedN ? amount(billedTotal) : t("ยังไม่ออก", "Not issued")} muted={!issuedN} sub={issuedN ? t(`${issuedN} ใบ`, `${issuedN} bills`) : t("ออกบิลวันที่ 25", "Bills go out on the 25th")} />}
        {money && <Stat k="collected" tone={issuedN ? "ok" : undefined} label={t("รับชำระแล้ว", "Paid")} value={issuedN ? amount(collected) : "—"} muted={!issuedN} sub={t(`จ่ายครบ ${paidRooms} ห้อง`, `${paidRooms} paid in full`)} />}
        {money && <Stat k="owed" tone={totalOwed > 0 ? ((counts.get("late") ?? 0) > 0 ? "bad" : "warn") : undefined} label={t("ค้างชำระทั้งหมด", "Owed in total")} value={amount(totalOwed)}
          sub={t(`เกินกำหนด ${counts.get("late") ?? 0} ห้อง · สลิปรอตรวจ ${(slips ?? []).length}`, `${counts.get("late") ?? 0} late · ${(slips ?? []).length} slips`)} />}
        <Stat k="meter" tone={meterLeft ? "warn" : undefined} label={t("ยังไม่จดมิเตอร์", "Meters not read")} value={t(`${meterLeft} ห้อง`, `${meterLeft}`)} href={`/monthly/meters/sheet?month=${month}`} sub={t(`จาก ${rows.length} ห้อง · เปิดตาราง ›`, `of ${rows.length} rooms · open sheet ›`)} />
      </div>

      {expiring.length > 0 && (
        <details className="rounded-2xl border border-warn/40 bg-warn-bg p-3" data-expiring={expiring.length}>
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-3 text-warn">
            <Icon name="calendar" className="size-5 shrink-0" />
            <b className="flex-1">{t(`สัญญาใกล้หมดภายใน 30 วัน ${expiring.length} ห้อง`, `${expiring.length} lease(s) ending within 30 days`)}</b>
            <span className="text-sm underline">{t("ดูรายชื่อ", "Show")}</span>
          </summary>
          <ul className="mt-2 divide-y divide-warn/20">
            {expiring.map((x) => {
              const d = daysUntil(today, x.l!.end_date!);
              return (
                <li key={x.r.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0"><b>{t("ห้อง", "Room")} {x.r.code}</b>{people && x.who ? ` · ${x.who}` : ""}
                    <span className="block text-xs text-warn">{d < 0 ? t(`ครบสัญญาแล้ว ${-d} วัน`, `Ended ${-d} days ago`) : d === 0 ? t("ครบสัญญาวันนี้", "Ends today") : t(`ครบสัญญา ${fmtDate(x.l!.end_date!, lang, { dateStyle: "medium" })} (อีก ${d} วัน)`, `Ends ${fmtDate(x.l!.end_date!, lang, { dateStyle: "medium" })} (${d} days)`)}</span></span>
                  <span className="flex shrink-0 gap-1.5">
                    {people && x.phone && <a href={`tel:${x.phone.replace(/[^\d+]/g, "")}`} className="btn min-h-9 px-3 text-xs"><Icon name="phone" className="size-4" />{t("โทร", "Call")}</a>}
                    <Link href={`/monthly/lease/${x.l!.id}`} className="btn min-h-9 px-3 text-xs">{t("ดูสัญญา", "Lease")}</Link>
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {/* One place for every filter: room type, status, floor, search and view. */}
      <section className="card space-y-3 p-3" aria-label={t("ตัวกรอง", "Filters")}>
        <nav aria-label={t("ประเภทห้อง", "Room kind")} className="-mx-1 flex gap-2 overflow-x-auto px-1" data-kinds>
          {(["all", "monthly", "daily", "storage"] as const).map((k) => (
            <Link key={k} href={href({ k: k === "all" ? "" : k, f: k === "monthly" || k === "all" ? (filter.key === "all" ? "" : filter.key) : "" })} data-kind-filter={k} aria-current={k === kind ? "page" : undefined} className={tab(k === kind)}>
              {t({ all: "ห้องทั้งหมด", monthly: "รายเดือน", daily: "Airbnb", storage: "ห้องเก็บของ" }[k], { all: "All rooms", monthly: "Monthly", daily: "Airbnb", storage: "Storage" }[k])} <span className="opacity-75">{kindCount[k]}</span>
            </Link>
          ))}
        </nav>
        {(kind === "all" || kind === "monthly") && (
          <nav aria-label={t("กรองตามสถานะบิล", "Filter by bill status")} className="-mx-1 flex gap-2 overflow-x-auto px-1 text-sm">
            {FILTERS.filter((f) => money || ["all", "meter", "vacant"].includes(f.key)).map((f) => (
              <Link key={f.key} href={href({ f: f.key === "all" ? "" : f.key })} data-filter={f.key} aria-current={f.key === filter.key ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 ${f.key === filter.key ? "border-ink bg-ink font-semibold text-bg" : "border-line bg-panel hover:border-sage"}`}>
                {f.dot && <span aria-hidden className={`size-2.5 rounded-full ${f.dot}`} />}{f.key === "all" ? t("ทุกสถานะ", "Any status") : t(f.th, f.en)} <span className="opacity-70">{counts.get(f.key)}</span>
              </Link>
            ))}
          </nav>
        )}
        <form action={base} className="flex flex-wrap gap-2">
          {kind !== "all" && <input type="hidden" name="k" value={kind} />}
          {filter.key !== "all" && <input type="hidden" name="f" value={filter.key} />}
          {view !== "cards" && <input type="hidden" name="view" value={view} />}
          {month !== current && <input type="hidden" name="month" value={month} />}
          {floors.length > 1 && (
            <select name="floor" defaultValue={floorQ ?? ""} className="field w-auto" aria-label={t("ชั้น", "Floor")}>
              <option value="">{t("ทุกชั้น", "All floors")}</option>
              {floors.map((f) => <option key={f} value={f}>{t(`ชั้น ${f}`, `Floor ${f}`)}</option>)}
            </select>
          )}
          {types.length > 1 && (
            <select name="type" defaultValue={typeQ} className="field w-auto" aria-label={t("ประเภทห้อง", "Room type")}>
              <option value="">{t("ทุกแบบห้อง", "All room types")}</option>
              {types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          )}
          <input name="q" defaultValue={q} className="field min-w-0 flex-1" placeholder={t("ค้นหาเลขห้อง หรือชื่อผู้เช่า", "Search room or tenant")} aria-label={t("ค้นหา", "Search")} />
          <button className="btn"><Icon name="search" className="size-5" /><span className="sr-only">{t("ค้นหา", "Search")}</span></button>
          {(q || floorQ !== null || typeQ) && <Link href={href({ q: "", floor: "", type: "" })} className="btn">{t("ล้าง", "Clear")}</Link>}
          <span className="flex overflow-hidden rounded-xl border-[1.5px] border-field" data-view-toggle role="group" aria-label={t("มุมมอง", "View")}>
            {(["cards", "table", "floor"] as const).map((v) => (
              <Link key={v} href={`/prefs/view?v=${v}&next=${encodeURIComponent(href({ view: v === "cards" ? "" : v }))}`} prefetch={false} data-view={v} aria-current={view === v ? "page" : undefined}
                className={`grid min-h-11 place-items-center px-3 text-sm ${view === v ? "bg-sage font-semibold text-sage-ink" : "hover:bg-hover"}`}>
                {t({ cards: "การ์ด", table: "ตาราง", floor: "ตามชั้น" }[v], { cards: "Cards", table: "Table", floor: "By floor" }[v])}
              </Link>
            ))}
          </span>
        </form>
      </section>

      {view === "table" ? (
        <div className="card overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead className="bg-soft text-left text-xs text-mute">
              <tr><th className="p-2.5">{t("ห้อง", "Room")}</th><th className="p-2.5">{t("ผู้เช่า / แขก", "Tenant / guest")}</th><th className="p-2.5">{t("สถานะ", "Status")}</th>
                {money && <><th className="p-2.5 text-right">{t("ค่าเช่าตามสัญญา", "Rent in lease")}</th><th className="p-2.5 text-right">{t("ยอดบิลเดือนนี้", "This month's bill")}</th><th className="p-2.5 text-right">{t("รับแล้ว", "Paid")}</th><th className="p-2.5 text-right">{t("ค้าง", "Owed")}</th></>}
                <th className="p-2.5" /></tr>
            </thead>
            <tbody className="divide-y divide-line">
              {shown.map((x) => (
                <tr key={x.r.id} data-room={x.r.code} data-state={x.k === "monthly" ? x.state : x.day ?? "storage"} className="hover:bg-hover/50">
                  <td className="p-2.5 font-semibold">{x.r.code}</td>
                  <td className="p-2.5">{x.k === "monthly" ? nameOf(x) ?? <span className="text-mute">{t("ว่าง", "Vacant")}</span> : x.k === "daily" ? `Airbnb${x.guests ? ` · ${x.guests} ${t("คน", "guests")}` : ""}` : t("ห้องเก็บของ", "Storage")}</td>
                  <td className="p-2.5">{x.k === "monthly" ? <StateBadge s={x.state} lang={lang} /> : x.k === "daily" ? pill(t(DAY[x.day!][0], DAY[x.day!][1]), DAY[x.day!][2]) : pill(t("ไม่ให้เช่า", "Not rented"), "bg-soft text-mute")}</td>
                  {money && <>
                    <td className="p-2.5 text-right tabular-nums">{x.l ? amount(Number(x.l.monthly_rent)) : "—"}</td>
                    <td className="p-2.5 text-right tabular-nums">{x.bill && x.bill.status !== "draft" ? amount(Number(x.bill.total)) : x.l ? <span className="text-mute">{t("ยังไม่ออก", "Not issued")}</span> : "—"}</td>
                    <td className="p-2.5 text-right tabular-nums">{x.bill && x.bill.status !== "draft" ? amount(Number(x.bill.paid)) : "—"}</td>
                    <td className={`p-2.5 text-right font-semibold tabular-nums ${x.o?.late ? "text-bad" : ""}`}>{x.o?.sum ? amount(x.o.sum) : "—"}</td>
                  </>}
                  <td className="p-2.5 text-right">{x.k === "monthly" ? <Link className="link" href={x.l ? `/monthly/lease/${x.l.id}` : `/monthly/new?room=${x.r.id}`}>{x.l ? t("เปิด", "Open") : t("เพิ่มผู้เช่า", "Add")}</Link>
                    : x.k === "daily" ? <Link className="link" href="/calendar">{t("ปฏิทิน", "Calendar")}</Link> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : view === "floor" ? (
        <div className="space-y-5" data-floors>
          {floorGroups.map((f) => (
            <section key={f} aria-label={t(`ชั้น ${f}`, `Floor ${f}`)} data-floor={f}>
              <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-mute"><span className="rounded-full bg-sage2 px-3 py-1 text-sage">{f ? t(`ชั้น ${f}`, `Floor ${f}`) : t("ไม่ระบุชั้น", "No floor")}</span>{shown.filter((x) => (x.r.floor ?? 0) === f).length} {t("ห้อง", "rooms")}</h2>
              <ul className={grid}>{shown.filter((x) => (x.r.floor ?? 0) === f).map(card)}</ul>
            </section>
          ))}
        </div>
      ) : (
        <ul className={grid}>{shown.map(card)}</ul>
      )}
      {shown.length === 0 && (rooms ?? []).length > 0 && <p className="card text-sm text-mute">{t("ไม่มีห้องที่ตรงกับตัวกรอง", "No rooms match this filter")}</p>}
      {(rooms ?? []).length === 0 && (
        <p className="card text-sm text-mute">{t("ยังไม่มีห้อง ไปที่ ตั้งค่า → ประเภทห้องและค่าเช่า หรือ นำเข้าข้อมูล จากระบบเดิม", "No rooms yet. See Settings → Room types and rent, or import from the old system.")}</p>
      )}
      {(storage ?? []).length > 0 && kind === "all" && <p className="text-xs text-mute">{t(`ห้องเก็บของ ${(storage ?? []).map((r) => r.code).join(", ")} จดมิเตอร์ได้ แต่ไม่ออกบิล และไม่นับเป็นห้องว่างหรือรายได้`, `Storage ${(storage ?? []).map((r) => r.code).join(", ")}: meter only, never billed or counted as vacant.`)}</p>}
    </div>
  );
}

function Stat({ k, label, value, sub, tone, href, muted }: { k: string; label: string; value: string; sub?: string; tone?: "ok" | "bad" | "warn"; href?: string; muted?: boolean }) {
  const color = muted ? "text-mute !text-lg" : tone === "ok" ? "text-ok" : tone === "bad" ? "text-bad" : tone === "warn" ? "text-warn" : "";
  const body = (
    <>
      <div className="text-xs text-mute">{label}</div>
      <div className={`mt-1 text-2xl font-bold tabular-nums ${color}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs leading-snug text-mute">{sub}</div>}
    </>
  );
  const cls = "block min-w-0 rounded-2xl border border-line bg-panel p-3 shadow-sm";
  return href ? <Link href={href} className={`${cls} card`} data-stat={k}>{body}</Link> : <div className={cls} data-stat={k}>{body}</div>;
}

function StateBadge({ s, lang }: { s: BoardState; lang: string }) {
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${BOARD_STATE[s][2]}`}><span aria-hidden className="size-2 rounded-full bg-current" />{lang === "en" ? BOARD_STATE[s][1] : BOARD_STATE[s][0]}</span>;
}


import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { monthName } from "@/lib/rent";
import { normalizeRound } from "@/lib/meter";
import { BOARD_STATE, boardState, daysUntil, type BoardState } from "@/lib/board";

type Lease = {
  id: string; room_id: string; lease_no: string; status: string; start_date: string; end_date: string | null; move_out_date: string | null;
  monthly_rent: number; pending_fields: string[] | null;
  lease_occupants: { is_primary: boolean; guests: { full_name: string; phone: string | null } | null }[];
};
type Bill = { id: string; lease_id: string; status: string; total: number; paid: number; due_date: string | null };
type Line = { invoice_id: string; kind: string; quantity: number; amount: number };

const FILTERS: { key: string; th: string; en: string; match: (s: BoardState) => boolean }[] = [
  { key: "all", th: "ทั้งหมด", en: "All", match: () => true },
  { key: "unpaid", th: "รอชำระ", en: "Unpaid", match: (s) => s === "unpaid" || s === "partial" },
  { key: "slip", th: "สลิปรอตรวจ", en: "Slip to check", match: (s) => s === "slip" },
  { key: "late", th: "เลยกำหนด", en: "Late", match: (s) => s === "late" },
  { key: "paid", th: "จ่ายแล้ว", en: "Paid", match: (s) => s === "paid" },
  { key: "meter", th: "รอจดมิเตอร์", en: "Meter to read", match: (s) => s === "meter" },
  { key: "nobill", th: "รอออกบิล", en: "Bill not issued", match: (s) => s === "draft" || s === "nobill" },
  { key: "vacant", th: "ว่าง / แจ้งออก", en: "Vacant / leaving", match: (s) => s === "vacant" || s === "notice" },
];

export default async function Monthly({ searchParams }: PageProps<"/monthly">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "guests") && !can(prop, "finance_view"))
    return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลผู้เช่า", "You don't have permission to see tenants")}</p>;
  const money = can(prop, "finance_view");
  const people = can(prop, "guests");
  const today = todayInBangkok();
  const month = today.slice(0, 7);
  const filter = FILTERS.find((f) => f.key === sp.f) ?? FILTERS[0];
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 40) : "";
  const view = sp.view === "table" ? "table" : "cards";

  const [{ data: rooms }, { data: leases }, { data: bal }, { data: slips }, { data: roll }, { data: storage }, { data: bills }, { data: round }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode,monthly_rent,status").eq("property_id", prop.property_id)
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
  const shown = rows.filter((x) => filter.match(x.state) && (!q || x.r.code.toLowerCase().includes(q.toLowerCase()) || (x.who ?? "").toLowerCase().includes(q.toLowerCase())));
  const expiring = rows.filter((x) => x.l?.end_date && x.l.status === "active" && daysUntil(today, x.l.end_date) <= 30)
    .sort((a, b) => (a.l!.end_date! < b.l!.end_date! ? -1 : 1));
  const href = (p: Record<string, string>) => {
    const u = new URLSearchParams({ ...(filter.key !== "all" ? { f: filter.key } : {}), ...(q ? { q } : {}), ...(view === "table" ? { view } : {}), ...p });
    for (const [k, v] of [...u.entries()]) if (!v) u.delete(k);
    const s = u.toString();
    return s ? `/monthly?${s}` : "/monthly";
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("ห้องพักรายเดือน", "Monthly rooms")}</h1>
        {can(prop, "settings") && <Link href="/monthly/settings" className="btn min-h-9 text-sm"><Icon name="settings" className="inline size-[1.1em] align-[-0.15em]" /> {t("ตั้งค่าบิล", "Billing settings")}</Link>}
      </div>
      <Notice sp={sp} lang={lang} />

      {expiring.length > 0 && (
        <details open className="card border-warn/40 bg-warn-bg/40 p-3" data-expiring={expiring.length}>
          <summary className="flex cursor-pointer items-center justify-between gap-2 font-semibold">
            <span><Icon name="calendar" className="inline size-[1.1em] align-[-0.15em]" /> {t("สัญญาใกล้หมด (ภายใน 30 วัน)", "Leases ending within 30 days")}</span>
            <span className="rounded-full bg-warn px-2 text-sm text-white">{t(`${expiring.length} ห้อง`, `${expiring.length} rooms`)}</span>
          </summary>
          <ul className="mt-2 space-y-2">
            {expiring.map((x) => {
              const d = daysUntil(today, x.l!.end_date!);
              return (
                <li key={x.r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-panel px-3 py-2 text-sm">
                  <span>
                    <b>{t("ห้อง", "Room")} {x.r.code}</b>{people && x.who ? ` · ${x.who}` : ""}
                    <span className={`block text-xs ${d < 0 ? "text-bad" : "text-warn"}`}>
                      {d < 0 ? t(`ครบสัญญาแล้ว ${-d} วัน`, `Ended ${-d} days ago`) : d === 0 ? t("ครบสัญญาวันนี้", "Ends today") : t(`ครบสัญญาอีก ${d} วัน`, `Ends in ${d} days`)} · {fmtDate(x.l!.end_date!, lang, { dateStyle: "medium" })}
                    </span>
                  </span>
                  <span className="flex gap-2">
                    {people && x.phone && <a href={`tel:${x.phone.replace(/[^\d+]/g, "")}`} className="btn min-h-9 text-xs"><Icon name="phone" className="inline size-[1.1em] align-[-0.15em]" /> {t("โทร", "Call")}</a>}
                    <Link href={`/monthly/lease/${x.l!.id}`} className="btn min-h-9 text-xs">{t("ดูสัญญา", "Lease")}</Link>
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {money && (
          <div className="card bg-sage p-3 text-white" data-stat="collected">
            <div className="flex items-center justify-between text-xs opacity-90"><span>{t(`เก็บแล้ว ${monthName(month, lang)}`, `Collected ${monthName(month, lang)}`)}</span></div>
            <div className="text-2xl font-semibold">฿{fmtMoney(collected)}</div>
            <div className="text-xs opacity-90">{t(`${billList.filter((b) => b.status === "paid").length} / ${billList.length} บิล`, `${billList.filter((b) => b.status === "paid").length} / ${billList.length} bills`)}</div>
          </div>
        )}
        {money && (
          <div className="card p-3" data-stat="owed">
            <div className="text-xs text-mute">{t("ค้างชำระทั้งหมด", "Total owed")}</div>
            <div className={`text-2xl font-semibold ${totalOwed > 0 ? "text-bad" : ""}`}>฿{fmtMoney(totalOwed)}</div>
            <div className="text-xs text-mute">{t(`สลิปรอตรวจ ${(slips ?? []).length}`, `${(slips ?? []).length} slips to check`)}</div>
          </div>
        )}
        <div className="card p-3" data-stat="occupancy">
          <div className="text-xs text-mute">{t("อัตราเข้าพัก", "Occupancy")}</div>
          <div className="text-2xl font-semibold">{occupancy}%</div>
          <div className="text-xs text-mute">{t(`มีผู้เช่า ${byRoom.size} · ว่าง ${vacant}`, `${byRoom.size} occupied · ${vacant} vacant`)}</div>
        </div>
        <Link href={`/monthly/meters/round?month=${month}`} className="card p-3" data-stat="meter">
          <div className="text-xs text-mute">{t("รอจดมิเตอร์", "Meters to read")}</div>
          <div className={`text-2xl font-semibold ${meterLeft ? "text-warn" : ""}`}>{t(`${meterLeft} ห้อง`, `${meterLeft} rooms`)}</div>
          <div className="text-xs text-sage underline">{t("ไปหน้าจดมิเตอร์ ›", "Go to meters ›")}</div>
        </Link>
      </div>

      {(rr || (storage ?? []).length > 0) && (
        <p className="text-xs text-mute">
          {rr && t(`ค่าเช่าต่อเดือนปัจจุบัน ฿${fmtMoney(rr.monthly_rent_total)} จากห้องให้เช่า ${rr.rentable} ห้อง`, `Current rent ฿${fmtMoney(rr.monthly_rent_total)}/month from ${rr.rentable} rentable rooms`)}
          {rr && (storage ?? []).length > 0 && " · "}
          {(storage ?? []).length > 0 && t(`ห้องเก็บของ ${(storage ?? []).map((r) => r.code).join(", ")} (ไม่ออกบิล ไม่นับเป็นห้องว่างหรือรายได้)`, `Storage ${(storage ?? []).map((r) => r.code).join(", ")} (not billed, not counted as vacant or income)`)}
        </p>
      )}

      {money && (
        <nav className="grid grid-cols-3 gap-2 text-sm">
          <Link href={`/monthly/meters/round?month=${month}`} className="btn flex-col gap-0 py-2"><Icon name="camera" className="size-5" /><span>{t("จดมิเตอร์", "Meters")}</span></Link>
          <Link href={`/monthly/bills?month=${month}`} className="btn flex-col gap-0 py-2"><Icon name="bill" className="size-5" /><span>{t("ออกบิล / พิมพ์ทั้งหอ", "Bills / print all")}</span></Link>
          <Link href="/monthly/slips" className="btn relative flex-col gap-0 py-2"><Icon name="card" className="size-5" /><span>{t("สลิปรอตรวจ", "Slips")}</span>
            {(slips ?? []).length > 0 && <span className="absolute right-2 top-1 rounded-full bg-[#b42318] px-1.5 text-xs font-semibold text-white">{(slips ?? []).length}</span>}
          </Link>
        </nav>
      )}
      {prop.role === "owner" && (
        <nav className="grid grid-cols-2 gap-2 text-sm">
          <Link href="/monthly/reconcile" className="btn"><Icon name="search" className="inline size-[1.1em] align-[-0.15em]" /> {t("ตรวจทานข้อมูลรายห้อง", "Check data by room")}</Link>
          <Link href="/monthly/history" className="btn"><Icon name="folder" className="inline size-[1.1em] align-[-0.15em]" /> {t("ประวัติบิลจาก Excel", "Excel bill history")}</Link>
        </nav>
      )}

      <nav aria-label={t("กรองตามสถานะ", "Filter by status")} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 text-sm">
        {FILTERS.filter((f) => money || ["all", "meter", "vacant"].includes(f.key)).map((f) => (
          <Link key={f.key} href={href({ f: f.key === "all" ? "" : f.key })} data-filter={f.key}
            className={`shrink-0 rounded-full border px-3 py-1.5 ${f.key === filter.key ? "border-ink bg-ink text-bg" : "border-line bg-panel"}`}>
            {t(f.th, f.en)} <span className="opacity-70">{counts.get(f.key)}</span>
          </Link>
        ))}
      </nav>
      <form action="/monthly" className="flex gap-2">
        {filter.key !== "all" && <input type="hidden" name="f" value={filter.key} />}
        {view === "table" && <input type="hidden" name="view" value="table" />}
        <input name="q" defaultValue={q} className="field flex-1" placeholder={t("ค้นหาเลขห้อง หรือชื่อผู้เช่า", "Search room or tenant")} aria-label={t("ค้นหา", "Search")} />
        <button className="btn"><Icon name="search" className="size-5" /><span className="sr-only">{t("ค้นหา", "Search")}</span></button>
        {q && <Link href={href({ q: "" })} className="btn">{t("ล้าง", "Clear")}</Link>}
        <span className="hidden overflow-hidden rounded-xl border border-line lg:flex">
          <Link href={href({ view: "" })} className={`px-3 py-2 text-sm ${view === "cards" ? "bg-ink text-bg" : ""}`}>{t("การ์ด", "Cards")}</Link>
          <Link href={href({ view: "table" })} className={`px-3 py-2 text-sm ${view === "table" ? "bg-ink text-bg" : ""}`}>{t("ตาราง", "Table")}</Link>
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
                    <td className="p-2 text-right">{x.bill ? `฿${fmtMoney(x.rent.amt)}` : "-"}</td>
                    <td className="p-2 text-right">{x.bill && x.elec.amt ? `${x.elec.q}u ฿${fmtMoney(x.elec.amt)}` : "-"}</td>
                    <td className="p-2 text-right">{x.bill && x.water.amt ? `฿${fmtMoney(x.water.amt)}` : "-"}</td>
                    <td className={`p-2 text-right font-semibold ${x.o?.late ? "text-bad" : ""}`}>{x.o?.sum ? `฿${fmtMoney(x.o.sum)}` : "-"}</td>
                  </>}
                  <td className="p-2 text-right"><Link className="text-sage underline" href={x.l ? `/monthly/lease/${x.l.id}` : `/monthly/new?room=${x.r.id}`}>{x.l ? t("เปิด", "Open") : t("เพิ่มผู้เช่า", "Add")}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {shown.map((x) => (
            <li key={x.r.id} className={`card space-y-2 border-l-4 p-3 ${BOARD_STATE[x.state][3]}`} data-room={x.r.code} data-state={x.state}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><b className="text-lg">{t("ห้อง", "Room")} {x.r.code}</b><StateBadge s={x.state} lang={lang} /></div>
                  <div className="truncate text-sm text-mute">
                    {x.l ? (people ? x.who ?? "-" : t("(ซ่อนชื่อ)", "(name hidden)")) : x.r.status !== "active" ? t("ปิดใช้งาน", "Inactive") : t("ยังไม่มีผู้เช่า", "No tenant")}
                    {x.l?.status === "notice" && x.l.move_out_date ? ` · ${t("ย้ายออก", "out")} ${fmtDate(x.l.move_out_date, lang)}` : ""}
                  </div>
                </div>
                {money && x.l && (
                  <div className="text-right">
                    <div className="text-xs text-mute">{x.o?.sum ? t("ยอดค้าง", "Owed") : x.bill ? t("ยอดบิล", "Bill") : t("ค่าเช่า/เดือน", "Rent/mo")}</div>
                    <div className={`text-lg font-semibold ${x.o?.late ? "text-bad" : x.o?.sum ? "text-warn" : ""}`}>฿{fmtMoney(x.o?.sum || (x.bill ? Number(x.bill.total) : Number(x.l.monthly_rent)))}</div>
                  </div>
                )}
              </div>
              {money && x.bill && (
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-soft p-2 text-center text-xs">
                  <span>{t("ห้อง", "Rent")} ฿{fmtMoney(x.rent.amt)}</span>
                  <span>{t("ไฟ", "Elec")} {x.elec.q}u ฿{fmtMoney(x.elec.amt)}</span>
                  <span>{t("น้ำ", "Water")} ฿{fmtMoney(x.water.amt)}</span>
                </div>
              )}
              <div className="grid grid-cols-3 gap-2 text-xs">
                {x.l ? <Link href={`/monthly/lease/${x.l.id}`} className="btn min-h-10 px-1">{t("ข้อมูล/สัญญา", "Lease")}</Link>
                  : <Link href={`/monthly/new?room=${x.r.id}`} className="btn min-h-10 px-1">{t("เพิ่มผู้เช่า", "Add tenant")}</Link>}
                <Link href={`/monthly/meters/round/${x.r.id}?month=${month}`} className={`btn min-h-10 px-1 ${x.state === "meter" ? "border-warn text-warn" : ""}`}><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("จดมิเตอร์", "Meter")}</Link>
                {money && x.bill ? <Link href={`/monthly/bill/${x.bill.id}`} className={`min-h-10 px-1 ${x.state === "paid" ? "btn" : "btn-primary"} inline-flex items-center justify-center`}>{x.state === "paid" ? t("ใบเสร็จ", "Receipt") : t("บิล & QR", "Bill & QR")}</Link>
                  : <span className="btn min-h-10 px-1 opacity-50" aria-disabled="true">{t("ยังไม่มีบิล", "No bill yet")}</span>}
              </div>
            </li>
          ))}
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

function StateBadge({ s, lang }: { s: BoardState; lang: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs ${BOARD_STATE[s][2]}`}>{lang === "en" ? BOARD_STATE[s][1] : BOARD_STATE[s][0]}</span>;
}


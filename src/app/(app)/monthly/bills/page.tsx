import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { MonthPicker } from "@/components/MonthPicker";
import { addDays, fmtMoney } from "@/lib/booking";
import { BILL_STATUS, monthName, shiftMonth } from "@/lib/rent";
import { BACK_STATE, backState, type BackState } from "@/lib/back-bills";
import { addLineAction, generateBillsAction } from "../actions";
import { legacyCreateAction } from "../actions2b";
import { IssueAllForm } from "./IssueAllForm";
import { cycleMonth, pickMonth } from "@/lib/cycle";

type Old = {
  id: string; room_code: string; period_month: string; rent: number | null; water: number | null; electric_prev: number | null; electric_curr: number | null;
  electric_amount: number | null; common_fee: number | null; total: number | null; occupied: boolean; status: string; tenant_name: string | null;
  origin: string; bill_state: string; paid: number; doc_no: string | null;
};
/** One row of the bills list: a bill from the system or a back bill (Excel row / made in the system). */
type Row = {
  key: string; room: string; tenant: string | null; source: "system" | "import" | "excel" | "manual"; state: string; label: string; tone: string;
  total: number | null; paid: number; href: string; print: string | null; review: string | null; filter: "draft" | "unpaid" | "paid" | "excel" | "void";
};

const FILTERS: [Row["filter"] | "all", string, string][] = [
  ["all", "ทั้งหมด", "All"], ["unpaid", "รอชำระ / ค้าง", "Unpaid"], ["paid", "ชำระแล้ว", "Paid"], ["draft", "ร่าง", "Drafts"], ["excel", "Excel ยังไม่ยืนยัน", "Excel, unverified"],
];

export default async function Bills({ searchParams }: PageProps<"/monthly/bills">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูบิล", "You don't have permission to see bills")}</p>;
  const edit = can(prop, "finance_edit");
  const owner = prop.role === "owner";
  const today = todayInBangkok();
  const current = await cycleMonth(supabase, prop.property_id, today);
  const month = pickMonth(sp.month, current);
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 20) : "";
  const fk = FILTERS.find((f) => f[0] === sp.f)?.[0] ?? "all";

  const [{ data: rows }, { data: lf }, { data: pr }, { data: oldRows }, { data: oldMonthRows }, { data: rooms }] = await Promise.all([
    supabase.from("invoices").select("id,invoice_no,status,total,paid,needs_review,source,due_date,lease_id,leases(rooms(code),lease_occupants(is_primary,guests(full_name)))")
      .eq("property_id", prop.property_id).eq("kind", "monthly").eq("period_month", `${month}-01`).order("created_at"),
    supabase.rpc("late_fee_suggestions", { p_property: prop.property_id }),
    supabase.from("properties").select("monthly_billing_from").eq("id", prop.property_id).single(),
    // Old bills (owner only, the database also enforces it): the Excel rows and back bills of this month.
    owner ? supabase.from("legacy_bills").select("id,room_code,period_month,rent,water,electric_prev,electric_curr,electric_amount,common_fee,total,occupied,status,tenant_name,origin,bill_state,paid,doc_no")
        .eq("property_id", prop.property_id).eq("period_month", `${month}-01`) : Promise.resolve({ data: [] as Old[] }),
    owner ? supabase.from("legacy_bills").select("period_month").eq("property_id", prop.property_id).limit(2000) : Promise.resolve({ data: [] as { period_month: string }[] }),
    supabase.from("rooms").select("id,code,rental_mode,status").eq("property_id", prop.property_id).eq("rental_mode", "monthly").order("code"),
  ]);
  const list = (rows ?? []).map((r) => {
    const l = r.leases as unknown as { rooms: { code: string } | null; lease_occupants: { is_primary: boolean; guests: { full_name: string } | null }[] } | null;
    return { ...r, room: l?.rooms?.code ?? "?", tenant: can(prop, "guests") ? l?.lease_occupants?.find((o) => o.is_primary)?.guests?.full_name ?? null : null };
  });
  const live = list.filter((b) => b.status !== "void");
  const drafts = live.filter((b) => b.status === "draft" && b.source === "hostflow");
  const ready = drafts.filter((b) => !b.needs_review);
  const imported = live.filter((b) => b.source === "import" && b.status === "draft");
  const issued = live.filter((b) => b.status !== "draft");
  const late = (lf ?? { mode: "off", rows: [] }) as { mode: string; rows: { invoice_id: string; invoice_no: string; lease_id: string; room: string; due_date: string; days_late: number; balance: number; suggested: number }[] };
  const lateLeases = late.mode === "suggest" ? [...new Set(late.rows.map((r) => r.lease_id))] : [];
  const { data: lateDrafts } = edit && lateLeases.length
    ? await supabase.from("invoices").select("id,lease_id,period_month,invoice_lines(kind,description)").eq("property_id", prop.property_id)
      .eq("kind", "monthly").eq("status", "draft").eq("source", "hostflow").in("lease_id", lateLeases).order("period_month", { ascending: false })
    : { data: [] as { id: string; lease_id: string; period_month: string; invoice_lines: { kind: string; description: string }[] }[] };
  const draftFor = (leaseId: string) => (lateDrafts ?? []).find((d) => d.lease_id === leaseId);
  const lateText = (no: string, days: number) => `ค่าปรับชำระล่าช้า บิล ${no} (${days} วัน)`;
  const billingFrom = pr?.monthly_billing_from?.slice(0, 7) ?? null;
  const before = !!billingFrom && month < billingFrom;
  const openBills = live.filter((b) => (b.status === "issued" || b.status === "partial") && Number(b.total) - Number(b.paid) > 0);
  const olds = ((oldRows ?? []) as Old[]).filter((r) => r.occupied || r.bill_state === "draft");
  const oldMonths = [...new Set((oldMonthRows ?? []).map((r) => r.period_month.slice(0, 7)))];

  // One list for both kinds, same look, with a label for where each bill comes from.
  const sysRows: Row[] = list.map((b) => ({
    key: b.id, room: b.room, tenant: b.tenant, source: b.source === "import" ? "import" : "system", state: b.status,
    label: t(BILL_STATUS[b.status][0], BILL_STATUS[b.status][1]), tone: BILL_STATUS[b.status][2],
    total: Number(b.total), paid: Number(b.paid), href: `/monthly/bill/${b.id}`,
    print: b.status !== "draft" && b.status !== "void" ? `/doc/invoices?month=${month}&r=${encodeURIComponent(b.room)}` : null, review: b.needs_review,
    filter: b.status === "void" ? "void" : b.status === "draft" ? "draft" : b.status === "paid" ? "paid" : "unpaid",
  }));
  const oldRowsUi: Row[] = olds.map((r) => {
    const s: BackState = backState(r);
    return {
      key: r.id, room: r.room_code, tenant: r.tenant_name, source: r.origin === "manual" ? "manual" : "excel", state: s,
      label: t(BACK_STATE[s][0], BACK_STATE[s][1]), tone: BACK_STATE[s][2], total: r.total === null ? null : Number(r.total), paid: Number(r.paid ?? 0),
      href: `/monthly/history/${r.id}`, print: r.bill_state !== "draft" && r.occupied ? `/doc/legacy?month=${month}&r=${encodeURIComponent(r.room_code)}` : null, review: null,
      filter: s === "draft" ? "draft" : s === "paid" ? "paid" : s === "excel" ? "excel" : s === "ignored" ? "void" : "unpaid",
    };
  });
  const allRows = [...oldRowsUi, ...sysRows].sort((a, b) => a.room.localeCompare(b.room, "th", { numeric: true }));
  const shown = allRows.filter((r) => (fk === "all" || r.filter === fk) && (!q || r.room.includes(q) || (r.tenant ?? "").toLowerCase().includes(q.toLowerCase())));
  const count = new Map(FILTERS.map(([k]) => [k, allRows.filter((r) => k === "all" || r.filter === k).length]));

  // Summary: only issued bills and money recorded with evidence count. Excel rows not yet confirmed are shown apart.
  const sysTotal = issued.reduce((a, b) => a + Number(b.total), 0), sysPaid = issued.reduce((a, b) => a + Number(b.paid), 0);
  const oldLive = olds.filter((r) => r.bill_state !== "draft" && r.status !== "ignored" && r.total !== null);
  const oldTotal = oldLive.reduce((a, r) => a + Number(r.total), 0), oldPaid = oldLive.reduce((a, r) => a + Number(r.paid ?? 0), 0);
  const oldOwed = oldLive.filter((r) => ["unpaid", "partial", "issued"].includes(backState(r))).reduce((a, r) => a + Number(r.total) - Number(r.paid ?? 0), 0);
  const unverified = oldLive.filter((r) => backState(r) === "excel");
  const billCount = issued.length + oldLive.length;

  const hasOld = oldRowsUi.length > 0;
  const hasSys = sysRows.some((r) => r.print);
  const taken = new Set(allRows.filter((r) => r.state !== "void").map((r) => r.room));
  const missing = owner && edit && before && month <= today.slice(0, 7) ? (rooms ?? []).filter((r) => r.status === "active" && !taken.has(r.code)) : [];
  const { data: prevOld } = missing.length
    ? await supabase.from("legacy_bills").select("room_code,rent,water,electric_curr,common_fee,tenant_name,tenant_address").eq("property_id", prop.property_id)
        .eq("period_month", `${shiftMonth(month, -1)}-01`).in("room_code", missing.map((r) => r.code))
    : { data: [] as { room_code: string; rent: number | null; water: number | null; electric_curr: number | null; common_fee: number | null; tenant_name: string | null; tenant_address: string | null }[] };
  const href = (p: Record<string, string>) => {
    const u = new URLSearchParams({ ...(month !== current ? { month } : {}), ...(q ? { q } : {}), ...(fk !== "all" ? { f: fk } : {}), ...p });
    for (const [k, v] of [...u.entries()]) if (!v) u.delete(k);
    return `/monthly/bills${u.size ? `?${u}` : ""}`;
  };
  const SOURCE: Record<Row["source"], [string, string]> = { system: ["ระบบ", "System"], import: ["นำเข้าระบบเดิม", "Imported"], excel: ["Excel", "Excel"], manual: ["ย้อนหลัง", "Back bill"] };
  const money = (v: number) => `฿${fmtMoney(v)}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("ออกบิลรายเดือน", "Monthly bills")}</h1>
          <p className="text-sm text-mute">{t("จดมิเตอร์วันที่ 24 · ออกบิลวันที่ 25 · ครบกำหนดวันที่ 5", "Meters on the 24th · bills on the 25th · due on the 5th")}</p>
        </div>
        <Link href="/monthly/rent" className="btn min-h-10 text-sm">{t("ขั้นตอนค่าเช่าประจำเดือน", "Monthly rent steps")}</Link>
      </div>
      <MonthPicker month={month} current={current} base="/monthly/bills" query={{ ...(q ? { q } : {}), ...(fk !== "all" ? { f: fk } : {}) }} lang={lang} label={t("บิลเดือน", "Bills for")} marks={oldMonths} />
      <Notice sp={sp} lang={lang} />
      {sp.made !== undefined && (
        <p className="rounded-xl bg-sage2 px-3 py-2 text-sm">{t(`สร้างบิลร่าง ${sp.made} ใบ · มีอยู่แล้ว ${sp.skip} ใบ (ไม่สร้างซ้ำ) · ต้องตรวจ ${sp.review} ใบ`, `Created ${sp.made} draft(s) · ${sp.skip} already existed (not duplicated) · ${sp.review} need review`)}</p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-bill-summary>
        <Stat label={t("ยอดบิล", "Billed")} value={billCount ? money(sysTotal + oldTotal) : t("ยังไม่มีบิล", "No bills yet")} muted={!billCount}
          sub={hasOld ? t("ตามบิลย้อนหลัง/Excel", "from back bills / Excel") : t("เฉพาะบิลที่ออกแล้ว", "issued bills only")} />
        <Stat tone="ok" label={t("รับเงินแล้ว", "Received")} value={billCount ? money(sysPaid + oldPaid) : "—"} muted={!billCount} sub={hasOld ? t("เฉพาะที่บันทึกพร้อมหลักฐาน", "recorded with evidence") : undefined} />
        <Stat tone={sysTotal - sysPaid + oldOwed > 0 ? "warn" : undefined} label={t("ค้างชำระ", "Owed")} value={billCount ? money(sysTotal - sysPaid + oldOwed) : "—"} muted={!billCount}
          sub={unverified.length ? t(`ไม่รวม Excel ที่ยังไม่ยืนยัน ${unverified.length} ใบ`, `excl. ${unverified.length} unverified Excel rows`) : undefined} />
        <Stat label={t("ใบแจ้งค่าเช่า", "Invoices")} value={t(`${billCount} ใบ`, `${billCount}`)} sub={drafts.length + olds.filter((r) => r.bill_state === "draft").length ? t(`ร่างอีก ${drafts.length + olds.filter((r) => r.bill_state === "draft").length} ใบ`, `${drafts.length} drafts`) : undefined} />
      </div>
      {hasOld && unverified.length > 0 && (
        <p className="text-xs text-mute" data-unverified>{t(`Excel ยังไม่ยืนยัน ${unverified.length} ใบ รวม ${money(unverified.reduce((a, r) => a + Number(r.total), 0))} ไม่นับเป็นรายรับหรือยอดค้าง จนกว่าจะบันทึกรับเงินหรือยืนยันสถานะทีละใบ`,
          `${unverified.length} unverified Excel rows (${money(unverified.reduce((a, r) => a + Number(r.total), 0))}) are not income or owed until each is confirmed.`)}</p>
      )}

      <div className="flex flex-wrap gap-2">
        {openBills.length > 0 && <Link href={`/monthly/bills/send?month=${month}`} className="btn-primary min-h-11" data-send-pictures>🖼️ {t(`ส่งบิลเป็นรูปให้ผู้เช่า (${openBills.length} ห้อง)`, `Send bills as pictures (${openBills.length})`)}</Link>}
        {issued.length > 0 && <Link href={`/doc/invoices?month=${month}`} className="btn min-h-11"><Icon name="printer" className="size-4" />{t(`พิมพ์บิลทั้งหอ (${issued.length} ใบ)`, `Print all bills (${issued.length})`)}</Link>}
        {hasOld && <Link href={`/doc/legacy?month=${month}`} className="btn min-h-11" data-legacy-print><Icon name="printer" className="size-4" />{t("พิมพ์ใบแจ้งย้อนหลังทั้งหอ", "Print all back invoices")}</Link>}
      </div>

      <form method="get" action="/monthly/bills" className="card space-y-3 p-3" role="search">
        {month !== current && <input type="hidden" name="month" value={month} />}
        {fk !== "all" && <input type="hidden" name="f" value={fk} />}
        <div className="flex gap-2">
          <input name="q" defaultValue={q} className="field min-w-0 flex-1" placeholder={t("ค้นหาเลขห้อง หรือชื่อผู้เช่า", "Search room or tenant")} aria-label={t("ค้นหา", "Search")} />
          <button className="btn"><Icon name="search" className="size-5" /><span className="sr-only">{t("ค้นหา", "Search")}</span></button>
          {q && <Link href={href({ q: "" })} className="btn">{t("ล้าง", "Clear")}</Link>}
        </div>
        <nav aria-label={t("กรองตามสถานะ", "Filter by status")} className="-mx-1 flex gap-2 overflow-x-auto px-1 text-sm">
          {FILTERS.filter(([k]) => k !== "excel" || hasOld).map(([k, th, en]) => (
            <Link key={k} href={href({ f: k === "all" ? "" : k })} data-bill-filter={k} aria-current={k === fk ? "page" : undefined}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 ${k === fk ? "border-ink bg-ink font-semibold text-bg" : "border-line bg-panel hover:border-sage"}`}>
              {t(th, en)} <span className="opacity-70">{count.get(k)}</span>
            </Link>
          ))}
        </nav>
      </form>

      {shown.length > 0 ? (
        <form method="get" action={hasOld ? "/doc/legacy" : "/doc/invoices"} className="card overflow-hidden p-0" data-bill-list>
          <input type="hidden" name="month" value={month} />
          <ul className="divide-y divide-line">
            {shown.map((r) => (
              <li key={r.key} className={`flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3 sm:flex-nowrap ${r.state === "void" ? "opacity-60" : ""}`} data-bill-row={r.room} data-source={r.source} data-state={r.state}
                {...(r.source === "excel" || r.source === "manual" ? { "data-old-bill": r.room } : {})}>
                {r.print ? <input type="checkbox" name="r" value={r.room} className="size-5 shrink-0" aria-label={t(`เลือกห้อง ${r.room} เพื่อพิมพ์`, `Choose room ${r.room} to print`)} />
                  : <span className="size-5 shrink-0" />}
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-soft font-semibold">{r.room}</span>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="block truncate font-medium">{r.tenant ?? <span className="text-mute">{t("ไม่ระบุชื่อ", "No name")}</span>}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${r.source === "excel" || r.source === "manual" ? "border-[var(--gold)]/60 text-[var(--gold-ink)]" : "border-line text-mute"}`}>{t(SOURCE[r.source][0], SOURCE[r.source][1])}</span>
                    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${r.tone}`}><span aria-hidden className="size-1.5 rounded-full bg-current" />{r.label}</span>
                  </span>
                  {r.review && <span className="mt-0.5 block text-xs text-bad">⚠ {r.review}</span>}
                </span>
                <span className="ml-auto text-right text-sm tabular-nums">
                  <b className="block">{r.total === null ? "—" : money(r.total)}</b>
                  {r.paid > 0 && <span className="block text-xs text-ok">{t("รับแล้ว", "paid")} {money(r.paid)}</span>}
                </span>
                <span className="flex w-full shrink-0 gap-2 sm:w-auto">
                  <Link href={r.href} className="btn min-h-10 flex-1 px-3 text-sm sm:flex-none">{t("ดู / จัดการ", "Open")}</Link>
                  {r.print && <Link href={r.print} className="icon-btn" aria-label={t(`พิมพ์ห้อง ${r.room}`, `Print room ${r.room}`)} title={t("พิมพ์ / PDF", "Print / PDF")}><Icon name="printer" className="size-5" /></Link>}
                </span>
              </li>
            ))}
          </ul>
          {(hasOld || hasSys) && (
            <div className="flex flex-wrap items-center gap-2 border-t border-line bg-soft px-3 py-2.5">
              <span className="text-xs text-mute">{t("ติ๊กห้องที่ต้องการ แล้วกด", "Tick rooms, then")}</span>
              {hasOld && <button formAction="/doc/legacy" className="btn min-h-10 text-sm" data-print-picked="legacy"><Icon name="printer" className="size-4" />{t("พิมพ์ห้องที่เลือก", "Print chosen")}{hasSys ? t(" (ย้อนหลัง)", " (back bills)") : ""}</button>}
              {hasSys && <button formAction="/doc/invoices" className="btn min-h-10 text-sm" data-print-picked="system"><Icon name="printer" className="size-4" />{t("พิมพ์ห้องที่เลือก", "Print chosen")}{hasOld ? t(" (ระบบ)", " (system)") : ""}</button>}
            </div>
          )}
        </form>
      ) : <p className="card text-sm text-mute">{allRows.length ? t("ไม่มีบิลที่ตรงกับตัวกรอง", "No bills match") : t("ยังไม่มีบิลเดือนนี้", "No bills for this month yet")}</p>}

      {missing.length > 0 && (
        <section className="card space-y-2" data-back-create>
          <h2 className="font-semibold">{t(`สร้างบิลย้อนหลัง (${missing.length} ห้องยังไม่มีบิลเดือนนี้)`, `Make a back bill (${missing.length} rooms have no bill this month)`)}</h2>
          <p className="text-xs text-mute">{t("ใช้เฉพาะห้องที่ไม่เคยออกบิลจริงในเดือนนั้น ระบบเติมค่าจากเดือนก่อนให้ แก้ได้ก่อนบันทึก บิลจะเป็นร่างจนกว่าจะกดออก และลงวันที่ออกจริง", "Only for rooms never billed that month. Last month's values are filled in; it stays a draft until issued, dated the real day.")}</p>
          <ul className="divide-y divide-line">
            {missing.map((r) => {
              const pv = (prevOld ?? []).find((x) => x.room_code === r.code);
              return (
                <li key={r.id}>
                  <details data-back-room={r.code}>
                    <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm"><b>{t("ห้อง", "Room")} {r.code}</b><span className="text-sage">{t("สร้างบิล ›", "Make bill ›")}</span></summary>
                    <form action={legacyCreateAction} className="grid gap-2 pb-3 sm:grid-cols-3">
                      <input type="hidden" name="back" value={`/monthly/bills?month=${month}`} /><input type="hidden" name="month" value={month} /><input type="hidden" name="room" value={r.code} />
                      <label className="label sm:col-span-2">{t("ชื่อผู้เช่า (ของเดือนนั้น)", "Tenant (that month)")}<input name="tenant_name" defaultValue={pv?.tenant_name ?? ""} className="field" /></label>
                      <label className="label">{t("ค่าเช่า", "Rent")}<input name="rent" inputMode="decimal" defaultValue={pv?.rent ?? ""} className="field" /></label>
                      <label className="label">{t("ค่าน้ำ", "Water")}<input name="water" inputMode="decimal" defaultValue={pv?.water ?? ""} className="field" /></label>
                      <label className="label">{t("มิเตอร์ไฟ ครั้งก่อน", "Meter, last")}<input name="electric_prev" inputMode="decimal" defaultValue={pv?.electric_curr ?? ""} className="field" /></label>
                      <label className="label">{t("มิเตอร์ไฟ ครั้งนี้", "Meter, this")}<input name="electric_curr" inputMode="decimal" className="field" /></label>
                      <label className="label">{t("ค่าไฟ (บาท)", "Electricity (THB)")}<input name="electric_amount" inputMode="decimal" className="field" /></label>
                      <label className="label">{t("ค่าส่วนกลาง", "Common fee")}<input name="common_fee" inputMode="decimal" defaultValue={pv?.common_fee ?? ""} className="field" /></label>
                      <label className="label">{t("เหตุผล / หลักฐาน", "Why / evidence")}<input name="reason" required className="field" placeholder={t("เช่น ลืมออกบิลในไฟล์เดิม", "e.g. missing in the old file")} /></label>
                      <button className="btn-primary min-h-11 sm:col-span-3">{t("บันทึกเป็นบิลร่าง", "Save as draft")}</button>
                    </form>
                  </details>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {late.mode === "suggest" && late.rows.length > 0 && (
        <section className="card space-y-1 text-sm">
          <h2 className="font-semibold">{t("ค่าปรับที่แนะนำ (ระบบไม่คิดเอง)", "Suggested late fees (not charged)")}</h2>
          <ul className="divide-y divide-line">
            {late.rows.map((r) => (
              <li key={r.invoice_id} className="flex justify-between gap-2 py-1">
                <Link className="underline" href={`/monthly/bill/${r.invoice_id}`}>{r.room} · {r.invoice_no}</Link>
                <span className="flex flex-wrap items-center justify-end gap-2">
                  <span>{t("เลย", "late")} {r.days_late} {t("วัน", "days")} · ฿{fmtMoney(r.suggested)}</span>
                  {edit && Number(r.suggested) > 0 && (() => {
                    const d = draftFor(r.lease_id);
                    if (!d) return <span className="text-xs text-mute">{t("ยังไม่มีบิลร่างเดือนถัดไป", "No next draft bill yet")}</span>;
                    if (d.invoice_lines.some((x) => x.kind === "late_fee" && x.description.includes(r.invoice_no)))
                      return <span className="rounded-full bg-ok-bg px-2 text-xs text-ok" data-late-added={r.invoice_no}>{t(`ใส่ในบิล ${monthName(d.period_month.slice(0, 7), lang)} แล้ว`, `Added to ${monthName(d.period_month.slice(0, 7), lang)} bill`)}</span>;
                    return (
                      <form action={addLineAction}>
                        <input type="hidden" name="back" value={`/monthly/bills?month=${month}`} />
                        <input type="hidden" name="invoice" value={d.id} /><input type="hidden" name="kind" value="late_fee" />
                        <input type="hidden" name="description" value={lateText(r.invoice_no, r.days_late)} />
                        <input type="hidden" name="amount" value={String(r.suggested)} />
                        <button className="btn min-h-9 text-xs" data-late-add={r.invoice_no}>{t(`เพิ่มลงบิล ${monthName(d.period_month.slice(0, 7), lang)}`, `Add to ${monthName(d.period_month.slice(0, 7), lang)} bill`)}</button>
                      </form>
                    );
                  })()}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-mute">{t("ระบบไม่คิดค่าปรับเอง ถ้าจะเก็บ กดปุ่ม เพิ่มลงบิล เพื่อใส่ในบิลร่างเดือนถัดไปของห้องนั้น (ลบออกได้ก่อนออกบิล)", "Never charged by itself. To charge it, press Add to put it on that room's next draft bill (removable before issue).")}</p>
        </section>
      )}
      {edit && !before && (
        <section id="make" className="card scroll-mt-20 space-y-3 text-sm">
          <h2 className="font-semibold">{t("ออกบิลเดือนนี้", "Bill this month")}</h2>
          <div className="grid grid-cols-2 gap-2">
            <Link href={`/monthly/meters?month=${month}`} className="btn"><Icon name="bolt" className="size-4" />{t("1. จดมิเตอร์", "1. Meters")}</Link>
            <form action={generateBillsAction}><input type="hidden" name="month" value={month} /><button className="btn-primary w-full">{t("สร้างบิลร่างทั้งหมด", "Make all drafts")}</button></form>
          </div>
          {drafts.length > 0 && <Link href={`/monthly/bills/review?month=${month}`} className="btn w-full">{t(`ตรวจร่างทั้งหอ (${drafts.length} ใบ) ก่อนออกจริง`, `Check all ${drafts.length} drafts before issuing`)}</Link>}
          {ready.length > 0 && (
            <IssueAllForm month={month} today={today} maxDate={addDays(today, 31)} count={ready.length} lang={lang} note={t("ห้องที่มีคำเตือนจะยังเป็นร่าง", "Rooms with warnings stay drafts")} />
          )}
          <p className="text-xs text-mute">{t("กดสร้างซ้ำได้ ระบบไม่ออกบิลห้องเดียวกันเดือนเดียวกันซ้ำ", "Safe to press again: one bill per room per month.")}</p>
        </section>
      )}
      {imported.length > 0 && (
        <p className="text-xs text-warn">{t(`บิลนำเข้าจากระบบเดิม ${imported.length} ใบ (${money(imported.reduce((a, b) => a + Number(b.total), 0))}) ยังไม่ยืนยัน ไม่นับเป็นยอดค้าง`, `${imported.length} imported bills (${money(imported.reduce((a, b) => a + Number(b.total), 0))}) are unconfirmed and not counted as owed.`)}</p>
      )}
      {before && !owner && <p className="text-sm text-mute">{t(`ระบบเริ่มออกบิลตั้งแต่ ${monthName(billingFrom!, lang)} เดือนก่อนหน้าดูได้เฉพาะเจ้าของ`, `The system bills from ${monthName(billingFrom!, lang)}; earlier months are owner-only.`)}</p>}
    </div>
  );
}

function Stat({ label, value, sub, tone, muted }: { label: string; value: string; sub?: string; tone?: "ok" | "warn"; muted?: boolean }) {
  const color = muted ? "text-mute !text-lg" : tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : "";
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-panel p-3 shadow-sm">
      <div className="text-xs text-mute">{label}</div>
      <div className={`mt-1 text-2xl font-bold tabular-nums ${color}`}>{value}</div>
      {sub && <div className="mt-0.5 text-xs leading-snug text-mute">{sub}</div>}
    </div>
  );
}

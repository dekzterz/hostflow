import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtMoney } from "@/lib/booking";
import { normalizeRound } from "@/lib/meter";
import { loadAlerts } from "@/lib/alerts-load";
import { dueState, fmtDue } from "@/lib/alerts";
import { Icon, type IconName } from "@/components/Icon";
import { getPropertyImages } from "@/lib/images";
import { cycleMonth } from "@/lib/cycle";

type Overview = {
  rooms: { total: number; daily: number; monthly: number; occupied_today: number; monthly_occupied: number; daily_occupied: number };
  income: { monthly: number; daily: number; daily_channel_fee: number; other: number };
  expenses: number;
  cash_in: { monthly: number; daily: number; deposits_received: number; refunds: number };
  receivable: { monthly: number; monthly_overdue: number; overdue_bills: number; daily: number };
  unconfirmed_import: { bills: number; total: number };
  deposits_held: number; drafts: number;
  todo: { slips: number; checkins: number; tm30_overdue: number; leases_ending: number; leases_expired?: number };
};

type BoardRow = { room_code: string; check_in_date: string; check_out_date: string; guests_count: number; prepared: boolean; status: string };
type Level = { item_id: string; on_hand: number; reserved: number };

/** ภาพรวม: the first screen for everyone (home page "/"). */
export async function OverviewView() {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const cycle = await cycleMonth(supabase, prop.property_id, today);

  const [imgs, alerts, { data: board }, { data: levels }, { data: items }] = await Promise.all([
    getPropertyImages(supabase, prop.property_id),
    loadAlerts(),
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: today, p_to: today }),
    supabase.from("inventory_levels").select("item_id,on_hand,reserved").eq("property_id", prop.property_id),
    supabase.from("inventory_items").select("id,name_th,name_en,unit_th,unit_en").eq("property_id", prop.property_id).eq("active", true),
  ]);
  const banners = alerts.items.filter((a) => a.banner && !a.done);

  const { data: ov } = can(prop, "finance_view")
    ? await supabase.rpc("building_overview", { p_property: prop.property_id, p_month: today })
    : { data: null };
  const o = ov as Overview | null;
  // monthly cycle: read meters (day 24) → check and issue bills (25) → payment due (5)
  const { data: rd } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${cycle}-01`, p_kind: "electric" });
  const round = rd ? normalizeRound(rd as Record<string, unknown>) : null;
  const meterLeft = round ? round.required - round.done : 0;
  const rows = (board ?? []) as BoardRow[];
  const arrivals = rows.filter((r) => r.check_in_date === today && r.status !== "cancelled");
  const departures = rows.filter((r) => r.check_out_date === today && r.status !== "cancelled");
  const lv = new Map(((levels ?? []) as Level[]).map((l) => [l.item_id, l]));
  const dateLabel = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "full", timeZone: "Asia/Bangkok" }).format(new Date());

  const isEn = lang === "en";
  const money = can(prop, "finance_view");
  const canImages = prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings);
  // Rooms by type, this cycle's bills and the rent in active leases: real rows, nothing hard-coded.
  const [{ data: roomRows }, { data: billRows }, { data: leaseRows }] = await Promise.all([
    supabase.from("rooms").select("rental_mode,status").eq("property_id", prop.property_id),
    money ? supabase.from("invoices").select("status,total,paid").eq("property_id", prop.property_id).eq("kind", "monthly").eq("period_month", `${cycle}-01`).neq("status", "void")
      : Promise.resolve({ data: [] as { status: string; total: number; paid: number }[] }),
    money ? supabase.from("leases").select("monthly_rent").eq("property_id", prop.property_id).in("status", ["active", "notice"])
      : Promise.resolve({ data: [] as { monthly_rent: number }[] }),
  ]);
  const byMode = (m: string) => (roomRows ?? []).filter((r) => r.rental_mode === m).length;
  const roomsTotal = (roomRows ?? []).length;
  const issued = (billRows ?? []).filter((b) => b.status !== "draft");
  const draftsN = (billRows ?? []).length - issued.length;
  const billed = issued.reduce((a, b) => a + Number(b.total), 0);
  const collected = issued.reduce((a, b) => a + Number(b.paid), 0);
  const leaseRent = (leaseRows ?? []).reduce((a, l) => a + Number(l.monthly_rent), 0);
  const owed = o ? Number(o.receivable.monthly) + Number(o.receivable.daily) : null;
  const cycleName = new Intl.DateTimeFormat(isEn ? "en-GB" : "th-TH-u-ca-buddhist", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${cycle}-01T00:00:00Z`));

  type Todo = { href: string; icon: IconName; tone: "bad" | "warn" | "info"; text: string; detail?: string };
  const todo: Todo[] = [
    ...banners.map((a) => ({ href: a.href, icon: a.icon, tone: a.tone, text: t(...a.title),
      detail: `${t(...a.detail)}${a.due ? ` · ${dueState(a.due, alerts.now) === "overdue" ? t("เลยกำหนด", "overdue since") : t("ครบกำหนด", "due")} ${fmtDue(a.due, lang)}` : ""}` } as Todo)),
    ...(round && meterLeft > 0 ? [{ href: `/monthly/meters/round?month=${cycle}`, icon: "bolt" as IconName, tone: "info" as const, text: t(`จดมิเตอร์ไฟ ยังเหลือ ${meterLeft} ห้อง`, `${meterLeft} meter(s) still to read`), detail: t(`จดแล้ว ${round.done} / ${round.required} ห้อง`, `${round.done} / ${round.required} read`) }] : []),
    ...(o ? ([
      o.todo.slips > 0 && { href: "/monthly/slips", icon: "card", tone: "warn", text: t(`สลิปรอตรวจ ${o.todo.slips} รายการ`, `${o.todo.slips} slip(s) to check`) },
      o.todo.checkins > 0 && { href: "/tm30", icon: "idcard", tone: "warn", text: t(`ข้อมูลเช็กอินออนไลน์รอตรวจ ${o.todo.checkins} รายการ`, `${o.todo.checkins} online check-in(s) to review`) },
      draftsN > 0 && { href: `/monthly/bills/review?month=${cycle}`, icon: "bill", tone: "info", text: t(`บิลร่างยังไม่ออก ${draftsN} ใบ`, `${draftsN} draft bill(s) not issued`) },
      (o.todo.leases_expired ?? 0) > 0 && { href: "/monthly/review", icon: "calendar", tone: "warn", text: t(`สัญญาหมดแล้วแต่ยังพักอยู่ รอยืนยันการต่อสัญญา ${o.todo.leases_expired} ห้อง`, `${o.todo.leases_expired} tenant(s) still living after the contract ended: confirm renewal`) },
      o.todo.leases_ending > 0 && { href: "/monthly/documents", icon: "calendar", tone: "info", text: t(`สัญญาจะหมด/ย้ายออกใน 30 วัน ${o.todo.leases_ending} ห้อง`, `${o.todo.leases_ending} lease(s) ending within 30 days`) },
    ] as (Todo | false)[]).filter((x): x is Todo => !!x) : []),
  ];
  const prepLeft = arrivals.filter((r) => !r.prepared).length;

  type Short = { href: string; icon: IconName; label: string; show: boolean };
  const shortcuts: Short[] = [
    { href: `/monthly/meters/round?month=${cycle}`, icon: "bolt", label: t("จดมิเตอร์", "Read meters"), show: can(prop, "guests") || money },
    { href: `/monthly/bills?month=${cycle}`, icon: "bill", label: t("ออกบิล", "Issue bills"), show: money },
    { href: `/monthly/bills?month=${cycle}#open`, icon: "wallet", label: t("รับเงิน", "Record payment"), show: money },
    { href: "/monthly/documents", icon: "file", label: t("ดูสัญญา", "Leases"), show: can(prop, "contracts") },
    { href: "/money/expense", icon: "money", label: t("บันทึกรายจ่าย", "Add expense"), show: money },
  ];
  const tone = { bad: "text-bad", warn: "text-warn", info: "text-sage" } as const;

  return (
    <div className="space-y-5">
      {/* Compact header: no big banner, so the numbers and work start right away. */}
      <header className="flex flex-wrap items-center gap-3">
        {imgs.cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imgs.cover} alt={t("รูปหน้าปกของที่พัก", "Property cover photo")} className="h-14 w-20 shrink-0 rounded-xl border border-line object-cover" />
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">{t("ภาพรวม", "Overview")}</h1>
          <p className="text-sm text-mute">{dateLabel}</p>
        </div>
        {!imgs.cover && canImages && (
          <Link href="/settings/images" className="link inline-flex items-center gap-1 text-sm"><Icon name="image" className="size-4" />{t("ใส่รูปหน้าปก", "Add a cover photo")}</Link>
        )}
      </header>

      {/* Shortcuts for the everyday jobs */}
      <nav aria-label={t("ทางลัด", "Shortcuts")} className="grid grid-cols-3 gap-2 sm:grid-cols-5" data-shortcuts>
        {shortcuts.filter((x) => x.show).map((x) => (
          <Link key={x.label} href={x.href} className="card flex min-h-20 flex-col items-center justify-center gap-1.5 p-3 text-center text-sm font-medium">
            <span className="grid size-10 place-items-center rounded-xl bg-sage2 text-sage"><Icon name={x.icon} className="size-5" /></span>
            {x.label}
          </Link>
        ))}
      </nav>

      {/* Key numbers */}
      <section aria-label={t("ตัวเลขสำคัญ", "Key numbers")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-kpis>
        <Link href="/monthly" className="card block" data-kpi="rooms">
          <div className="text-sm text-mute">{t("ห้องทั้งหมด", "All rooms")}</div>
          <div className="mt-1 text-3xl font-semibold tabular-nums">{roomsTotal}</div>
          <div className="mt-1 text-xs leading-relaxed text-mute">{t("รายเดือน", "Monthly")} {byMode("monthly")} · Airbnb {byMode("daily")} · {t("เก็บของ", "Storage")} {byMode("storage")}</div>
        </Link>
        {money && (<>
          <Kpi href={`/monthly/bills?month=${cycle}`} label={t(`ยอดบิลค่าเช่า ${cycleName}`, `Rent bills ${cycleName}`)}
            value={issued.length ? `฿${fmtMoney(billed)}` : t("ยังไม่ออกบิล", "Not billed yet")} small={!issued.length}
            note={`${t("ค่าเช่าตามสัญญา", "Rent in leases")} ฿${fmtMoney(leaseRent)}${issued.length ? ` · ${issued.length} ${t("ใบ", "bills")}` : ""}`} />
          <Kpi label={t("รับชำระแล้ว", "Paid")} value={issued.length ? `฿${fmtMoney(collected)}` : "—"} tone={issued.length ? "ok" : undefined}
            note={issued.length ? t(`ของบิล${cycleName}`, `of ${cycleName} bills`) : t("ยังไม่มีบิลให้รับเงิน", "No bills to collect yet")} />
          <Kpi href={`/monthly/bills?month=${cycle}#open`} label={t("ค้างชำระทั้งหมด", "Owed in total")} value={owed === null ? "—" : `฿${fmtMoney(owed)}`}
            note={o ? (Number(o.receivable.monthly_overdue) > 0 ? t(`เกินกำหนด ฿${fmtMoney(o.receivable.monthly_overdue)} (${o.receivable.overdue_bills} ใบ)`, `Overdue ฿${fmtMoney(o.receivable.monthly_overdue)} (${o.receivable.overdue_bills})`) : t("ไม่มียอดเกินกำหนด", "Nothing overdue")) : undefined}
            tone={o && Number(o.receivable.monthly_overdue) > 0 ? "bad" : owed ? "warn" : undefined} />
        </>)}
      </section>

      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <section className="card space-y-2" aria-labelledby="todo-h" data-todo>
          <h2 id="todo-h" className="font-semibold">{t("งานที่ต้องทำวันนี้", "To do today")}</h2>
          {todo.length ? (
            <ul className="divide-y divide-line">
              {todo.map((x) => (
                <li key={x.href + x.text}>
                  <Link href={x.href} className="flex min-h-12 items-center gap-3 py-2.5 text-sm" role={x.tone === "bad" ? "alert" : undefined}>
                    <Icon name={x.icon} className={`size-5 shrink-0 ${tone[x.tone]}`} />
                    <span className="min-w-0 flex-1"><span className="block font-medium">{x.text}</span>{x.detail && <span className="block text-xs text-mute">{x.detail}</span>}</span>
                    <span aria-hidden className="text-mute">›</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="py-2 text-sm text-mute">{t("วันนี้ไม่มีงานค้าง", "Nothing waiting today")}</p>}
          {alerts.items.length > banners.length && <Link href="/notifications" className="link block text-right text-sm">{t("การแจ้งเตือนทั้งหมด ›", "All notifications ›")}</Link>}
        </section>

        <section className="card space-y-3" aria-labelledby="today-h" data-inout>
          <div className="flex items-center justify-between"><h2 id="today-h" className="font-semibold">{t("เช็กอิน / เช็กเอาต์วันนี้", "Check-in / out today")}</h2><Link href="/calendar" className="link text-sm">{t("ปฏิทิน ›", "Calendar ›")}</Link></div>
          {([["download", t("เช็กอิน 14:00", "Check-in 14:00"), arrivals], ["upload", t("เช็กเอาต์ 12:00", "Check-out 12:00"), departures]] as const).map(([ic, label, list]) => (
            <div key={ic} className="flex items-center gap-3 rounded-xl bg-soft p-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-panel text-sage"><Icon name={ic} /></span>
              <div className="min-w-0 flex-1">
                <div className="text-sm text-mute">{label}</div>
                <div className="text-sm">{list.length ? list.map((r) => `${t("ห้อง", "Room")} ${r.room_code} (${r.guests_count} ${t("คน", "guests")})`).join(" · ") : t("ไม่มี", "None")}</div>
              </div>
              <b className="text-2xl tabular-nums">{list.length}</b>
            </div>
          ))}
          {prepLeft + departures.length > 0 && <Link href="/work" className="link block text-sm">{t(`งานแม่บ้านวันนี้ ${prepLeft + departures.length} งาน ›`, `${prepLeft + departures.length} housekeeping job(s) today ›`)}</Link>}
        </section>
      </div>

      {o && (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card space-y-3">
            <h2 className="font-semibold">{t("การเข้าพักวันนี้", "Occupancy today")}</h2>
            <div className="grid grid-cols-3 gap-2">
              {([[t("ทุกห้องที่ให้เช่า", "All rentable"), o.rooms.occupied_today, o.rooms.total],
                 [t("รายเดือน", "Monthly"), o.rooms.monthly_occupied, o.rooms.monthly],
                 ["Airbnb", o.rooms.daily_occupied, o.rooms.daily]] as const).map(([label, n, total]) => (
                <div key={label} className="rounded-xl bg-soft p-3">
                  <div className="text-xs text-mute">{label}</div>
                  <div className="text-xl font-semibold tabular-nums">{n}<span className="text-sm font-normal text-mute"> / {total}</span></div>
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-panel"><div className="h-full rounded-full bg-chart1" style={{ width: `${total ? Math.round((Number(n) / Number(total)) * 100) : 0}%` }} /></div>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap justify-between gap-2 text-sm">
              <Link href="/deposits" className="link">{t("เงินประกันที่ถืออยู่", "Deposits held")} ฿{fmtMoney(o.deposits_held)} ›</Link>
              <span className="text-mute">{t("รายจ่ายเดือนนี้", "Expenses this month")} ฿{fmtMoney(o.expenses)}</span>
            </div>
            {o.unconfirmed_import.bills > 0 && (
              <p className="rounded-xl bg-soft p-3 text-xs text-mute">{t(`บิลจากระบบเดิมที่ยังไม่ยืนยัน ${o.unconfirmed_import.bills} ใบ ฿${fmtMoney(o.unconfirmed_import.total)} ไม่นับเป็นยอดค้าง`, `${o.unconfirmed_import.bills} unconfirmed old bill(s), ฿${fmtMoney(o.unconfirmed_import.total)}, not counted as owed`)}</p>
            )}
          </section>
          <StockCard items={items ?? []} lv={lv} isEn={isEn} t={t} />
        </div>
      )}
      {!o && <StockCard items={items ?? []} lv={lv} isEn={isEn} t={t} />}
    </div>
  );
}

function StockCard({ items, lv, isEn, t }: { items: { id: string; name_th: string; name_en: string | null }[]; lv: Map<string, Level>; isEn: boolean; t: (a: string, b: string) => string }) {
  return (
    <section className="card" data-stock>
      <div className="mb-2 flex items-center justify-between"><h2 className="font-semibold">{t("สต๊อก Welcome Set", "Welcome Set stock")}</h2><Link href="/stock" className="link text-sm">{t("สต๊อก ›", "Stock ›")}</Link></div>
      {items.length ? (
        <ul className="divide-y divide-line">
          {items.map((i) => {
            const l = lv.get(i.id);
            const onHand = Number(l?.on_hand ?? 0);
            const reserved = Number(l?.reserved ?? 0);
            return (
              <li key={i.id} className="flex items-center justify-between py-2 text-sm">
                <span>{isEn ? i.name_en || i.name_th : i.name_th}</span>
                <span className="text-right"><b className="tabular-nums">{onHand - reserved}</b> {t("พร้อมใช้", "available")}
                  <span className="block text-xs text-mute">{t("จริง", "on hand")} {onHand} · {t("กันไว้", "reserved")} {reserved}</span></span>
              </li>
            );
          })}
        </ul>
      ) : <p className="text-sm text-mute">{t("ยังไม่มีรายการของ", "No items yet")}</p>}
    </section>
  );
}

function Kpi({ label, value, note, tone, href, small }: { label: string; value: string; note?: string; tone?: "ok" | "warn" | "bad"; href?: string; small?: boolean }) {
  const color = tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : "text-ink";
  const body = (
    <>
      <div className="text-sm text-mute">{label}</div>
      <div className={`mt-1 font-semibold tabular-nums ${small ? "text-xl text-mute" : "text-3xl"} ${color}`}>{value}</div>
      {note && <div className="mt-1 text-xs text-mute">{note}</div>}
    </>
  );
  return href ? <Link href={href} className="card block">{body}</Link> : <div className="card">{body}</div>;
}

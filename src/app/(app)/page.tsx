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

type Overview = {
  rooms: { total: number; daily: number; monthly: number; occupied_today: number; monthly_occupied: number; daily_occupied: number };
  income: { monthly: number; daily: number; daily_channel_fee: number; other: number };
  expenses: number;
  cash_in: { monthly: number; daily: number; deposits_received: number; refunds: number };
  receivable: { monthly: number; monthly_overdue: number; overdue_bills: number; daily: number };
  unconfirmed_import: { bills: number; total: number };
  deposits_held: number; drafts: number;
  todo: { slips: number; checkins: number; tm30_overdue: number; leases_ending: number };
};

type BoardRow = { room_code: string; check_in_date: string; check_out_date: string; guests_count: number; prepared: boolean; status: string };
type Level = { item_id: string; on_hand: number; reserved: number };

export default async function Home() {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();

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
  const { data: rd } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${today.slice(0, 7)}-01`, p_kind: "electric" });
  const round = rd ? normalizeRound(rd as Record<string, unknown>) : null;
  const meterLeft = round ? round.required - round.done : 0;
  const rows = (board ?? []) as BoardRow[];
  const arrivals = rows.filter((r) => r.check_in_date === today && r.status !== "cancelled");
  const departures = rows.filter((r) => r.check_out_date === today && r.status !== "cancelled");
  const lv = new Map(((levels ?? []) as Level[]).map((l) => [l.item_id, l]));
  const dateLabel = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "full", timeZone: "Asia/Bangkok" }).format(new Date());

  const isEn = lang === "en";
  const canImages = prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings);
  const income = o ? Number(o.income.monthly) + Number(o.income.daily) + Number(o.income.other) : 0;
  const owed = o ? Number(o.receivable.monthly) + Number(o.receivable.daily) : 0;
  type Todo = { href: string; icon: IconName; tone: "warn" | "info"; text: string };
  const todo: Todo[] = o
    ? ([
        o.todo.slips > 0 && { href: "/monthly/slips", icon: "card", tone: "warn", text: t(`สลิปรอตรวจ ${o.todo.slips} รายการ`, `${o.todo.slips} slip(s) to check`) },
        o.todo.checkins > 0 && { href: "/tm30", icon: "idcard", tone: "warn", text: t(`ข้อมูลเช็กอินออนไลน์รอตรวจ ${o.todo.checkins} รายการ`, `${o.todo.checkins} online check-in(s) to review`) },
        o.drafts > 0 && { href: `/monthly/bills?month=${today.slice(0, 7)}`, icon: "bill", tone: "info", text: t(`บิลร่างยังไม่ออก ${o.drafts} ใบ`, `${o.drafts} draft bill(s) not issued`) },
        o.todo.leases_ending > 0 && { href: "/monthly", icon: "calendar", tone: "info", text: t(`สัญญาจะหมด/ย้ายออกใน 30 วัน ${o.todo.leases_ending} ห้อง`, `${o.todo.leases_ending} lease(s) ending within 30 days`) },
      ] as (Todo | false)[]).filter((x): x is Todo => !!x)
    : [];

  const prepLeft = arrivals.filter((r) => !r.prepared).length;
  const glance: { href: string; icon: IconName; label: string; value: string; n: number }[] = [
    ...(round && round.required > 0
      ? [{ href: "/rooms?f=nometer", icon: "bolt" as IconName, label: t("ยังไม่จดมิเตอร์", "Not metered"), value: `${meterLeft}`, n: meterLeft }]
      : []),
    { href: "/calendar", icon: "bed", label: t("เข้า / ออก วันนี้", "In / out today"), value: `${arrivals.length} / ${departures.length}`, n: arrivals.length + departures.length },
    { href: "/work", icon: "sparkle", label: t("งานแม่บ้านวันนี้", "Housekeeping today"), value: `${prepLeft + departures.length}`, n: prepLeft + departures.length },
    ...(o ? [{ href: "/monthly", icon: "calendar" as IconName, label: t("สัญญาใกล้หมด", "Leases ending"), value: `${o.todo.leases_ending}`, n: o.todo.leases_ending }] : []),
  ];

  return (
    <div className="space-y-5">
      {/* The cover photo is shown as it is: no dark overlay and no text on top (photos often carry the name already). */}
      <header className="space-y-4">
        {imgs.cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imgs.cover} alt={t("รูปหน้าปกของที่พัก", "Property cover photo")}
            className="aspect-[16/9] w-full rounded-2xl border border-line object-cover shadow-sm sm:aspect-[16/7] lg:aspect-[16/5]" />
        )}
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
          <div className="min-w-0">
            <p className="text-sm font-medium text-sage">{t("ยินดีต้อนรับกลับ", "Welcome back")}</p>
            <h1 className="text-2xl font-semibold tracking-tight">{t("ภาพรวม", "Overview")}</h1>
            <p className="text-sm text-mute">{dateLabel}{!imgs.cover && <> · {prop.name}</>}</p>
          </div>
          {!imgs.cover && canImages && (
            <Link href="/settings/images" className="link inline-flex items-center gap-1 text-sm"><Icon name="image" className="size-4" />{t("ใส่รูปหน้าปกของที่พัก", "Add a cover photo")} ›</Link>
          )}
        </div>
      </header>

      {/* Visual alerts: colour + icon + words + due time, never sound alone (the owner relies on what is on screen). */}
      {banners.length > 0 && (
        <section className="space-y-2" aria-label={t("เรื่องที่ต้องรู้ตอนนี้", "Needs attention now")}>
          {banners.map((a) => (
            <Alert key={a.key} href={a.href} tone={a.tone} icon={a.icon} title={t(...a.title)}
              detail={`${t(...a.detail)}${a.due ? ` · ${dueState(a.due, alerts.now) === "overdue" ? t("เลยกำหนด", "overdue since") : t("ครบกำหนด", "due")} ${fmtDue(a.due, lang)}` : ""}`} />
          ))}
          <Link href="/notifications" className="block text-right text-sm text-sage">{t("ดูการแจ้งเตือนทั้งหมด ›", "All notifications ›")}</Link>
        </section>
      )}

      {/* At-a-glance work for today: each tile opens the page where the work is done. */}
      <section aria-label={t("งานที่ต้องดูวันนี้", "Today at a glance")} className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {glance.map((g) => (
          <Link key={g.href} href={g.href} className="card flex items-center gap-3 p-3 transition hover:border-sage">
            <span className={`grid size-10 shrink-0 place-items-center rounded-xl ${g.n > 0 ? "hero" : "bg-soft text-mute"}`}><Icon name={g.icon} className="size-5" /></span>
            <span className="min-w-0">
              <span className="block text-xs leading-snug text-mute">{g.label}</span>
              <span className="block text-2xl font-semibold leading-tight">{g.value}</span>
            </span>
          </Link>
        ))}
      </section>

      {o && (
        <section className="space-y-3" aria-label={t("ภาพรวมอาคาร", "Building overview")}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label={t("รายได้เดือนนี้", "Income this month")} value={`฿${fmtMoney(income)}`}
              note={`${t("รายเดือน", "Monthly")} ${fmtMoney(o.income.monthly)} · ${t("รายวัน", "Daily")} ${fmtMoney(o.income.daily)}`} />
            <Kpi label={t("เงินที่รับจริง", "Cash received")} value={`฿${fmtMoney(Number(o.cash_in.monthly) + Number(o.cash_in.daily))}`}
              note={t("ไม่รวมเงินประกัน", "Excl. deposits")} tone="ok" />
            <Kpi href="/monthly" label={t("ค้างรับ", "Still to collect")} value={`฿${fmtMoney(owed)}`}
              note={`${t("เลยกำหนด", "Overdue")} ฿${fmtMoney(o.receivable.monthly_overdue)} (${o.receivable.overdue_bills})`}
              tone={Number(o.receivable.monthly_overdue) > 0 ? "bad" : "warn"} />
            <Kpi label={t("ค่าใช้จ่าย", "Expenses")} value={`฿${fmtMoney(o.expenses)}`} />
          </div>
          {o.unconfirmed_import.bills > 0 && (
            <p className="rounded-lg bg-warn-bg p-3 text-sm text-warn">{t(`บิลนำเข้าจากระบบเดิมที่ยังไม่ยืนยัน ${o.unconfirmed_import.bills} ใบ ฿${fmtMoney(o.unconfirmed_import.total)} (ยังไม่นับเป็นยอดค้างรับ)`, `${o.unconfirmed_import.bills} unconfirmed imported bill(s), ฿${fmtMoney(o.unconfirmed_import.total)} (not counted as owed)`)}</p>
          )}
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="card space-y-3">
          <h2 className="font-semibold">{t("วันนี้", "Today")}</h2>
          <div className="grid grid-cols-2 gap-2">
            {([["download", t("เช็กอิน", "Check-ins"), arrivals],
               ["upload", t("เช็กเอาต์", "Check-outs"), departures]] as const).map(([ic, label, list]) => (
              <div key={ic} className="flex items-center gap-3 rounded-lg bg-soft p-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-panel text-sage"><Icon name={ic} /></span>
                <div className="min-w-0">
                  <div className="text-xs text-mute">{label} {ic === "download" ? "14:00" : "12:00"}</div>
                  <div className="text-2xl font-semibold leading-tight">{list.length}</div>
                  {list.length > 0 && <div className="truncate text-xs text-mute">{t("ห้อง", "Room")} {list.map((r) => r.room_code).join(", ")}</div>}
                </div>
              </div>
            ))}
          </div>
          {todo.length > 0 && (
            <ul className="divide-y divide-line">
              {todo.map((x) => (
                <li key={x.href + x.icon}>
                  <Link href={x.href} className="flex min-h-12 items-center gap-3 py-2 text-sm">
                    <Icon name={x.icon} className={`size-5 shrink-0 ${x.tone === "warn" ? "text-warn" : "text-sage"}`} />
                    <span className="flex-1">{x.text}</span>
                    <span aria-hidden className="text-mute">›</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {todo.length === 0 && arrivals.length + departures.length === 0 && <p className="text-sm text-mute">{t("วันนี้ยังไม่มีงานค้าง", "Nothing waiting today")}</p>}
        </section>

        <div className="space-y-4">
          {round && round.required > 0 && (
            <section className="card">
              <div className="flex items-center gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-sage2 text-sage"><Icon name="bolt" /></span>
                <div className="min-w-0 flex-1">
                  <h2 className="font-semibold">{t("จดมิเตอร์ไฟเดือนนี้", "Meter reading this month")}</h2>
                  <p className="text-sm text-mute">{t(`จดแล้ว ${round.done} / ${round.required} ห้อง`, `${round.done} / ${round.required} rooms read`)}</p>
                </div>
                <Link href="/monthly/meters/round" className="btn-primary">{meterLeft > 0 ? t("จดต่อ", "Continue") : t("ดู", "Open")}</Link>
              </div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuemin={0} aria-valuemax={round.required} aria-valuenow={round.done}>
                <div className="h-full rounded-full bg-chart1" style={{ width: `${Math.round((round.done / round.required) * 100)}%` }} />
              </div>
            </section>
          )}
          {o && (
            <section className="card">
              <h2 className="mb-3 font-semibold">{t("สถานะห้องพัก", "Room status")}</h2>
              <div className="grid grid-cols-3 gap-2">
                {([[t("มีคนพักวันนี้", "Occupied today"), o.rooms.occupied_today, o.rooms.total],
                   [t("รายเดือน", "Monthly"), o.rooms.monthly_occupied, o.rooms.monthly],
                   [t("รายวัน", "Daily"), o.rooms.daily_occupied, o.rooms.daily]] as const).map(([label, n, total]) => (
                  <div key={label} className="rounded-lg bg-soft p-3">
                    <div className="text-xs text-mute">{label}</div>
                    <div className="text-xl font-semibold">{n}<span className="text-sm font-normal text-mute"> / {total}</span></div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-panel"><div className="h-full rounded-full bg-chart1" style={{ width: `${total ? Math.round((Number(n) / Number(total)) * 100) : 0}%` }} /></div>
                  </div>
                ))}
              </div>
              <Link href="/deposits" className="mt-3 flex justify-between rounded-lg border border-line p-3 text-sm"><span>{t("เงินประกันที่ถืออยู่ (ไม่ใช่รายได้)", "Deposits held (not income)")}</span><b>฿{fmtMoney(o.deposits_held)}</b></Link>
              <span className="mt-2 flex justify-end gap-4 text-sm"><Link href="/report/range" className="text-sage">{t("ตามช่วงวันที่ ›", "By date range ›")}</Link><Link href="/report" className="text-sage">{t("รายงานทั้งปี ›", "Yearly report ›")}</Link></span>
            </section>
          )}
        </div>
      </div>

      <section className="card">
        <h2 className="mb-3 font-semibold">{t("สต๊อก Welcome Set", "Welcome Set stock")}</h2>
        {items?.length ? (
          <ul className="divide-y divide-line">
            {items.map((i) => {
              const l = lv.get(i.id);
              const onHand = Number(l?.on_hand ?? 0);
              const reserved = Number(l?.reserved ?? 0);
              return (
                <li key={i.id} className="flex items-center justify-between py-2 text-sm">
                  <span>{isEn ? i.name_en || i.name_th : i.name_th}</span>
                  <span className="text-right">
                    <b>{onHand - reserved}</b> {t("พร้อมใช้", "available")}
                    <span className="block text-xs text-mute">
                      {t("จริง", "on hand")} {onHand} · {t("กันไว้", "reserved")} {reserved}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-mute">{t("ยังไม่มีรายการของ", "No items yet")}</p>
        )}
      </section>
    </div>
  );
}

const TONE = {
  bad: "border-bad bg-bad-bg text-bad",
  warn: "border-warn/40 bg-warn-bg text-warn",
  info: "border-line bg-sage2 text-sage",
} as const;

/** A tappable alert: colour, icon and words together, so it never relies on colour or sound alone. */
function Alert({ href, tone, icon, title, detail }: { href: string; tone: keyof typeof TONE; icon: IconName; title: string; detail: string }) {
  return (
    <Link href={href} role={tone === "bad" ? "alert" : undefined} className={`group flex items-center gap-3 rounded-xl border-[1.5px] p-3.5 shadow-sm transition-shadow hover:shadow-md ${TONE[tone]}`}>
      <Icon name={icon} className="size-6 shrink-0" />
      <span className="min-w-0 flex-1">
        <b className="block text-sm">{title}</b>
        <span className="block text-sm opacity-95">{detail}</span>
      </span>
      <span aria-hidden className="transition-transform group-hover:translate-x-0.5">›</span>
    </Link>
  );
}

function Kpi({ label, value, note, tone, href }: { label: string; value: string; note?: string; tone?: "ok" | "warn" | "bad"; href?: string }) {
  const color = tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : "text-ink";
  const body = (
    <>
      <div className="text-xs text-mute">{label}</div>
      <div className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</div>
      {note && <div className="mt-1 text-xs text-mute">{note}</div>}
    </>
  );
  return href ? <Link href={href} className="card block">{body}</Link> : <div className="card">{body}</div>;
}

import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { addDays, fmtMoney } from "@/lib/booking";
import { billingReady, cycleStep, normalizeRound } from "@/lib/meter";
import { Icon } from "@/components/Icon";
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

  const [imgs, { data: board }, { data: levels }, { data: items }, { data: opening }] = await Promise.all([
    getPropertyImages(supabase, prop.property_id),
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: today, p_to: today }),
    supabase.from("inventory_levels").select("item_id,on_hand,reserved").eq("property_id", prop.property_id),
    supabase.from("inventory_items").select("id,name_th,name_en,unit_th,unit_en").eq("property_id", prop.property_id).eq("active", true),
    supabase.from("stock_counts").select("id").eq("property_id", prop.property_id).eq("is_opening", true).eq("status", "confirmed").limit(1),
  ]);

  const { data: ov } = can(prop, "finance_view")
    ? await supabase.rpc("building_overview", { p_property: prop.property_id, p_month: today })
    : { data: null };
  const o = ov as Overview | null;
  const { data: tm } = can(prop, "tm30")
    ? await supabase.rpc("tm30_people", { p_property: prop.property_id, p_from: addDays(today, -1) })
    : { data: [] };
  const tmOpen = ((tm ?? []) as { status: string; check_in: string; arrived_at: string | null }[])
    .filter((x) => x.status !== "reported" && (x.arrived_at !== null || x.check_in <= addDays(today, 1)));
  const tmLate = tmOpen.filter((x) => x.status === "overdue").length;
  // monthly cycle: read meters (day 24) → check and issue bills (25) → payment due (5)
  const { data: rd } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${today.slice(0, 7)}-01`, p_kind: "electric" });
  const round = rd ? normalizeRound(rd as Record<string, unknown>) : null;
  const step = round && round.required > 0 ? cycleStep(Number(today.slice(8)), round) : null;
  const meterLeft = round ? round.required - round.done : 0;
  const rows = (board ?? []) as BoardRow[];
  const arrivals = rows.filter((r) => r.check_in_date === today && r.status !== "cancelled");
  const departures = rows.filter((r) => r.check_out_date === today && r.status !== "cancelled");
  const lv = new Map(((levels ?? []) as Level[]).map((l) => [l.item_id, l]));
  const dateLabel = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "full", timeZone: "Asia/Bangkok" }).format(new Date());

  return (
    <div className="space-y-4">
      <header className="relative overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-sage2 via-panel to-soft">
        {imgs.cover && (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imgs.cover} alt="" className="absolute inset-0 size-full object-cover" />
            <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/25 to-transparent" />
          </>
        )}
        <div className={`relative flex min-h-36 flex-col justify-end p-5 ${imgs.cover ? "min-h-48 text-white" : ""}`}>
          <p className={`text-sm ${imgs.cover ? "text-white/85" : "text-mute"}`}>{dateLabel}</p>
          <h1 className="text-2xl font-semibold">{t("วันนี้", "Today")} · {prop.name}</h1>
          {!imgs.cover && (prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings)) && (
            <Link href="/settings/images" className="mt-2 inline-flex items-center gap-1 self-start text-sm text-sage"><Icon name="image" className="size-4" />{t("ใส่รูปหน้าปกของที่พัก ›", "Add a cover photo ›")}</Link>
          )}
        </div>
      </header>

      {o && (
        <section className="space-y-3" aria-label={t("ภาพรวมอาคาร", "Building overview")}>
          <div className="grid grid-cols-3 gap-2 text-center">
            {([["home", t("มีคนพักวันนี้", "Occupied today"), o.rooms.occupied_today, o.rooms.total],
               ["building", t("รายเดือน", "Monthly"), o.rooms.monthly_occupied, o.rooms.monthly],
               ["bed", t("รายวัน", "Daily"), o.rooms.daily_occupied, o.rooms.daily]] as const).map(([ic, label, n, total]) => (
              <div key={ic} className="card p-3">
                <span className="mx-auto mb-1 grid size-9 place-items-center rounded-full bg-sage2 text-sage"><Icon name={ic} /></span>
                <div className="text-xs text-mute">{label}</div>
                <div className="text-2xl font-semibold">{n}<span className="text-base text-mute">/{total}</span></div>
                <div className="mx-auto mt-2 h-1.5 w-full overflow-hidden rounded-full bg-soft"><div className="h-full rounded-full bg-sage" style={{ width: `${total ? Math.round((Number(n) / Number(total)) * 100) : 0}%` }} /></div>
              </div>
            ))}
          </div>
          <div className="card space-y-2 text-sm">
            <h2 className="font-semibold">{t("เดือนนี้ทั้งอาคาร", "This month, whole building")}</h2>
            <dl className="grid grid-cols-2 gap-2">
              <div className="rounded-xl bg-sage2 p-3"><dt className="text-xs">{t("รายได้ (ค่าเช่า+ห้องรายวัน)", "Income (rent + daily)")}</dt><dd className="text-lg font-semibold">฿{fmtMoney(Number(o.income.monthly) + Number(o.income.daily) + Number(o.income.other))}</dd>
                <dd className="text-xs text-mute">{t("รายเดือน", "monthly")} {fmtMoney(o.income.monthly)} · {t("รายวัน", "daily")} {fmtMoney(o.income.daily)}</dd></div>
              <div className="rounded-xl bg-soft p-3"><dt className="text-xs">{t("ค่าใช้จ่าย", "Expenses")}</dt><dd className="text-lg font-semibold">฿{fmtMoney(o.expenses)}</dd></div>
              <div className="rounded-xl bg-soft p-3"><dt className="text-xs">{t("เงินที่รับจริง", "Cash received")}</dt><dd className="text-lg font-semibold">฿{fmtMoney(Number(o.cash_in.monthly) + Number(o.cash_in.daily))}</dd>
                <dd className="text-xs text-mute">{t("ไม่รวมเงินประกัน", "excl. deposits")}</dd></div>
              <Link href="/monthly" className={`rounded-xl p-3 ${Number(o.receivable.monthly_overdue) > 0 ? "bg-bad-bg text-bad" : "bg-warn-bg text-warn"}`}><dt className="text-xs">{t("ค้างรับ", "Still to collect")}</dt><dd className="text-lg font-semibold">฿{fmtMoney(Number(o.receivable.monthly) + Number(o.receivable.daily))}</dd>
                <dd className="text-xs">{t("เลยกำหนด", "overdue")} {fmtMoney(o.receivable.monthly_overdue)} ({o.receivable.overdue_bills})</dd></Link>
            </dl>
            <Link href="/deposits" className="flex justify-between rounded-xl border border-line p-3"><span>{t("เงินประกันที่ถืออยู่ (ไม่ใช่รายได้)", "Deposits held (not income)")}</span><b>฿{fmtMoney(o.deposits_held)}</b></Link>
            {o.unconfirmed_import.bills > 0 && (
              <p className="rounded-xl bg-warn-bg p-2 text-warn">{t(`บิลนำเข้าจากระบบเดิมที่ยังไม่ยืนยัน ${o.unconfirmed_import.bills} ใบ ฿${fmtMoney(o.unconfirmed_import.total)} (ยังไม่นับเป็นยอดค้างรับ)`, `${o.unconfirmed_import.bills} unconfirmed imported bill(s), ฿${fmtMoney(o.unconfirmed_import.total)} (not counted as owed)`)}</p>
            )}
            <span className="flex justify-end gap-3"><Link href="/report/range" className="text-sage">{t("ตามช่วงวันที่ ›", "By date range ›")}</Link><Link href="/report" className="text-sage">{t("รายงานการเงินทั้งปี ›", "Yearly report ›")}</Link></span>
          </div>
          {(o.todo.slips + o.todo.checkins + o.todo.leases_ending + o.drafts) > 0 && (
            <ul className="card space-y-1 text-sm">
              {o.todo.slips > 0 && <li><Link href="/monthly/slips" className="text-warn">💳 {t(`สลิปรอตรวจ ${o.todo.slips} รายการ ›`, `${o.todo.slips} slip(s) to check ›`)}</Link></li>}
              {o.todo.checkins > 0 && <li><Link href="/tm30" className="text-warn">🪪 {t(`ข้อมูลเช็กอินออนไลน์รอตรวจ ${o.todo.checkins} รายการ ›`, `${o.todo.checkins} online check-in(s) to review ›`)}</Link></li>}
              {o.drafts > 0 && <li><Link href={`/monthly/bills?month=${today.slice(0, 7)}`}>🧾 {t(`บิลร่างยังไม่ออก ${o.drafts} ใบ ›`, `${o.drafts} draft bill(s) not issued ›`)}</Link></li>}
              {o.todo.leases_ending > 0 && <li><Link href="/monthly">📅 {t(`สัญญาจะหมด/ย้ายออกใน 30 วัน ${o.todo.leases_ending} ห้อง ›`, `${o.todo.leases_ending} lease(s) ending within 30 days ›`)}</Link></li>}
            </ul>
          )}
        </section>
      )}

      {!opening?.length && (
        <Link href="/stock/count" className="block rounded-2xl bg-warn-bg p-4 text-sm text-warn">
          {t(
            "ยังไม่ได้ยืนยันยอดสต๊อกตั้งต้น ตัวเลขสต๊อกด้านล่างจะเป็น 0 จนกว่าจะนับของจริงและยืนยัน แตะที่นี่เพื่อนับสต๊อกตั้งต้น ›",
            "Opening stock is not confirmed yet. Stock below stays 0 until a real count is confirmed. Tap here to count it ›",
          )}
        </Link>
      )}

      {step && (step === "read" || step === "bill") && meterLeft > 0 && (
        <Link href="/monthly/meters/round" className="block rounded-2xl bg-warn-bg p-4 text-sm text-warn">
          📸 <b>{t("ถึงรอบจดมิเตอร์", "Meter reading is due")}</b> · {t(`จดแล้ว ${round!.done} จาก ${round!.required} ห้อง เหลือ ${meterLeft} ห้อง แตะเพื่อจดต่อ ›`, `${round!.done} of ${round!.required} rooms read, ${meterLeft} to go. Tap to continue ›`)}
        </Link>
      )}
      {step === "bill" && round && billingReady(round) && round.bills && round.bills.draft > 0 && (
        <Link href={`/monthly/bills?month=${today.slice(0, 7)}`} className="block rounded-2xl bg-sage2 p-4 text-sm">
          🧾 <b>{t("ถึงรอบตรวจและออกบิล", "Time to check and issue bills")}</b> · {t(`บิลร่าง ${round.bills.draft} ใบ รอตรวจ ›`, `${round.bills.draft} draft bill(s) to check ›`)}
        </Link>
      )}
      {step === "due" && o && Number(o.receivable.monthly) > 0 && (
        <Link href="/monthly" className="block rounded-2xl bg-soft p-4 text-sm">
          💰 {t(`ครบกำหนดชำระวันที่ ${round!.due_day} · ยังค้างรับ ฿${fmtMoney(o.receivable.monthly)} ›`, `Payment due on the ${round!.due_day}th · ฿${fmtMoney(o.receivable.monthly)} still to collect ›`)}
        </Link>
      )}

      {tmOpen.length > 0 && (
        <Link href="/tm30" className={`block rounded-2xl p-4 text-sm ${tmLate ? "bg-bad-bg text-bad" : "bg-warn-bg text-warn"}`}>
          {tmLate
            ? t(`ตม.30 เลยกำหนด 24 ชม. แล้ว ${tmLate} คน แตะเพื่อดู ›`, `${tmLate} TM.30 report(s) are past 24 hours. Tap to open ›`)
            : t(`ตม.30 ต้องแจ้ง ${tmOpen.length} คน (วันนี้–พรุ่งนี้) แตะเพื่อดู ›`, `${tmOpen.length} TM.30 report(s) due today–tomorrow. Tap to open ›`)}
        </Link>
      )}

      <div className="grid grid-cols-2 gap-3">
        {([["download", t("เช็กอินวันนี้", "Check-ins today"), arrivals],
           ["upload", t("เช็กเอาต์วันนี้", "Check-outs today"), departures]] as const).map(([ic, label, list]) => (
          <div key={ic} className="card flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-sage2 text-sage"><Icon name={ic} className="size-6" /></span>
            <div className="min-w-0">
              <div className="text-sm text-mute">{label}</div>
              <div className="text-3xl font-semibold leading-tight">{list.length}</div>
              {list.length > 0 && <div className="truncate text-xs text-mute">{t("ห้อง", "Room")} {list.map((r) => r.room_code).join(", ")}</div>}
            </div>
          </div>
        ))}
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
                  <span>{lang === "en" ? i.name_en || i.name_th : i.name_th}</span>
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

      <p className="text-xs text-mute">
        {t(
          "เวอร์ชัน Phase 2A (ทดลอง): ห้องรายวัน + รายเดือน บิล เงินประกัน เช็กอินออนไลน์ ตม.30 และนำเข้าข้อมูล",
          "Phase 2A build (test): daily + monthly rooms, bills, deposits, online check-in, TM.30 and import.",
        )}
      </p>
    </div>
  );
}

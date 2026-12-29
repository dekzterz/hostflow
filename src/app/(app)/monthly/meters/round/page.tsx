import Link from "next/link";
import { MonthPicker } from "@/components/MonthPicker";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { monthName, shiftMonth } from "@/lib/rent";
import { fmtMoney } from "@/lib/booking";
import { FLAG_TEXT, GROUPS, STATE_TEXT, billingReady, costRate, groupOf, nextRoom, normalizeRound, unitCost } from "@/lib/meter";
import { generateBillsAction } from "../../actions";
import { cycleMonth, pickMonth, meterRound } from "@/lib/cycle";

/** Monthly walk-round on the phone: progress, rooms still to read, then the draft bills. */
export default async function MeterRound({ searchParams }: PageProps<"/monthly/meters/round">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const cycle = await cycleMonth(supabase, prop.property_id, today);
  const month = pickMonth(sp.month, cycle, cycle);
  const seeCost = can(prop, "finance_view");
  const [{ data, error }, { data: utility }, { data: rates }] = await Promise.all([
    meterRound(supabase, prop.property_id, month),
    seeCost ? supabase.from("utility_bills").select("period_month,units,amount").eq("property_id", prop.property_id).eq("kind", "electric")
      .is("voided_at", null).gt("units", 0).lte("period_month", `${month}-01`).order("period_month", { ascending: false }).limit(1) : { data: null },
    seeCost ? supabase.from("properties").select("electric_cost_rate").eq("id", prop.property_id).maybeSingle() : { data: null },
  ]);
  if (error || !data) return <p className="err">{error?.message ?? "error"}</p>;
  const r = normalizeRound(data as Record<string, unknown>);
  const next = nextRoom(r.rooms, null);
  const pct = r.required ? Math.round((r.done / r.required) * 100) : 0;
  const allDone = r.required > 0 && r.done === r.required;
  const billDone = billingReady(r);
  const bpct = r.billing_required ? Math.round((r.billing_done / r.billing_required) * 100) : 0;
  // Rooms without a tenant bill (Airbnb, storage): what their electricity costs the owner
  const cost = seeCost ? costRate(month, utility ?? [], rates?.electric_cost_rate) : null;
  const about = cost && cost.from !== "bill" ? t("ประมาณ ", "about ") : "";
  const flagged = r.rooms.filter((x) => x.flag);
  const canBill = can(prop, "finance_edit") && (!r.billing_from || month >= r.billing_from);
  const totalAmount = r.rooms.reduce((s, x) => s + (x.amount ?? 0), 0);
  // Excel cycle: the bill for this month is read and issued in the month before, and due in this month
  const m = Number(month.slice(5));
  const pm = Number(shiftMonth(month, -1).slice(5));

  return (
    <div className="space-y-4">
      <Link href="/monthly/rent" className="text-sm text-sage">← {t("จัดการค่าเช่าประจำเดือน", "Monthly rent")}</Link>
      <h1 className="text-2xl font-semibold"><Icon name="camera" className="inline size-[1.1em] align-[-0.15em]" /> {t("จดมิเตอร์ไฟทั้งอาคาร", "Electric meter round (whole building)")}</h1>
      <Notice sp={sp} lang={lang} />
      <Link href={`/monthly/meters/sheet?month=${month}`} className="hidden items-center gap-2 rounded-xl border border-line bg-panel p-3 text-sm text-sage md:flex">
        <Icon name="bill" className="size-5" />{t("ใช้คอมพิวเตอร์? จดแบบตาราง พิมพ์ทุกห้องในหน้าเดียว ›", "On a computer? Use the meter sheet: every room on one page ›")}
      </Link>
      <MonthPicker month={month} current={cycle} max={cycle} base="/monthly/meters/round" lang={lang} />

      <section className="card space-y-2">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-mute">{t("จดแล้ว", "Read")}</span>
          <span><b className="text-2xl">{r.done}</b> / {r.required} {t("ห้อง", "rooms")}</span>
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("ความคืบหน้า", "Progress")}>
          <div className="h-full bg-sage" style={{ width: `${pct}%` }} />
        </div>
        <div className="flex items-baseline justify-between text-xs">
          <span className="text-mute">{t("ห้องที่ต้องออกบิล (เช่ารายเดือน)", "Rooms to bill (monthly)")}</span>
          <span className={billDone ? "text-sage" : ""}>{billDone ? "✓ " : ""}{r.billing_done} / {r.billing_required}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuenow={bpct} aria-valuemin={0} aria-valuemax={100} aria-label={t("ความคืบหน้าห้องที่ต้องออกบิล", "Billing rooms progress")}>
          <div className="h-full bg-sage/70" style={{ width: `${bpct}%` }} />
        </div>
        {r.needs_opening > 0 && <p className="rounded-xl bg-warn-bg p-2 text-xs text-warn">{t(`รอบันทึกเลขตั้งต้น ${r.needs_opening} ห้อง: เลขแรกที่จดจะเป็นเลขตั้งต้น ระบบไม่สร้างตัวเลขเอง`, `${r.needs_opening} room(s) need an opening number: the first number read becomes the opening number (nothing is made up)`)}</p>}
        <p className="text-xs text-mute">
          {t(`บิลเดือน${monthName(month, lang)}: จดวันที่ ${r.read_day}/${pm} · ตรวจและออกบิลวันที่ ${r.bill_day}/${pm} · ครบกำหนดชำระ ${r.due_day}/${m}`,
             `Bills for ${monthName(month, lang)}: read on ${r.read_day}/${pm} · check and issue bills on ${r.bill_day}/${pm} · due ${r.due_day}/${m}`)}
        </p>
        {next ? (
          <Link href={`/monthly/meters/round/${next.room_id}?month=${month}`} className="btn-primary block w-full py-4 text-center text-base">
            {r.done === 0 ? t(`เริ่มจด ห้อง ${next.code} ›`, `Start: room ${next.code} ›`) : t(`จดต่อ ห้อง ${next.code} ›`, `Continue: room ${next.code} ›`)}
          </Link>
        ) : allDone ? (
          <p className="rounded-xl bg-sage2 p-3 text-sm">✓ {t("จดครบทุกห้องแล้ว", "Every room is read")}</p>
        ) : null}
      </section>

      {billDone && r.bills && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold"><Icon name="bill" className="inline size-[1.1em] align-[-0.15em]" /> {t("บิลเดือนนี้", "This month's bills")}</h2>
          {r.bills.draft + r.bills.issued > 0 ? (
            <>
              <p>{t(`บิลร่าง ${r.bills.draft} ใบ (ต้องตรวจ ${r.bills.needs_review}) · ออกแล้ว ${r.bills.issued} ใบ`, `${r.bills.draft} draft(s) (${r.bills.needs_review} to check) · ${r.bills.issued} issued`)}</p>
              <Link href={`/monthly/bills?month=${month}`} className="btn-primary block w-full text-center">{t("ตรวจและออกบิล ›", "Check and issue bills ›")}</Link>
            </>
          ) : canBill ? (
            <form action={generateBillsAction}>
              <input type="hidden" name="month" value={month} />
              <button className="btn-primary w-full">{t("สร้างบิลร่างทุกห้อง", "Make draft bills for every room")}</button>
              <p className="mt-1 text-xs text-mute">{t("ยังไม่ออกบิลจริง ตรวจก่อนได้", "Not issued yet; you check them first")}</p>
            </form>
          ) : (
            <p className="text-mute">{r.billing_from && month < r.billing_from
              ? t(`เดือนนี้ออกบิลในระบบเดิม (ระบบเริ่มออกบิล ${monthName(r.billing_from, lang)})`, `This month was billed in the old system (the system bills from ${monthName(r.billing_from, lang)})`)
              : t("ผู้ดูแลการเงินจะสร้างบิล", "Finance staff will make the bills")}</p>
          )}
          {totalAmount > 0 && <p className="text-xs text-mute">{t("ค่าไฟรวมจากเลขที่จด", "Electricity from these readings")} ฿{totalAmount.toLocaleString()}</p>}
        </section>
      )}

      {flagged.length > 0 && (
        <section className="card space-y-1 text-sm" aria-label={t("ห้องที่ควรตรวจ", "Rooms to check")}>
          <h2 className="font-semibold text-warn">⚠ {t(`ควรตรวจ ${flagged.length} ห้อง`, `${flagged.length} room(s) to check`)}</h2>
          {flagged.map((x) => (
            <Link key={x.room_id} href={`/monthly/meters/round/${x.room_id}?month=${month}`} className="flex justify-between py-1">
              <span>{t("ห้อง", "Room")} {x.code}: {t(...FLAG_TEXT[x.flag!])}</span><span className="text-sage">›</span>
            </Link>
          ))}
        </section>
      )}

      {GROUPS.map((g) => {
        const list = r.rooms.filter((x) => groupOf(x.mode) === g.key);
        if (!list.length) return null;
        const read = list.filter((x) => x.reading_id).length;
        const own = g.key === "monthly" ? [] : list.filter((x) => x.state === "done" && unitCost(x.units, cost) !== null);
        const ownUnits = own.reduce((s, x) => s + x.units!, 0);
        const ownCost = own.reduce((s, x) => s + unitCost(x.units, cost)!, 0);
        return (
          <section key={g.key} className="space-y-1" aria-label={lang === "en" ? g.en : g.th}>
            <h2 className="flex justify-between px-1 text-sm font-semibold"><span>{lang === "en" ? g.en : g.th}</span><span className="text-mute">{read}/{list.length}</span></h2>
            <ul className="card divide-y divide-line p-0">
              {list.map((x) => (
                <li key={x.room_id}>
                  <Link href={`/monthly/meters/round/${x.room_id}?month=${month}`} className="flex min-h-14 items-center gap-3 px-4 py-2">
                    <span className={`grid size-8 place-items-center rounded-full text-sm ${x.reading_id ? (x.flag ? "bg-warn-bg text-warn" : "bg-sage2") : x.state === "needs_opening" ? "bg-warn-bg text-warn" : "border border-line"}`}>
                      {x.reading_id ? (x.flag ? "!" : "✓") : x.state === "needs_opening" ? "0" : ""}
                    </span>
                    <span className="flex-1">
                      <b>{x.code}</b>{x.billable && <span className="ml-2 rounded bg-soft px-1.5 text-[10px] text-mute">{t("ออกบิล", "billed")}</span>}
                      <span className="block text-xs text-mute">
                        {x.state === "done"
                          ? `${x.replaced ? t("เปลี่ยนมิเตอร์ · ", "new meter · ") : ""}${x.prev ?? "–"} → ${x.reading} = ${x.units ?? "–"} ${t("หน่วย", "units")}${x.amount !== null ? ` · ฿${x.amount.toLocaleString()}` : own.includes(x) && x.units! > 0 ? ` · ${about}฿${fmtMoney(unitCost(x.units, cost)!)}` : ""}${x.photos.length ? ` · ${t("มีรูป", "photo")}` : ""}`
                          : x.state === "opening" ? `${t(...STATE_TEXT.opening)}: ${x.reading}${x.photos.length ? ` · ${t("มีรูป", "photo")}` : ""}`
                          : x.state === "needs_opening" ? t(...STATE_TEXT.needs_opening)
                          : t(`ยังไม่จด · เดือนก่อน ${x.prev ?? "–"}`, `Not read · last ${x.prev ?? "–"}`)}
                      </span>
                    </span>
                    <span className="text-sage">›</span>
                  </Link>
                </li>
              ))}
            </ul>
            {ownUnits > 0 && cost && (
              <div className="card space-y-1 p-3 text-sm">
                <p className="flex justify-between gap-2"><span>{t("ค่าไฟรวม", "Electricity total")} · {ownUnits.toLocaleString()} {t("หน่วย", "units")}</span><b>{about}฿{fmtMoney(ownCost)}</b></p>
                <p className="text-xs text-mute">
                  {t(`ต้นทุนหน่วยละ ฿${cost.rate.toFixed(2)} `, `Cost ฿${cost.rate.toFixed(2)} per unit, `)}
                  {cost.from === "bill" ? t("จากบิลการไฟฟ้าเดือนนี้", "from this month's utility bill")
                    : cost.from === "estimate" ? t("ตามอัตราประมาณการที่ตั้งไว้", "the estimate rate you set")
                    : t(`จากบิลการไฟฟ้า${monthName(cost.month, lang)} จะเปลี่ยนเป็นยอดจริงเมื่อบันทึกบิลเดือนนี้`, `from the ${monthName(cost.month, lang)} utility bill; becomes exact once this month's bill is saved`)}
                  {own.length < list.length && t(` · ยังไม่รวม ${list.length - own.length} ห้องที่ยังไม่มีหน่วย`, ` · ${list.length - own.length} room(s) without units not included`)}
                </p>
                {g.key === "daily" && <Link href="/report/daily-rooms" className="block text-sage">{t("ดูค่าไฟห้อง Airbnb ย้อนหลังรายเดือน ›", "Airbnb electricity, month by month ›")}</Link>}
              </div>
            )}
          </section>
        );
      })}
      {can(prop, "finance_view") && <Link href={`/report/electric?month=${month}`} className="block text-center text-sm text-sage"><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("ภาพรวมค่าไฟทั้งอาคาร ›", "Building electricity overview ›")}</Link>}
      <Link href={`/monthly/meters?month=${month}`} className="block text-center text-sm text-sage">{t("กรอกแบบตาราง (ไฟ + น้ำ) ›", "Table entry (electric + water) ›")}</Link>
    </div>
  );
}

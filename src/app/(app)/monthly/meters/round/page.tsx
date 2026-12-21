import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { monthName, shiftMonth } from "@/lib/rent";
import { FLAG_TEXT, GROUPS, STATE_TEXT, billingReady, groupOf, nextRoom, normalizeRound } from "@/lib/meter";
import { generateBillsAction } from "../../actions";
import { cycleMonth, pickMonth } from "@/lib/cycle";

/** Monthly walk-round on the phone: progress, rooms still to read, then the draft bills. */
export default async function MeterRound({ searchParams }: PageProps<"/monthly/meters/round">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const cycle = await cycleMonth(supabase, prop.property_id, today);
  const month = pickMonth(sp.month, cycle, cycle);
  const { data, error } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" });
  if (error || !data) return <p className="err">{error?.message ?? "error"}</p>;
  const r = normalizeRound(data as Record<string, unknown>);
  const next = nextRoom(r.rooms, null);
  const pct = r.required ? Math.round((r.done / r.required) * 100) : 0;
  const allDone = r.required > 0 && r.done === r.required;
  const billDone = billingReady(r);
  const bpct = r.billing_required ? Math.round((r.billing_done / r.billing_required) * 100) : 0;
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
      <nav className="flex items-center justify-between rounded-xl bg-soft p-1">
        <Link href={`/monthly/meters/round?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{monthName(month, lang)}</span>
        {month < cycle ? <Link href={`/monthly/meters/round?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link> : <span className="size-11" />}
      </nav>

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
              ? t(`เดือนนี้ออกบิลในระบบเดิม (HostFlow เริ่มออกบิล ${monthName(r.billing_from, lang)})`, `This month was billed in the old system (HostFlow bills from ${monthName(r.billing_from, lang)})`)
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
                          ? `${x.replaced ? t("เปลี่ยนมิเตอร์ · ", "new meter · ") : ""}${x.prev ?? "–"} → ${x.reading} = ${x.units ?? "–"} ${t("หน่วย", "units")}${x.amount !== null ? ` · ฿${x.amount.toLocaleString()}` : ""}${x.photos.length ? ` · ${t("มีรูป", "photo")}` : ""}`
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
          </section>
        );
      })}
      {can(prop, "finance_view") && <Link href={`/report/electric?month=${month}`} className="block text-center text-sm text-sage"><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("ภาพรวมค่าไฟทั้งอาคาร ›", "Building electricity overview ›")}</Link>}
      <Link href={`/monthly/meters?month=${month}`} className="block text-center text-sm text-sage">{t("กรอกแบบตาราง (ไฟ + น้ำ) ›", "Table entry (electric + water) ›")}</Link>
    </div>
  );
}

import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { monthName, shiftMonth } from "@/lib/rent";
import { FLAG_TEXT, nextRoom, normalizeRound } from "@/lib/meter";
import { generateBillsAction } from "../../actions";

/** Monthly walk-round on the phone: progress, rooms still to read, then the draft bills. */
export default async function MeterRound({ searchParams }: PageProps<"/monthly/meters/round">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) && sp.month <= today.slice(0, 7) ? sp.month : today.slice(0, 7);
  const { data, error } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" });
  if (error || !data) return <p className="err">{error?.message ?? "error"}</p>;
  const r = normalizeRound(data as Record<string, unknown>);
  const next = nextRoom(r.rooms, null);
  const pct = r.required ? Math.round((r.done / r.required) * 100) : 0;
  const allDone = r.required > 0 && r.done === r.required;
  const flagged = r.rooms.filter((x) => x.flag);
  const canBill = can(prop, "finance_edit") && (!r.billing_from || month >= r.billing_from);
  const totalAmount = r.rooms.reduce((s, x) => s + (x.amount ?? 0), 0);
  const m = Number(month.slice(5));
  const dueMonth = shiftMonth(month, 1);

  return (
    <div className="space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ห้องรายเดือน", "Monthly rooms")}</Link>
      <h1 className="text-2xl font-semibold">📸 {t("จดมิเตอร์ไฟ", "Electric meter round")}</h1>
      <Notice sp={sp} lang={lang} />
      <nav className="flex items-center justify-between rounded-2xl bg-soft p-1">
        <Link href={`/monthly/meters/round?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{monthName(month, lang)}</span>
        {month < today.slice(0, 7) ? <Link href={`/monthly/meters/round?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link> : <span className="size-11" />}
      </nav>

      <section className="card space-y-2">
        <div className="flex items-baseline justify-between">
          <span className="text-sm text-mute">{t("จดแล้ว", "Read")}</span>
          <span><b className="text-2xl">{r.done}</b> / {r.required} {t("ห้องที่มีผู้เช่า", "rented rooms")}</span>
        </div>
        <div className="h-3 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t("ความคืบหน้า", "Progress")}>
          <div className="h-full bg-sage" style={{ width: `${pct}%` }} />
        </div>
        <p className="text-xs text-mute">
          {t(`รอบเดือนนี้: จดวันที่ ${r.read_day}/${m} · ตรวจและออกบิลวันที่ ${r.bill_day}/${m} · ครบกำหนดชำระ ${r.due_day}/${Number(dueMonth.slice(5))}`,
             `This cycle: read on ${r.read_day}/${m} · check and issue bills on ${r.bill_day}/${m} · due ${r.due_day}/${Number(dueMonth.slice(5))}`)}
        </p>
        {next ? (
          <Link href={`/monthly/meters/round/${next.room_id}?month=${month}`} className="btn-primary block w-full py-4 text-center text-base">
            {r.done === 0 ? t(`เริ่มจด ห้อง ${next.code} ›`, `Start: room ${next.code} ›`) : t(`จดต่อ ห้อง ${next.code} ›`, `Continue: room ${next.code} ›`)}
          </Link>
        ) : allDone ? (
          <p className="rounded-xl bg-sage2 p-3 text-sm">✓ {t("จดครบทุกห้องที่มีผู้เช่าแล้ว", "Every rented room is read")}</p>
        ) : null}
      </section>

      {allDone && r.bills && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">🧾 {t("บิลเดือนนี้", "This month's bills")}</h2>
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

      <ul className="card divide-y divide-line p-0">
        {r.rooms.map((x) => (
          <li key={x.room_id}>
            <Link href={`/monthly/meters/round/${x.room_id}?month=${month}`} className="flex min-h-14 items-center gap-3 px-4 py-2">
              <span className={`grid size-8 place-items-center rounded-full text-sm ${x.reading_id ? (x.flag ? "bg-warn-bg text-warn" : "bg-sage2") : x.required ? "border border-line" : "bg-soft text-mute"}`}>
                {x.reading_id ? (x.flag ? "!" : "✓") : x.required ? "" : "–"}
              </span>
              <span className="flex-1">
                <b>{x.code}</b>
                <span className="block text-xs text-mute">
                  {x.reading_id
                    ? `${x.replaced ? t("เปลี่ยนมิเตอร์ · ", "new meter · ") : ""}${x.prev ?? "–"} → ${x.reading} = ${x.units ?? "–"} ${t("หน่วย", "units")}${x.amount !== null ? ` · ฿${x.amount.toLocaleString()}` : ""}${x.photos.length ? " · 📷" : ""}`
                    : x.required ? t(`ยังไม่จด · เดือนก่อน ${x.prev ?? "–"}`, `Not read · last ${x.prev ?? "–"}`) : t("ห้องว่าง (ไม่บังคับ)", "Vacant (optional)")}
                </span>
              </span>
              <span className="text-sage">›</span>
            </Link>
          </li>
        ))}
      </ul>
      <Link href={`/monthly/meters?month=${month}`} className="block text-center text-sm text-sage">{t("กรอกแบบตาราง (ไฟ + น้ำ) ›", "Table entry (electric + water) ›")}</Link>
    </div>
  );
}

import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtMoney } from "@/lib/booking";
import { BILL_STATUS, monthName, pick, shiftMonth } from "@/lib/rent";
import { addLineAction, generateBillsAction, issueAllAction } from "../actions";
import { lineSendAction } from "../line-actions";
import { lineConfigured, lineLive } from "@/lib/line";

export default async function Bills({ searchParams }: PageProps<"/monthly/bills">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูบิล", "You don't have permission to see bills")}</p>;
  const edit = can(prop, "finance_edit");
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : today.slice(0, 7);
  const { data: rows } = await supabase.from("invoices")
    .select("id,invoice_no,status,total,paid,needs_review,source,due_date,lease_id,leases(rooms(code))")
    .eq("property_id", prop.property_id).eq("kind", "monthly").eq("period_month", `${month}-01`).order("created_at");
  const list = (rows ?? []).map((r) => ({ ...r, room: (r.leases as unknown as { rooms: { code: string } | null } | null)?.rooms?.code ?? "?" }))
    .sort((a, b) => a.room.localeCompare(b.room));
  const live = list.filter((b) => b.status !== "void");
  const drafts = live.filter((b) => b.status === "draft" && b.source === "hostflow");
  const ready = drafts.filter((b) => !b.needs_review);
  const imported = live.filter((b) => b.source === "import" && b.status === "draft");
  const sum = (xs: typeof list, f: (b: (typeof list)[number]) => number) => xs.reduce((a, b) => a + f(b), 0);
  const issued = live.filter((b) => b.status !== "draft");
  const [{ data: lf }, { data: pr }] = await Promise.all([
    supabase.rpc("late_fee_suggestions", { p_property: prop.property_id }),
    supabase.from("properties").select("monthly_billing_from").eq("id", prop.property_id).single(),
  ]);
  const late = (lf ?? { mode: "off", rows: [] }) as { mode: string; rows: { invoice_id: string; invoice_no: string; lease_id: string; room: string; due_date: string; days_late: number; balance: number; suggested: number }[] };
  // One-click late fee: the owner adds the suggestion to that tenant's next draft bill (never added by itself).
  const lateLeases = late.mode === "suggest" ? [...new Set(late.rows.map((r) => r.lease_id))] : [];
  const { data: lateDrafts } = edit && lateLeases.length
    ? await supabase.from("invoices").select("id,lease_id,period_month,invoice_lines(kind,description)").eq("property_id", prop.property_id)
      .eq("kind", "monthly").eq("status", "draft").eq("source", "hostflow").in("lease_id", lateLeases).order("period_month", { ascending: false })
    : { data: [] as { id: string; lease_id: string; period_month: string; invoice_lines: { kind: string; description: string }[] }[] };
  const draftFor = (leaseId: string) => (lateDrafts ?? []).find((d) => d.lease_id === leaseId);
  const lateText = (no: string, days: number) => `ค่าปรับชำระล่าช้า บิล ${no} (${days} วัน)`;
  const before = pr?.monthly_billing_from && `${month}-01` < pr.monthly_billing_from;
  const lineOn = edit && lineConfigured();
  const openBills = live.filter((b) => (b.status === "issued" || b.status === "partial") && Number(b.total) - Number(b.paid) > 0);
  const { data: linked } = lineOn && openBills.length
    ? await supabase.from("line_contacts").select("lease_id").is("unlinked_at", null).in("lease_id", openBills.map((b) => b.lease_id).filter(Boolean) as string[])
    : { data: [] as { lease_id: string }[] };
  const lineCount = new Set((linked ?? []).map((r) => r.lease_id)).size;
  const lineRes = typeof sp.line === "string" ? /^(bill|reminder)\.(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(sp.line) : null;
  // Old bills from Excel (owner only): shown read-only for the month, never income, never money owed, never re-billed.
  const owner = prop.role === "owner";
  const { data: oldRows } = owner
    ? await supabase.from("legacy_bills").select("id,room_code,period_month,rent,water,electric_amount,common_fee,total,occupied,status")
        .eq("property_id", prop.property_id).order("period_month", { ascending: false }).order("room_code").limit(1000)
    : { data: null };
  const oldMonths = [...new Set((oldRows ?? []).map((r) => r.period_month.slice(0, 7)))];
  const oldList = (oldRows ?? []).filter((r) => r.period_month.startsWith(month))
    .sort((a, b) => a.room_code.localeCompare(b.room_code, "th", { numeric: true }));
  const oldTotal = oldList.reduce((a, r) => a + Number(r.total ?? 0), 0);

  return (
    <div className="space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ห้องรายเดือน", "Monthly rooms")}</Link>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("ออกบิลรายเดือน", "Monthly bills")}</h1>
        {prop.role === "owner" && <Link href="/monthly/history" className="btn min-h-9 text-sm">{t("ประวัติบิลเก่า (Excel ปี 2569)", "Old bills (Excel)")}</Link>}
      </div>
      <Notice sp={sp} lang={lang} />
      {sp.made !== undefined && (
        <p className="rounded-xl bg-sage2 px-3 py-2 text-sm">{t(`สร้างบิลร่าง ${sp.made} ใบ · มีอยู่แล้ว ${sp.skip} ใบ (ไม่สร้างซ้ำ) · ต้องตรวจ ${sp.review} ใบ`, `Created ${sp.made} draft(s) · ${sp.skip} already existed (not duplicated) · ${sp.review} need review`)}</p>
      )}
      <nav className="flex items-center justify-between rounded-xl bg-soft p-1">
        <Link href={`/monthly/bills?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{t("บิลเดือน", "Bills for")} {monthName(month, lang)}</span>
        <Link href={`/monthly/bills?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link>
      </nav>

      {!(oldList.length > 0 && live.length === 0) && <div className="grid grid-cols-3 gap-2 text-center text-sm">
        <div className="card p-2"><div className="text-xs text-mute">{t("ออกแล้ว", "Issued")}</div><b>฿{fmtMoney(sum(issued, (b) => Number(b.total)))}</b></div>
        <div className="card p-2"><div className="text-xs text-mute">{t("รับแล้ว", "Paid")}</div><b>฿{fmtMoney(sum(issued, (b) => Number(b.paid)))}</b></div>
        <div className="card p-2 text-warn"><div className="text-xs text-mute">{t("ค้าง", "Owed")}</div><b>฿{fmtMoney(sum(issued, (b) => Number(b.total) - Number(b.paid)))}</b></div>
      </div>}
      {lineRes && (
        <p className="rounded-xl bg-sage2 px-3 py-2 text-sm" role="status">{t(
          `LINE (${lineRes[1] === "bill" ? "ส่งบิล" : "เตือน"}): ส่งแล้ว ${lineRes[2]} · ทดสอบ (ไม่ได้ส่งจริง) ${lineRes[3]} · ไม่สำเร็จ ${lineRes[4]} · ข้าม ${lineRes[5]} (ยังไม่ผูก LINE, จ่ายแล้ว หรือส่งไปแล้ววันนี้)`,
          `LINE (${lineRes[1]}): sent ${lineRes[2]} · simulated ${lineRes[3]} · failed ${lineRes[4]} · skipped ${lineRes[5]} (not linked, paid, or already sent today)`)}</p>
      )}
      {lineOn && openBills.length > 0 && (
        <section id="send" className="card scroll-mt-20 space-y-2 text-sm" aria-label="LINE">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">{t("ส่งทาง LINE", "Send on LINE")}</h2>
            <span className={`rounded-full px-2 py-0.5 text-xs ${lineLive() ? "bg-sage2" : "bg-warn-bg text-warn"}`}>{lineLive() ? t("ส่งจริง", "Live") : t("โหมดทดสอบ: ไม่ส่งจริง", "Test mode: nothing is sent")}</span>
          </div>
          <p className="text-xs text-mute">{t(`บิลค้างจ่าย ${openBills.length} ใบ · ผูก LINE แล้ว ${lineCount} ห้อง (ห้องที่ยังไม่ผูกจะถูกข้าม) · ส่งซ้ำบิลเดิมในวันเดียวกันไม่ได้`,
            `${openBills.length} open bills · ${lineCount} rooms linked (others are skipped) · the same bill is never sent twice in a day`)}</p>
          <div className="grid grid-cols-2 gap-2">
            <form action={lineSendAction}><input type="hidden" name="month" value={month} /><input type="hidden" name="kind" value="bill" />
              <button className="btn w-full" disabled={lineCount === 0}>{t("ส่งบิล", "Send bills")}</button></form>
            <form action={lineSendAction}><input type="hidden" name="month" value={month} /><input type="hidden" name="kind" value="reminder" />
              <button className="btn w-full" disabled={lineCount === 0}>{t("ส่งเตือนค้างชำระ", "Send reminders")}</button></form>
          </div>
          {lineLive() && <p className="text-xs text-mute">{t("ผู้เช่าจะได้ลิงก์บิลใหม่ทาง LINE (ลิงก์เก่าของห้องนั้นจะใช้ไม่ได้)", "Each tenant gets a new bill link on LINE (their old link stops working).")}</p>}
        </section>
      )}
      {openBills.length > 0 && (
        <Link href={`/monthly/bills/send?month=${month}`} className="btn-primary w-full gap-2" data-send-pictures>🖼️ {t(`ส่งบิลเป็นรูปทาง LINE ส่วนตัว (${openBills.length} ห้อง)`, `Send bills as pictures on your LINE (${openBills.length})`)}</Link>
      )}
      {issued.length > 0 && (
        <Link href={`/doc/invoices?month=${month}`} className="btn w-full gap-2"><Icon name="printer" className="size-4" />{t(`พิมพ์บิลทั้งหอ (${issued.length} ใบ)`, `Print all bills (${issued.length})`)}</Link>
      )}

      {before && (
        <p className="rounded-xl bg-soft p-3 text-sm">{t(`เดือนนี้ออกบิลในระบบเดิมแล้ว HostFlow เริ่มออกบิลตั้งแต่ ${monthName(pr!.monthly_billing_from!.slice(0, 7), lang)} (ดูประวัติได้ที่ ประวัติบิลจาก Excel)`,
          `This month was billed in the old system. HostFlow bills from ${monthName(pr!.monthly_billing_from!.slice(0, 7), lang)} (see Bill history from Excel).`)}</p>
      )}
      {oldMonths.length > 0 && (
        <nav className="flex flex-wrap gap-1.5 text-xs" aria-label={t("บิลเก่าจาก Excel", "Old bills from Excel")}>
          <span className="py-1 text-mute">{t("บิลเก่า (Excel):", "Old bills (Excel):")}</span>
          {[...oldMonths].reverse().map((m) => (
            <Link key={m} href={`/monthly/bills?month=${m}`} aria-current={m === month ? "page" : undefined}
              className={`rounded-full px-3 py-1 ${m === month ? "bg-sage text-sage-ink" : "bg-soft"}`}>{monthName(m, lang)}</Link>
          ))}
        </nav>
      )}
      {oldList.length > 0 && (
        <section className="card space-y-2 text-sm" aria-label={t("บิลเก่าจาก Excel", "Old bills from Excel")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t(`บิลจาก Excel · ${monthName(month, lang)}`, `Bills from Excel · ${monthName(month, lang)}`)}</h2>
            <Link href={`/monthly/history?month=${month}`} className="text-sage underline">{t("ยืนยันสถานะ / ดูละเอียด", "Set status / details")}</Link>
          </div>
          <p className="rounded-lg bg-warn-bg px-2 py-1 text-xs text-warn">{t("ข้อมูลอ้างอิงจากระบบเดิม ดูอย่างเดียว ไม่นับเป็นรายรับหรือยอดค้าง และไม่ออกบิลซ้ำ",
            "Reference from the old system: view only, never counted as income or money owed, never billed again.")}</p>
          <div className="flex justify-between text-xs text-mute"><span>{oldList.length} {t("ห้อง", "rooms")}</span><b className="text-ink">{t("ยอดรวมในไฟล์", "File total")} ฿{fmtMoney(oldTotal)}</b></div>
          <ul className="divide-y divide-line">
            {oldList.map((r) => (
              <li key={r.id} data-old-bill={r.room_code} className="flex items-center justify-between gap-2 py-1.5">
                <span><b>{t("ห้อง", "Room")} {r.room_code}</b>{!r.occupied ? <span className="text-xs text-mute"> · {t("ไม่มีผู้เช่า", "no tenant")}</span> : null}
                  <span className="block text-xs text-mute">{t("ห้อง", "Rent")} {r.rent ?? "-"} · {t("น้ำ", "Water")} {r.water ?? "-"} · {t("ไฟ", "Elec.")} {r.electric_amount ?? "-"} · {t("ส่วนกลาง", "Common")} {r.common_fee ?? "-"}</span></span>
                <span className="text-right">{r.total !== null ? `฿${fmtMoney(r.total)}` : "-"}
                  <span className="block text-xs text-mute">{({ unverified: t("ยังไม่ยืนยัน", "Unverified"), confirmed_paid: t("ชำระแล้ว", "Paid"), confirmed_unpaid: t("ยังค้าง", "Unpaid"), ignored: t("ไม่ใช้", "Ignored") } as Record<string, string>)[r.status] ?? r.status}</span></span>
              </li>
            ))}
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
        <div id="make" className="card scroll-mt-20 space-y-2 text-sm">
          <p>{t("ขั้นตอน: 1) จดมิเตอร์ 2) สร้างบิลร่าง 3) ตรวจ 4) ออกบิล (ได้เลขที่) 5) ส่งลิงก์ให้ผู้เช่า", "Steps: 1) meters 2) make drafts 3) check 4) issue (gets a number) 5) send the tenant link")}</p>
          <div className="grid grid-cols-2 gap-2">
            <Link href={`/monthly/meters?month=${month}`} className="btn"><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("จดมิเตอร์", "Meters")}</Link>
            <form action={generateBillsAction}><input type="hidden" name="month" value={month} /><button className="btn-primary w-full">{t("สร้างบิลร่างทั้งหมด", "Make all drafts")}</button></form>
          </div>
          {drafts.length > 0 && <Link href={`/monthly/bills/review?month=${month}`} className="btn w-full">{t(`ตรวจร่างทั้งหอ (${drafts.length} ใบ) ก่อนออกจริง`, `Check all ${drafts.length} drafts before issuing`)}</Link>}
          {ready.length > 0 && (
            <form action={issueAllAction}><input type="hidden" name="month" value={month} />
              <button className="btn w-full">{t(`ออกบิลที่พร้อม ${ready.length} ใบ (ไม่มีคำเตือน)`, `Issue ${ready.length} ready bill(s)`)}</button></form>
          )}
          <p className="text-xs text-mute">{t("กดสร้างซ้ำได้ ระบบไม่ออกบิลห้องเดียวกันเดือนเดียวกันซ้ำ", "Safe to press again: one bill per room per month.")}</p>
        </div>
      )}

      {imported.length > 0 && (
        <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">
          {t(`มีบิลนำเข้าจากระบบเดิม ${imported.length} ใบ รวม ฿${fmtMoney(sum(imported, (b) => Number(b.total)))} ยังไม่ยืนยัน จึงยังไม่นับเป็นยอดค้างชำระ ตรวจทีละใบแล้วกด ออกบิล หรือ ยกเลิก`,
             `${imported.length} imported bill(s), ฿${fmtMoney(sum(imported, (b) => Number(b.total)))}, are unconfirmed and not counted as owed. Check each, then issue or void.`)}
        </p>
      )}

      <ul className="space-y-2">
        {list.map((b) => (
          <li key={b.id}>
            <Link href={`/monthly/bill/${b.id}`} className={`card flex items-center gap-3 p-3 ${b.status === "void" ? "opacity-60" : ""}`}>
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-soft font-semibold">{b.room}</span>
              <span className="min-w-0 flex-1 text-sm">
                <span className="block">{b.invoice_no ?? t("ยังไม่มีเลขที่", "No number yet")}{b.source === "import" ? ` · ${t("นำเข้า", "imported")}` : ""}</span>
                {b.needs_review && <span className="block text-xs text-bad">⚠ {b.needs_review}</span>}
              </span>
              <span className="text-right text-sm">
                <span className={`block rounded-full px-2 py-0.5 text-xs ${BILL_STATUS[b.status][2]}`}>{pick(BILL_STATUS, b.status, lang)}</span>
                <b>฿{fmtMoney(b.total)}</b>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {list.length === 0 && <p className="card text-sm text-mute">{t("ยังไม่มีบิลเดือนนี้", "No bills for this month yet")}</p>}
    </div>
  );
}

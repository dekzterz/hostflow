import Link from "next/link";
import { Icon } from "@/components/Icon";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { BILL_STATUS, LINE_KIND, monthName, pick } from "@/lib/rent";
import { addLineAction, issueBillAction, refreshBillAction, reissueBillAction, removeLineAction, voidBillAction } from "../../actions";

export default async function Bill({ params, searchParams }: PageProps<"/monthly/bill/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูบิล", "You don't have permission to see bills")}</p>;
  const edit = can(prop, "finance_edit");
  const today = todayInBangkok();
  const back = `/monthly/bill/${id}`;
  const { data: b } = await supabase.from("invoices")
    .select("id,kind,invoice_no,status,total,paid,period_month,issue_date,due_date,needs_review,backdate_reason,void_reason,voided_at,replaces_id,source,legacy_ref,lease_id,reservation_id,leases(rooms(code))")
    .eq("id", id).maybeSingle();
  if (!b) notFound();
  const [{ data: lines }, { data: allocs }, { data: replaced }] = await Promise.all([
    supabase.from("invoice_lines").select("id,kind,description,quantity,unit_price,amount,prev_reading,curr_reading").eq("invoice_id", id).order("sort"),
    supabase.from("payment_allocations").select("amount,created_at,payments(received_on,method,voided_at)").eq("invoice_id", id).order("created_at"),
    supabase.from("invoices").select("id,invoice_no").eq("replaces_id", id).maybeSingle(),
  ]);
  const room = (b.leases as unknown as { rooms: { code: string } | null } | null)?.rooms?.code;
  const draft = b.status === "draft";
  const lease = b.lease_id ? `/monthly/lease/${b.lease_id}` : b.reservation_id ? `/bookings/${b.reservation_id}` : "/monthly/bills";

  return (
    <div className="space-y-4">
      <Link href={lease} className="text-sm text-sage">← {b.lease_id ? `${t("ห้อง", "Room")} ${room}` : t("กลับ", "Back")}</Link>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{t("ใบแจ้งหนี้", "Bill")} {b.invoice_no ?? t("(ร่าง)", "(draft)")}</h1>
          <p className="text-sm text-mute">{b.period_month ? monthName(b.period_month.slice(0, 7), lang) : ""}{b.issue_date ? ` · ${t("ลงวันที่", "dated")} ${fmtDate(b.issue_date, lang, { dateStyle: "medium" })}` : ""}{b.due_date ? ` · ${t("ครบกำหนด", "due")} ${fmtDate(b.due_date, lang, { dateStyle: "medium" })}` : ""}</p>
        </div>
        <span className={`rounded-full px-2 py-1 text-xs ${BILL_STATUS[b.status][2]}`}>{pick(BILL_STATUS, b.status, lang)}</span>
      </div>
      <Notice sp={sp} lang={lang} />
      {b.source === "import" && draft && (
        <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">{t("บิลนี้นำเข้าจากระบบเดิม", "Imported from the old system")}{b.legacy_ref ? ` (${t("สถานะเดิม", "old status")}: ${b.legacy_ref})` : ""} · {t("ยังไม่ยืนยันยอด จึงไม่นับเป็นยอดค้างชำระ ตรวจกับผู้เช่าแล้วจึงออกบิล หรือยกเลิกถ้าไม่ถูกต้อง", "Not confirmed, so not counted as owed. Check with the tenant, then issue it, or void it.")}</p>
      )}
      {b.needs_review && <p className="err">⚠ {b.needs_review}</p>}
      {b.backdate_reason && <p className="text-sm text-mute">{t("ออกย้อนหลัง เหตุผล", "Backdated, reason")}: {b.backdate_reason}</p>}
      {b.voided_at && <p className="err">{t("ยกเลิกแล้ว", "Voided")}: {b.void_reason}{replaced ? <> · <Link className="underline" href={`/monthly/bill/${replaced.id}`}>{t("ดูบิลที่ออกแทน", "See the replacement")}</Link></> : null}</p>}

      <section className="card text-sm">
        <table className="w-full">
          <tbody>
            {(lines ?? []).map((ln) => (
              <tr key={ln.id} className="border-b border-line">
                <td className="py-2 pr-2">
                  {ln.description}
                  {ln.prev_reading !== null && <span className="block text-xs text-mute">{ln.prev_reading} → {ln.curr_reading} = {ln.quantity} {t("หน่วย", "units")} × ฿{fmtMoney(ln.unit_price)}</span>}
                </td>
                <td className="py-2 text-right">฿{fmtMoney(ln.amount)}</td>
                {edit && draft && (
                  <td className="w-8 py-2 text-right">
                    <form action={removeLineAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="line" value={ln.id} />
                      <button className="text-bad" aria-label={t("ลบรายการ", "Remove line")}>✕</button></form>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td className="pt-2 font-semibold">{t("รวม", "Total")}</td><td className="pt-2 text-right font-semibold">฿{fmtMoney(b.total)}</td></tr>
            {!draft && <tr><td className="text-mute">{t("ชำระแล้ว", "Paid")}</td><td className="text-right">฿{fmtMoney(b.paid)}</td></tr>}
            {!draft && b.status !== "void" && <tr><td className="font-semibold text-warn">{t("ค้างชำระ", "Balance")}</td><td className="text-right font-semibold text-warn">฿{fmtMoney(Number(b.total) - Number(b.paid))}</td></tr>}
          </tfoot>
        </table>
      </section>

      {(allocs ?? []).length > 0 && (
        <section className="card text-sm">
          <h2 className="mb-1 font-semibold">{t("การชำระ", "Payments")}</h2>
          <ul>{(allocs ?? []).map((a, i) => {
            const p = a.payments as unknown as { received_on: string; method: string; voided_at: string | null } | null;
            return <li key={i} className="flex justify-between"><span>{p ? fmtDate(p.received_on, lang) : ""}{Number(a.amount) < 0 ? ` · ${t("ยกเลิก", "reversed")}` : ""}</span><span>฿{fmtMoney(a.amount)}</span></li>;
          })}</ul>
        </section>
      )}

      {!draft && (
        <div className="grid grid-cols-2 gap-2">
          <Link href={`/doc/invoice/${b.id}?lang=th`} className="btn"><Icon name="printer" className="inline size-[1.1em] align-[-0.15em]" /> {t("ใบแจ้งหนี้ (ไทย)", "Bill (Thai)")}</Link>
          <Link href={`/doc/invoice/${b.id}?lang=en`} className="btn"><Icon name="printer" className="inline size-[1.1em] align-[-0.15em]" /> {t("ใบแจ้งหนี้ (EN)", "Bill (English)")}</Link>
        </div>
      )}

      {edit && draft && (
        <section className="card space-y-3 text-sm">
          <details>
            <summary className="cursor-pointer text-sage">+ {t("เพิ่มรายการ (ค่าปรับ ค่าเสียหาย ส่วนลด)", "Add a line (late fee, damage, discount)")}</summary>
            <form action={addLineAction} className="mt-2 grid grid-cols-2 gap-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="invoice" value={id} />
              <select name="kind" className="field" aria-label={t("ประเภท", "Type")}>{["late_fee", "damage", "other", "discount"].map((k) => <option key={k} value={k}>{pick(LINE_KIND, k, lang)}</option>)}</select>
              <input name="amount" inputMode="decimal" className="field" placeholder={t("จำนวนเงิน", "Amount")} required aria-label={t("จำนวนเงิน", "Amount")} />
              <input name="description" className="field col-span-2" placeholder={t("รายละเอียด", "Description")} required aria-label={t("รายละเอียด", "Description")} />
              <button className="btn col-span-2">{t("เพิ่ม", "Add")}</button>
            </form>
          </details>
          {b.kind === "monthly" && b.source === "hostflow" && (
            <form action={refreshBillAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="invoice" value={id} />
              <button className="btn w-full">↻ {t("คำนวณใหม่ (หลังแก้มิเตอร์/ราคา)", "Recalculate (after fixing meters/rates)")}</button></form>
          )}
          <form action={issueBillAction} className="space-y-2 border-t border-line pt-3">
            <input type="hidden" name="back" value={back} /><input type="hidden" name="invoice" value={id} />
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="issue_date">{t("วันที่ออกบิล", "Issue date")}</label><input id="issue_date" name="issue_date" type="date" className="field" defaultValue={today} max={today} /></div>
              <div><label className="label" htmlFor="reason">{t("เหตุผล (ถ้าย้อนหลัง)", "Reason (if backdated)")}</label><input id="reason" name="reason" className="field" /></div>
            </div>
            <button className="btn-primary w-full">{t("ออกบิล (ได้เลขที่ แก้ไม่ได้อีก)", "Issue (gets a number, then locked)")}</button>
          </form>
        </section>
      )}

      {edit && b.status !== "void" && (
        <details className="card text-sm">
          <summary className="cursor-pointer text-bad">{t("ยกเลิกบิลนี้", "Void this bill")}</summary>
          <form action={voidBillAction} className="mt-2 flex gap-2">
            <input type="hidden" name="back" value={back} /><input type="hidden" name="invoice" value={id} />
            <input name="reason" className="field" placeholder={t("เหตุผล", "Reason")} required aria-label={t("เหตุผล", "Reason")} />
            <button className="btn shrink-0 text-bad">{t("ยกเลิก", "Void")}</button>
          </form>
          <p className="mt-1 text-xs text-mute">{t("บิลที่ยกเลิกยังเก็บเลขที่และเหตุผลไว้ตรวจย้อนหลัง ถ้ามีการรับเงินแล้วต้องยกเลิกการรับเงินก่อน", "A voided bill keeps its number and reason. Void its payments first if any.")}</p>
        </details>
      )}
      {edit && b.status === "void" && !replaced && (
        <form action={reissueBillAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="invoice" value={id} />
          <button className="btn w-full">{t("สร้างบิลใหม่แทน (คัดลอกเป็นร่าง)", "Make a replacement (copy as draft)")}</button></form>
      )}
    </div>
  );
}

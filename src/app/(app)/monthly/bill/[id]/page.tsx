import Link from "next/link";
import { Icon } from "@/components/Icon";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate, fmtMoney } from "@/lib/booking";
import { BILL_STATUS, LINE_KIND, monthName, pick } from "@/lib/rent";
import { promptPaySvg } from "@/lib/promptpay-qr";
import { maskPromptPayId } from "@/lib/promptpay";
import { BILL_MSG_KEYS, type BillMsgTemplates } from "@/lib/bill-message";
import { SendToTenant } from "@/components/SendToTenant";
import { BillPicture } from "@/components/BillPicture";
import { addLineAction, billLinkAction, issueBillAction, refreshBillAction, reissueBillAction, removeLineAction, voidBillAction } from "../../actions";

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
  const [{ data: lines }, { data: allocs }, { data: replaced }, { data: pp }, { data: slips }, { data: templates }] = await Promise.all([
    supabase.from("invoice_lines").select("id,kind,description,quantity,unit_price,amount,prev_reading,curr_reading").eq("invoice_id", id).order("sort"),
    supabase.from("payment_allocations").select("amount,created_at,payments(received_on,method,voided_at)").eq("invoice_id", id).order("created_at"),
    supabase.from("invoices").select("id,invoice_no").eq("replaces_id", id).maybeSingle(),
    supabase.from("properties").select("promptpay_id,promptpay_name,promptpay_confirmed_at").eq("id", prop.property_id).single(),
    supabase.from("payment_slips").select("id,amount,transfer_date,status,reject_reason,submitted_at").eq("invoice_id", id).order("submitted_at", { ascending: false }),
    supabase.from("properties").select(BILL_MSG_KEYS.join(",")).eq("id", prop.property_id).maybeSingle<BillMsgTemplates>(),
  ]);
  const balance = Math.round((Number(b.total) - Number(b.paid)) * 100) / 100;
  const owing = (b.status === "issued" || b.status === "partial") && balance > 0;
  const ppReady = !!(pp?.promptpay_id && pp.promptpay_confirmed_at);
  const qr = owing && ppReady ? await promptPaySvg(pp!.promptpay_id!, balance).catch(() => null) : null;
  const pendingSlips = (slips ?? []).filter((x) => x.status === "pending");
  const dEn = (v: string) => fmtDate(v, "en", { dateStyle: "medium" });
  const dTh = (v: string) => fmtDate(v, "th", { dateStyle: "medium" });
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
        <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-1 text-xs ${BILL_STATUS[b.status][2]}`}>{pick(BILL_STATUS, b.status, lang)}</span>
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

      {owing && (
        <section className="card space-y-3 text-sm" aria-labelledby="qr-h">
          <div className="flex items-center justify-between gap-2">
            <h2 id="qr-h" className="font-semibold">{t("QR พร้อมเพย์ตามยอดคงเหลือ", "PromptPay QR for the balance")}</h2>
            <b className="tabular-nums">฿{fmtMoney(balance)}</b>
          </div>
          {qr ? (
            <>
              <div className="mx-auto w-48 rounded-xl bg-white p-2 shadow-sm" role="img" aria-label={`${t("QR พร้อมเพย์ ยอด", "PromptPay QR for")} ${fmtMoney(balance)}`} dangerouslySetInnerHTML={{ __html: qr }} />
              <p className="text-center text-mute">{t("ผู้รับ", "To")} <b className="text-ink">{pp?.promptpay_name}</b> · {maskPromptPayId(pp!.promptpay_id!)}</p>
            </>
          ) : (
            <p className="rounded-xl bg-soft p-3">{pp?.promptpay_id ? t("เลขพร้อมเพย์ยังไม่ได้รับการยืนยันจากเจ้าของ จึงยังไม่แสดง QR", "The PromptPay number isn't confirmed by the owner yet, so no QR is shown") : t("ยังไม่ได้ตั้งเลขพร้อมเพย์", "No PromptPay number yet")}
              {" · "}<Link className="link" href="/monthly/settings#promptpay">{t("ไปตั้งค่า", "Set it up")}</Link></p>
          )}
          <p className="text-xs text-mute">{t("การแสดงหรือสแกน QR ไม่ถือว่าได้รับเงิน สถานะบิลเปลี่ยนเมื่อยืนยันสลิปหรือบันทึกรับเงินเท่านั้น", "Showing or scanning the QR is not payment. The status changes only when a slip is confirmed or a payment is recorded.")}</p>
        </section>
      )}

      {(slips ?? []).length > 0 && (
        <section className="card text-sm">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h2 className="font-semibold">{t("สลิปของบิลนี้", "Slips for this bill")}</h2>
            {pendingSlips.length > 0 && <Link href="/monthly/slips" className="link text-xs">{t(`ตรวจสลิป (${pendingSlips.length})`, `Check slips (${pendingSlips.length})`)}</Link>}
          </div>
          <ul className="divide-y divide-line">
            {(slips ?? []).map((x) => (
              <li key={x.id} className="flex justify-between gap-2 py-1.5">
                <span>{fmtDate(x.transfer_date, lang, { dateStyle: "medium" })}{x.reject_reason ? ` · ${x.reject_reason}` : ""}</span>
                <span>฿{fmtMoney(x.amount)} · <span className={x.status === "approved" ? "text-ok" : x.status === "rejected" ? "text-bad" : "text-warn"}>
                  {x.status === "approved" ? t("ยืนยันแล้ว", "Confirmed") : x.status === "rejected" ? t("ไม่ผ่าน", "Rejected") : t("รอตรวจ", "Waiting")}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {owing && b.lease_id && room && (
        <section className="card space-y-3 text-sm" aria-labelledby="send-h">
          <h2 id="send-h" className="font-semibold">{t("แจ้งบิลผู้เช่า (ส่งเองจากโทรศัพท์)", "Tell the tenant (you send it)")}</h2>
          <p className="text-xs text-mute">{t("ส่งเป็นรูปบิลหรือข้อความ ผ่านแอปแชตที่คุณใช้คุยกับผู้เช่า", "Send a picture or a text in the chat app you use with the tenant.")}</p>
          <BillPicture invoiceId={b.id} room={room} uiLang={lang} />
          <div className="flex items-center justify-between gap-2 border-t border-line pt-3">
            <h3 className="font-semibold">{t("หรือส่งเป็นข้อความ", "Or send a text")}</h3>
            {can(prop, "settings") && <Link href={`/settings/bill-message?bill=${b.id}`} className="link py-2 text-xs">{t("แก้ไขข้อความ", "Edit the text")}</Link>}
          </div>
          <SendToTenant uiLang={lang} templates={templates ?? {}} msg={{
            room, balance: fmtMoney(balance),
            monthTh: b.period_month ? monthName(b.period_month.slice(0, 7), "th") : (b.invoice_no ?? ""),
            monthEn: b.period_month ? monthName(b.period_month.slice(0, 7), "en") : (b.invoice_no ?? ""),
            dueTh: b.due_date ? dTh(b.due_date) : "-", dueEn: b.due_date ? dEn(b.due_date) : "-",
            overdue: !!b.due_date && b.due_date < today,
          }} />
          {edit && (
            <form action={billLinkAction} className="border-t border-line pt-3">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={b.lease_id} /><input type="hidden" name="days" value="120" />
              <button className="btn w-full">{t("สร้างลิงก์บิลใหม่แล้วใส่ในข้อความ", "Make a new bill link and put it in the message")}</button>
              <p className="mt-1 text-xs text-mute">{t("ลิงก์เก่าของห้องนี้จะถูกยกเลิก ผู้เช่าเห็นเฉพาะบิลห้องตัวเอง ใช้ได้ 120 วัน", "The room's old link is revoked. The tenant sees only their room's bills. Valid 120 days.")}</p>
            </form>
          )}
        </section>
      )}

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
              <div><label className="label" htmlFor="issue_date">{t("วันที่ออกบิล", "Issue date")}</label><input id="issue_date" name="issue_date" type="date" className="field" defaultValue={today} max={addDays(today, 31)} /></div>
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

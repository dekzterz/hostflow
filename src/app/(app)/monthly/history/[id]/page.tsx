import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { Icon } from "@/components/Icon";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { monthName, shiftMonth } from "@/lib/rent";
import { backState, BACK_STATE } from "@/lib/back-bills";
import { legacyDiscardAction, legacyIssueAction, legacyPayAction, legacyPayVoidAction, legacyStatusAction, legacyUpdateAction } from "../../actions2b";

const FIELD: [string, string, string][] = [
  ["rent", "ค่าเช่า", "Rent"], ["water", "ค่าน้ำ", "Water"], ["electric_prev", "มิเตอร์ไฟ ครั้งก่อน", "Meter, last"],
  ["electric_curr", "มิเตอร์ไฟ ครั้งนี้", "Meter, this"], ["electric_amount", "ค่าไฟ (บาท)", "Electricity (THB)"], ["common_fee", "ค่าส่วนกลาง", "Common fee"],
];

/** One back bill (Excel row or a back bill made in the system): details, print, correct with history, record money, receipts. Owner only. */
export default async function BackBill({ params, searchParams }: PageProps<"/monthly/history/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card">{t("เฉพาะเจ้าของเท่านั้น", "Owner only")}</p>;
  const { data: b } = await supabase.from("legacy_bills").select("*").eq("id", id).maybeSingle();
  if (!b) notFound();
  const [{ data: edits }, { data: pays }] = await Promise.all([
    supabase.from("legacy_bill_edits").select("id,reason,before,after,changed_at").eq("bill_id", id).order("changed_at", { ascending: false }),
    supabase.from("legacy_payments").select("id,amount,paid_on,method,evidence,receipt_no,voided_at,void_reason").eq("bill_id", id).order("recorded_at"),
  ]);
  const month = String(b.period_month).slice(0, 7);
  const state = backState(b);
  const total = Number(b.total ?? 0), paid = Number(b.paid ?? 0), left = Math.max(0, total - paid);
  const back = `/monthly/history/${id}`;
  const units = b.electric_curr !== null && b.electric_prev !== null ? Number(b.electric_curr) - Number(b.electric_prev) : null;
  const money = (v: unknown) => (v === null || v === undefined ? "—" : `฿${fmtMoney(Number(v))}`);
  const label = (k: string) => { const f = FIELD.find((x) => x[0] === k); return f ? t(f[1], f[2]) : k === "tenant_name" ? t("ชื่อผู้เช่า", "Tenant") : k === "tenant_address" ? t("ที่อยู่", "Address") : k === "total" ? t("รวม", "Total") : k; };
  const docDate = b.origin === "manual"
    ? b.doc_date ? `${fmtDate(b.doc_date, lang, { dateStyle: "long" })} · ${t("วันที่ออกจริง", "real issue date")}` : t("ยังไม่ออก (ร่าง)", "Not issued (draft)")
    : `${fmtDate(`${shiftMonth(month, -1)}-25`, lang, { dateStyle: "long" })} · ${t("ตามไฟล์ Excel", "as in the Excel file")}`;
  const today = todayInBangkok();

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href={`/monthly/bills?month=${month}`} className="text-sm text-sage">← {t("ออกบิลรายเดือน", "Monthly bills")} · {monthName(month, lang)}</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t("ห้อง", "Room")} {b.room_code} · {monthName(month, lang)}</h1>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
            <span className="rounded-full border border-[var(--gold)]/60 px-2.5 py-0.5 text-xs font-semibold text-[var(--gold-ink)]">{b.origin === "manual" ? t("สร้างย้อนหลังในระบบ", "Back bill (system)") : t("จาก Excel", "From Excel")}</span>
            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${BACK_STATE[state][2]}`} data-back-state={state}><span aria-hidden className="size-2 rounded-full bg-current" />{t(BACK_STATE[state][0], BACK_STATE[state][1])}</span>
            {b.doc_no && <span className="text-mute">{t("เลขที่", "No.")} {b.doc_no}</span>}
          </p>
        </div>
        {b.bill_state !== "draft" && b.occupied && (
          <Link href={`/doc/legacy?month=${month}&r=${encodeURIComponent(b.room_code)}`} className="btn-primary min-h-11" data-print-one><Icon name="printer" className="size-4" />{t("พิมพ์ใบแจ้ง / PDF", "Print / PDF")}</Link>
        )}
      </div>
      <Notice sp={sp} lang={lang} />

      <section className="card space-y-3">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
          <div><dt className="text-xs text-mute">{t("ชื่อผู้เช่า (ของเดือนนั้น)", "Tenant (that month)")}</dt><dd className="font-medium">{b.tenant_name ?? "—"}</dd></div>
          <div><dt className="text-xs text-mute">{t("เดือนที่เรียกเก็บ", "Billing month")}</dt><dd className="font-medium">{monthName(month, lang)}</dd></div>
          <div><dt className="text-xs text-mute">{t("วันที่ในเอกสาร", "Document date")}</dt><dd className="font-medium">{docDate}</dd></div>
          {b.tenant_address && <div className="col-span-2 sm:col-span-3"><dt className="text-xs text-mute">{t("ที่อยู่", "Address")}</dt><dd>{b.tenant_address}</dd></div>}
        </dl>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-line">
            <tr><td className="py-2">{t("ค่าเช่า", "Rent")}</td><td className="py-2 text-right tabular-nums">{money(b.rent)}</td></tr>
            <tr><td className="py-2">{t("ค่าน้ำ", "Water")}</td><td className="py-2 text-right tabular-nums">{money(b.water)}</td></tr>
            <tr><td className="py-2">{t("ค่าไฟ", "Electricity")}{units !== null && <span className="block text-xs text-mute">{t("มิเตอร์", "Meter")} {b.electric_prev} → {b.electric_curr} = {units} {t("หน่วย", "units")}</span>}</td><td className="py-2 text-right tabular-nums">{money(b.electric_amount)}</td></tr>
            {b.common_fee !== null && <tr><td className="py-2">{t("ค่าส่วนกลาง", "Common fee")}</td><td className="py-2 text-right tabular-nums">{money(b.common_fee)}</td></tr>}
            <tr className="font-bold"><td className="py-2">{t("รวม", "Total")}</td><td className="py-2 text-right tabular-nums" data-total>{money(b.total)}</td></tr>
            <tr className="text-ok"><td className="py-2">{t("รับเงินแล้ว (มีหลักฐาน)", "Received (with evidence)")}</td><td className="py-2 text-right tabular-nums" data-paid>{money(paid)}</td></tr>
            <tr className={left > 0 ? "text-warn" : "text-mute"}><td className="py-2">{t("คงเหลือ", "Left")}</td><td className="py-2 text-right tabular-nums">{money(left)}</td></tr>
          </tbody>
        </table>
        <p className="text-xs text-mute">{t("บิลย้อนหลังไม่ถูกนับเป็นรายรับหรือยอดค้างของระบบเอง จะนับเฉพาะเงินที่บันทึกรับพร้อมหลักฐานในหน้านี้", "Back bills never count as income or money owed by themselves; only money recorded here with evidence is counted on this page.")}</p>
        {b.legacy_note && <p className="text-xs text-mute">{t("หมายเหตุ", "Note")}: {b.legacy_note}</p>}
        {b.file_name && <p className="text-xs text-mute" data-source>{t("ที่มา", "Source")}: {b.file_name}</p>}
      </section>

      {b.bill_state === "draft" && (
        <section className="card space-y-2" data-draft>
          <h2 className="font-semibold">{t("บิลร่าง", "Draft")}</h2>
          <p className="text-sm text-mute">{t(`ตรวจยอดแล้วกด ออกบิล ระบบจะให้เลขที่และลงวันที่วันนี้ (${fmtDate(today, lang, { dateStyle: "medium" })}) ไม่ลงวันที่ย้อนหลัง`, `Check, then issue: it gets a number and today's date (${fmtDate(today, lang, { dateStyle: "medium" })}), never an earlier date.`)}</p>
          <div className="flex flex-wrap gap-2">
            <form action={legacyIssueAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="bill" value={id} /><button className="btn-primary min-h-11" data-issue>{t("ออกบิล", "Issue")}</button></form>
            <form action={legacyDiscardAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="bill" value={id} /><input type="hidden" name="month" value={month} /><button className="btn min-h-11 text-bad">{t("ลบร่างนี้", "Delete draft")}</button></form>
          </div>
        </section>
      )}

      {b.bill_state !== "draft" && b.status !== "ignored" && total > 0 && (
        <section id="pay" className="card scroll-mt-20 space-y-3">
          <h2 className="font-semibold">{t("รับเงินย้อนหลัง", "Record a back payment")}</h2>
          {(pays ?? []).length > 0 && (
            <ul className="divide-y divide-line text-sm" data-payments>
              {(pays ?? []).map((x) => (
                <li key={x.id} className={`flex flex-wrap items-center gap-2 py-2 ${x.voided_at ? "opacity-60" : ""}`}>
                  <span className="min-w-0 flex-1"><b className="tabular-nums">฿{fmtMoney(x.amount)}</b> · {fmtDate(x.paid_on, lang, { dateStyle: "medium" })} · {x.receipt_no}
                    <span className="block text-xs text-mute">{t("หลักฐาน", "Evidence")}: {x.evidence}{x.voided_at ? ` · ${t("ยกเลิกแล้ว", "voided")}: ${x.void_reason}` : ""}</span></span>
                  {!x.voided_at && <>
                    <Link href={`/doc/legacy/receipt/${x.id}`} className="btn min-h-10 text-sm" data-receipt><Icon name="printer" className="size-4" />{t("ใบเสร็จ", "Receipt")}</Link>
                    <details className="w-full sm:w-auto">
                      <summary className="cursor-pointer text-xs text-bad">{t("ยกเลิกรายการนี้", "Cancel this")}</summary>
                      <form action={legacyPayVoidAction} className="mt-1 flex gap-2">
                        <input type="hidden" name="back" value={`${back}#pay`} /><input type="hidden" name="payment" value={x.id} />
                        <input name="reason" required className="field min-h-10" placeholder={t("เหตุผล", "Reason")} aria-label={t("เหตุผล", "Reason")} />
                        <button className="btn min-h-10 text-bad">{t("ยกเลิก", "Cancel")}</button>
                      </form>
                    </details>
                  </>}
                </li>
              ))}
            </ul>
          )}
          {left > 0 ? (
            <form action={legacyPayAction} className="grid gap-2 sm:grid-cols-2" data-pay-form>
              <input type="hidden" name="back" value={`${back}#pay`} /><input type="hidden" name="bill" value={id} />
              <label className="label">{t("จำนวนเงิน (บาท)", "Amount (THB)")}<input name="amount" inputMode="decimal" required defaultValue={String(left)} className="field" /></label>
              <label className="label">{t("วันที่ได้รับเงินจริง", "Date actually received")}<input name="paid_on" type="date" required max={today} className="field" /></label>
              <label className="label">{t("วิธีชำระ", "Method")}
                <select name="method" className="field" defaultValue="transfer">
                  <option value="transfer">{t("โอนเงิน", "Bank transfer")}</option><option value="cash">{t("เงินสด", "Cash")}</option>
                  <option value="promptpay">{t("พร้อมเพย์", "PromptPay")}</option><option value="other">{t("อื่น ๆ", "Other")}</option>
                </select>
              </label>
              <label className="label">{t("หลักฐาน", "Evidence")}<input name="evidence" required minLength={3} className="field" placeholder={t("เช่น รายการเดินบัญชี กสิกร 3 ม.ค.", "e.g. bank statement line, 3 Jan")} /></label>
              <button className="btn-primary min-h-11 sm:col-span-2">{t("บันทึกรับเงิน", "Record payment")}</button>
              <p className="text-xs text-mute sm:col-span-2">{t("ระบบไม่ให้บันทึกเกินยอดคงเหลือ และไม่รับรายการซ้ำ (ยอด วันที่ และหลักฐานเดียวกัน) ใบเสร็จออกได้หลังบันทึกเท่านั้น", "Never more than what is left, and the same payment can't be recorded twice. A receipt exists only after recording.")}</p>
            </form>
          ) : <p className="rounded-xl bg-ok-bg px-3 py-2 text-sm text-ok">{t("รับเงินครบแล้ว", "Paid in full")}</p>}
        </section>
      )}

      {b.bill_state !== "draft" && paid === 0 && (
        <details className="card" data-status>
          <summary className="cursor-pointer font-semibold">{t("ยืนยันสถานะโดยไม่บันทึกเงิน", "Set status without recording money")}</summary>
          <p className="mt-1 text-xs text-mute">{t("ใช้เมื่อรู้ผลแต่ไม่มีรายการเงินให้บันทึก (จะไม่มีใบเสร็จ)", "When you know the outcome but have no payment to record (no receipt).")}</p>
          <form action={legacyStatusAction} className="mt-2 grid gap-2 sm:grid-cols-3">
            <input type="hidden" name="back" value={back} /><input type="hidden" name="bill" value={id} />
            <select name="status" className="field" defaultValue={b.status} aria-label={t("สถานะ", "Status")}>
              <option value="unverified">{t("ยังไม่ยืนยัน", "Unverified")}</option><option value="confirmed_paid">{t("ยืนยันว่าชำระแล้ว", "Confirmed paid")}</option>
              <option value="confirmed_unpaid">{t("ยืนยันว่ายังค้าง", "Confirmed unpaid")}</option><option value="ignored">{t("ไม่ใช้", "Not used")}</option>
            </select>
            <input name="note" className="field" placeholder={t("หลักฐาน", "Evidence")} aria-label={t("หลักฐาน", "Evidence")} />
            <button className="btn min-h-11">{t("บันทึก", "Save")}</button>
          </form>
        </details>
      )}

      <details className="card" data-edit>
        <summary className="cursor-pointer font-semibold">{t("แก้ไขข้อมูลที่ผิด", "Correct a mistake")}</summary>
        {paid > 0 ? <p className="mt-2 text-sm text-warn">{t("บิลนี้บันทึกรับเงินแล้ว ต้องยกเลิกรายการรับเงินก่อนจึงแก้ยอดได้", "This bill has a recorded payment; cancel it before changing the amounts.")}</p> : (
          <form action={legacyUpdateAction} className="mt-3 grid gap-2 sm:grid-cols-2">
            <input type="hidden" name="back" value={back} /><input type="hidden" name="bill" value={id} />
            <label className="label sm:col-span-2">{t("ชื่อผู้เช่า", "Tenant")}<input name="tenant_name" defaultValue={b.tenant_name ?? ""} className="field" /></label>
            <label className="label sm:col-span-2">{t("ที่อยู่", "Address")}<input name="tenant_address" defaultValue={b.tenant_address ?? ""} className="field" /></label>
            {FIELD.map(([k, th, en]) => (
              <label key={k} className="label">{t(th, en)}<input name={k} inputMode="decimal" defaultValue={b[k] ?? ""} className="field" placeholder={t("เว้นว่าง = ไม่มีรายการนี้", "blank = not on the bill")} /></label>
            ))}
            <label className="label sm:col-span-2">{t("เหตุผลที่แก้ (บันทึกไว้ในประวัติ)", "Why (kept in the history)")}<input name="reason" required className="field" /></label>
            <button className="btn-primary min-h-11 sm:col-span-2">{t("บันทึกการแก้ไข", "Save correction")}</button>
            <p className="text-xs text-mute sm:col-span-2">{t("ยอดรวมคิดจากผลรวมรายการ ข้อมูลเดิมเก็บไว้ในประวัติด้านล่าง", "The total is the sum of the lines; the old values stay in the history below.")}</p>
          </form>
        )}
      </details>

      {(edits ?? []).length > 0 && (
        <section className="card space-y-2" data-edits={(edits ?? []).length}>
          <h2 className="font-semibold">{t("ประวัติการแก้ไข", "Change history")}</h2>
          <ul className="divide-y divide-line text-sm">
            {(edits ?? []).map((e) => {
              const bf = (e.before ?? {}) as Record<string, unknown>, af = (e.after ?? {}) as Record<string, unknown>;
              const changed = Object.keys(af).filter((k) => String(bf[k] ?? "") !== String(af[k] ?? ""));
              return (
                <li key={e.id} className="py-2">
                  <span className="text-xs text-mute">{new Date(e.changed_at).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}</span>
                  <span className="block">{t("เหตุผล", "Why")}: {e.reason}</span>
                  <ul className="mt-1 text-xs">{changed.map((k) => <li key={k}>{label(k)}: <s className="text-mute">{String(bf[k] ?? "—")}</s> → <b>{String(af[k] ?? "—")}</b></li>)}</ul>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}

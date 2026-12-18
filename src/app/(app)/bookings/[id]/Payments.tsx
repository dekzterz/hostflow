import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MyProperty } from "@/lib/session";
import { todayInBangkok } from "@/lib/session";
import { can } from "@/lib/perm";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { PAY_KIND, PAY_METHOD, label } from "@/lib/money";
import { issueReceiptAction, recordPaymentAction, voidPaymentAction, voidReceiptAction } from "../../money/actions";

type B = { id: string; channel: string; gross_amount: number | string | null; channel_fee: number | string; expected_net: number | string };
type Pay = {
  id: string; kind: string; method: string; amount: string; received_on: string; reference: string | null;
  voided_at: string | null; void_reason: string | null;
  receipts: { id: string; number: string; language: string; voided_at: string | null }[];
};

/** Money for one booking: expected vs received, payments, refunds and receipts. */
export async function Payments({ supabase, prop, b, lang, dupError }: { supabase: SupabaseClient; prop: MyProperty; b: B; lang: "th" | "en"; dupError: boolean }) {
  if (!can(prop, "finance_view")) return null;
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const edit = can(prop, "finance_edit");
  const back = `/bookings/${b.id}`;
  const { data } = await supabase
    .from("payments")
    .select("id,kind,method,amount,received_on,reference,voided_at,void_reason,receipts(id,number,language,voided_at)")
    .eq("reservation_id", b.id)
    .order("received_on")
    .order("created_at");
  const pays = (data ?? []) as Pay[];
  const live = pays.filter((p) => !p.voided_at);
  const received = live.reduce((s, p) => s + (p.kind === "refund" ? -1 : 1) * Math.round(Number(p.amount) * 100), 0) / 100;
  const priced = b.gross_amount !== null && b.gross_amount !== "";
  const outstanding = priced ? Math.round((Number(b.expected_net) - received) * 100) / 100 : null;
  const airbnb = b.channel === "airbnb";
  const kinds = airbnb ? ["channel_payout", "refund"] : ["deposit", "payment", "refund"];
  const methods = airbnb ? ["airbnb", "transfer", "other"] : ["transfer", "promptpay", "cash", "other"];

  return (
    <section id="pay" className="card space-y-3 text-sm">
      <h2 className="font-semibold">{t("การเงินของการจองนี้", "Money for this booking")}</h2>
      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-soft p-2"><dt className="text-xs text-mute">{t("ควรได้รับ", "Expected")}</dt><dd className="font-semibold">{priced ? `฿${fmtMoney(b.expected_net)}` : "-"}</dd></div>
        <div className="rounded-xl bg-soft p-2"><dt className="text-xs text-mute">{t("ได้รับแล้ว", "Received")}</dt><dd className="font-semibold">฿{fmtMoney(received)}</dd></div>
        <div className={`rounded-xl p-2 ${outstanding !== null && outstanding > 0 ? "bg-warn-bg text-warn" : "bg-sage2"}`}>
          <dt className="text-xs">{outstanding !== null && outstanding < 0 ? t("รับเกิน", "Overpaid") : t("ค้างรับ", "Outstanding")}</dt>
          <dd className="font-semibold">{outstanding === null ? t("ยังไม่มีราคา", "No price") : `฿${fmtMoney(Math.abs(outstanding))}`}</dd>
        </div>
      </dl>
      {airbnb && <p className="text-xs text-mute">{t("Airbnb: ควรได้รับ = ราคาที่แขกจ่าย − ค่าธรรมเนียม Airbnb ของการจองนี้ บันทึกเงินที่ Airbnb โอนเข้าบัญชีเป็น \"Airbnb โอนให้\" (Airbnb ออกใบเสร็จให้แขกเอง)", "Airbnb: expected = guest price − this booking's Airbnb fee. Record the money Airbnb sends you as \"Airbnb payout\" (Airbnb issues the guest's receipt).")}</p>}

      {pays.length > 0 && (
        <ul className="divide-y divide-line">
          {pays.map((p) => {
            const rc = p.receipts.find((r) => !r.voided_at);
            const old = p.receipts.filter((r) => r.voided_at);
            return (
              <li key={p.id} className={`space-y-1 py-2 ${p.voided_at ? "opacity-60" : ""}`}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className={p.voided_at ? "line-through" : ""}>
                      {label(PAY_KIND, p.kind, lang)} · {label(PAY_METHOD, p.method, lang)}
                    </div>
                    <div className="text-xs text-mute">{fmtDate(p.received_on, lang, { dateStyle: "medium" })}{p.reference ? ` · ${t("อ้างอิง", "ref")} ${p.reference}` : ""}</div>
                    {p.voided_at && <div className="text-xs text-bad">{t("ยกเลิกแล้ว", "Voided")}: {p.void_reason}</div>}
                  </div>
                  <b className={p.kind === "refund" ? "text-bad" : ""}>{p.kind === "refund" ? "−" : ""}฿{fmtMoney(p.amount)}</b>
                </div>
                {!p.voided_at && (
                  <div className="flex flex-wrap items-center gap-2">
                    {rc ? (
                      <>
                        <Link href={`/receipt/${rc.id}?lang=th`} className="rounded-lg bg-sage2 px-2 py-1">{t("ใบเสร็จ", "Receipt")} {rc.number} (TH)</Link>
                        <Link href={`/receipt/${rc.id}?lang=en`} className="rounded-lg bg-sage2 px-2 py-1">EN</Link>
                      </>
                    ) : (p.kind === "deposit" || p.kind === "payment") && edit ? (
                      <form action={issueReceiptAction} className="flex gap-1">
                        <input type="hidden" name="back" value={back} /><input type="hidden" name="payment" value={p.id} />
                        <button name="lang" value="th" className="btn min-h-9 px-3">{t("ออกใบเสร็จ", "Issue receipt")}</button>
                      </form>
                    ) : null}
                    {edit && (
                      <details className="w-full">
                        <summary className="cursor-pointer text-xs text-bad">{t("ยกเลิกรายการนี้ / ใบเสร็จ", "Void this entry / receipt")}</summary>
                        <div className="mt-2 space-y-2">
                          {rc && (
                            <form action={voidReceiptAction} className="flex gap-2">
                              <input type="hidden" name="back" value={back} /><input type="hidden" name="receipt" value={rc.id} />
                              <input name="reason" className="field min-h-9" placeholder={t("เหตุผลยกเลิกใบเสร็จ", "Reason")} aria-label={t("เหตุผลยกเลิกใบเสร็จ", "Receipt void reason")} required />
                              <button className="btn min-h-9 shrink-0 text-bad">{t("ยกเลิกใบเสร็จ", "Void receipt")}</button>
                            </form>
                          )}
                          <form action={voidPaymentAction} className="flex gap-2">
                            <input type="hidden" name="back" value={back} /><input type="hidden" name="payment" value={p.id} />
                            <input name="reason" className="field min-h-9" placeholder={t("เหตุผล เช่น บันทึกผิด", "Reason, e.g. entered by mistake")} aria-label={t("เหตุผลยกเลิกรายการเงิน", "Payment void reason")} required />
                            <button className="btn min-h-9 shrink-0 text-bad">{t("ยกเลิกรายการ", "Void")}</button>
                          </form>
                          <p className="text-xs text-mute">{t("รายการที่ยกเลิกจะยังเก็บไว้ในประวัติ ไม่ถูกลบ", "Voided entries stay in the history; nothing is deleted.")}</p>
                        </div>
                      </details>
                    )}
                  </div>
                )}
                {old.length > 0 && <div className="text-xs text-mute">{t("ใบเสร็จที่ยกเลิกแล้ว", "Voided receipts")}: {old.map((r) => r.number).join(", ")}</div>}
              </li>
            );
          })}
        </ul>
      )}

      {edit && (
        <details open={dupError || pays.length === 0} className="rounded-xl border border-line p-3">
          <summary className="cursor-pointer font-medium">+ {t("บันทึกรับเงิน / คืนเงิน", "Record money in / refund")}</summary>
          <form action={recordPaymentAction} className="mt-2 space-y-2">
            <input type="hidden" name="back" value={back} /><input type="hidden" name="reservation" value={b.id} />
            <input type="hidden" name="idem" value={crypto.randomUUID()} />
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="kind">{t("ประเภท", "Type")}</label>
                <select id="kind" name="kind" className="field">{kinds.map((k) => <option key={k} value={k}>{label(PAY_KIND, k, lang)}</option>)}</select></div>
              <div><label className="label" htmlFor="method">{t("ช่องทาง", "Method")}</label>
                <select id="method" name="method" className="field">{methods.map((k) => <option key={k} value={k}>{label(PAY_METHOD, k, lang)}</option>)}</select></div>
              <div><label className="label" htmlFor="amount">{t("จำนวนเงิน (บาท)", "Amount (THB)")}</label>
                <input id="amount" name="amount" inputMode="decimal" className="field" required placeholder="0.00"
                  defaultValue={outstanding !== null && outstanding > 0 ? outstanding.toFixed(2) : ""} /></div>
              <div><label className="label" htmlFor="received_on">{t("วันที่ได้รับ", "Date")}</label>
                <input id="received_on" name="received_on" type="date" className="field" required defaultValue={todayInBangkok()} max={todayInBangkok()} /></div>
            </div>
            <div><label className="label" htmlFor="reference">{t("เลขอ้างอิง / หมายเหตุสลิป (ถ้ามี)", "Reference (optional)")}</label>
              <input id="reference" name="reference" className="field" /></div>
            {dupError && (
              <label className="flex items-center gap-2 rounded-xl bg-warn-bg p-2 text-warn">
                <input type="checkbox" name="allow_duplicate" className="size-5" />
                {t("ยืนยันว่าเป็นเงินอีกก้อนจริง ไม่ใช่บันทึกซ้ำ", "Yes, this is a separate payment, not a duplicate")}
              </label>
            )}
            <button className="btn-primary w-full">{t("บันทึก", "Save")}</button>
          </form>
        </details>
      )}
    </section>
  );
}

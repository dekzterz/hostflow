import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { NewLink } from "@/components/NewLink";
import { LinkList } from "@/components/LinkList";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { PAY_KIND, PAY_METHOD, label } from "@/lib/money";
import { BILL_STATUS, DEPOSIT_ENTRY, DEPOSIT_KIND, LEASE_STATUS, monthName, nowMs, pick } from "@/lib/rent";
import {
  billLinkAction, checkinLinkAction, depositAction, depositReverseAction, leasePaymentAction, moveOutAction, noticeAction,
  receiptAction, renewLeaseAction, revokeBillLinkAction, revokeCheckinLinkAction, voidLeasePaymentAction,
} from "../../actions";

export default async function LeasePage({ params, searchParams }: PageProps<"/monthly/lease/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const now = nowMs();
  const back = `/monthly/lease/${id}`;
  const fin = can(prop, "finance_view"), edit = can(prop, "finance_edit"), ppl = can(prop, "guests"), tm = can(prop, "tm30");

  const { data: l } = await supabase.from("leases")
    .select("id,lease_no,status,start_date,end_date,move_out_date,monthly_rent,deposit_amount,due_day,water_mode,note,moved_in_at,rooms(code),lease_occupants(is_primary,guests(id,full_name,phone,nationality))")
    .eq("id", id).maybeSingle();
  if (!l) notFound();
  const [{ data: bills }, { data: pays }, { data: dep }, { data: ledger }, { data: blinks }, { data: clinks }] = await Promise.all([
    fin ? supabase.from("invoice_balances").select("invoice_id,invoice_no,period_month,kind,status,total,paid,balance,due_date,overdue,source").eq("lease_id", id).order("period_month", { ascending: false }) : Promise.resolve({ data: [] }),
    fin ? supabase.from("payments").select("id,kind,method,amount,received_on,reference,note,voided_at,void_reason,deposit_offset").eq("lease_id", id).order("received_on", { ascending: false }) : Promise.resolve({ data: [] }),
    fin ? supabase.from("deposit_balances").select("kind,balance,received,deducted,refunded").eq("lease_id", id) : Promise.resolve({ data: [] }),
    fin ? supabase.from("deposit_ledger").select("id,kind,entry,delta,entry_date,note,reverses_id").eq("lease_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
    fin ? supabase.from("bill_links").select("id,expires_at,revoked_at,opened_at,created_at").eq("lease_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
    tm ? supabase.from("checkin_links").select("id,expires_at,revoked_at,submissions,max_submissions,created_at").eq("lease_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
  ]);
  const payIds = (pays ?? []).map((p) => p.id);
  const { data: rcpts } = payIds.length
    ? await supabase.from("receipts").select("id,payment_id,number,language").is("voided_at", null).in("payment_id", payIds)
    : { data: [] as { id: string; payment_id: string; number: string; language: string }[] };
  const room = (l.rooms as unknown as { code: string } | null)?.code;
  const occ = (l.lease_occupants as unknown as { is_primary: boolean; guests: { id: string; full_name: string; phone: string | null; nationality: string | null } | null }[]) ?? [];
  const open = (bills ?? []).filter((b) => b.status === "issued" || b.status === "partial");
  const owed = open.reduce((a, b) => a + Number(b.balance), 0);
  const reversed = new Set((ledger ?? []).map((e) => e.reverses_id).filter(Boolean));
  const rcpt = new Map((rcpts ?? []).map((r) => [r.payment_id, r]));
  const active = l.status === "active" || l.status === "notice";
  const idem = crypto.randomUUID();
  const depTotal = (dep ?? []).reduce((a, d) => a + Number(d.balance), 0);

  return (
    <div className="space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ห้องรายเดือน", "Monthly rooms")}</Link>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{t("ห้อง", "Room")} {room}</h1>
          <p className="text-sm text-mute">{l.lease_no} · ฿{fmtMoney(l.monthly_rent)}/{t("เดือน", "month")} · {t("ครบกำหนดวันที่", "due day")} {l.due_day}</p>
        </div>
        <span className={`rounded-full px-2 py-1 text-xs ${LEASE_STATUS[l.status][2]}`}>{pick(LEASE_STATUS, l.status, lang)}</span>
      </div>
      <Notice sp={sp} lang={lang} />
      <NewLink lang={lang} />

      <section className="card space-y-1 text-sm">
        {ppl && occ.map((o) => o.guests && (
          <div key={o.guests.id} className="flex justify-between gap-2">
            <span><b>{o.guests.full_name}</b>{o.is_primary ? "" : ` (${t("ผู้พักร่วม", "co-tenant")})`}</span>
            <span className="text-mute">{o.guests.nationality ?? "-"}{o.guests.phone ? ` · ${o.guests.phone}` : ""}</span>
          </div>
        ))}
        <div className="text-mute">
          {fmtDate(l.start_date, lang, { dateStyle: "medium" })} → {l.move_out_date ? fmtDate(l.move_out_date, lang, { dateStyle: "medium" }) : l.end_date ? fmtDate(l.end_date, lang, { dateStyle: "medium" }) : t("รายเดือนต่อเนื่อง", "rolling")}
          {" · "}{t("น้ำ", "water")}: {l.water_mode === "metered" ? t("ตามมิเตอร์", "metered") : l.water_mode === "none" ? t("ไม่คิด", "none") : t("เหมาจ่าย", "flat")}
        </div>
        {l.note && <div className="text-mute">{l.note}</div>}
      </section>

      {fin && (
        <section className="card space-y-2 text-sm" id="bills">
          <div className="flex justify-between"><h2 className="font-semibold">{t("บิล", "Bills")}</h2>{owed > 0 && <b className="text-warn">{t("ค้างรวม", "Owed")} ฿{fmtMoney(owed)}</b>}</div>
          {(bills ?? []).length === 0 ? <p className="text-mute">{t("ยังไม่มีบิล ออกบิลได้ที่ ห้องรายเดือน → ออกบิล", "No bills yet. Make them in Monthly → Bills.")}</p> : (
            <ul className="divide-y divide-line">
              {(bills ?? []).map((b) => (
                <li key={b.invoice_id}>
                  <Link href={`/monthly/bill/${b.invoice_id}`} className="flex items-center justify-between gap-2 py-2">
                    <span>{b.period_month ? monthName(b.period_month.slice(0, 7), lang) : b.kind}{b.invoice_no ? ` · ${b.invoice_no}` : ""}{b.source === "import" ? ` · ${t("นำเข้า", "imported")}` : ""}</span>
                    <span className="text-right">
                      <span className={`rounded-full px-2 py-0.5 text-xs ${BILL_STATUS[b.status][2]}`}>{b.overdue ? t("เลยกำหนด", "Overdue") : pick(BILL_STATUS, b.status, lang)}</span>
                      <span className="block">฿{fmtMoney(b.total)}{Number(b.balance) > 0 && b.status !== "draft" && b.status !== "void" ? ` · ${t("ค้าง", "owes")} ฿${fmtMoney(b.balance)}` : ""}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {edit && open.length > 0 && (
        <form action={leasePaymentAction} className="card space-y-3 text-sm" id="pay">
          <h2 className="font-semibold">{t("รับเงินค่าเช่า", "Record a payment")}</h2>
          <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} /><input type="hidden" name="idem" value={idem} />
          <fieldset className="space-y-1">
            <legend className="label">{t("ชำระบิลไหน (ไม่เลือก = บิลเก่าสุดก่อน)", "Which bills (none = oldest first)")}</legend>
            {open.map((b) => (
              <label key={b.invoice_id} className="flex items-center gap-2"><input type="checkbox" name="invoice_ids" value={b.invoice_id} className="size-5" />
                {b.period_month ? monthName(b.period_month.slice(0, 7), lang) : b.invoice_no} · {t("ค้าง", "owes")} ฿{fmtMoney(b.balance)}</label>
            ))}
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label" htmlFor="amount">{t("จำนวนเงิน", "Amount")}</label><input id="amount" name="amount" inputMode="decimal" className="field" defaultValue={owed.toFixed(2)} required /></div>
            <div><label className="label" htmlFor="received_on">{t("วันที่ได้รับ", "Received on")}</label><input id="received_on" name="received_on" type="date" className="field" defaultValue={today} max={today} required /></div>
            <div><label className="label" htmlFor="method">{t("ช่องทาง", "Method")}</label>
              <select id="method" name="method" className="field">{["transfer", "promptpay", "cash", "other"].map((m) => <option key={m} value={m}>{label(PAY_METHOD, m, lang)}</option>)}</select></div>
            <div><label className="label" htmlFor="reference">{t("อ้างอิง", "Reference")}</label><input id="reference" name="reference" className="field" /></div>
          </div>
          <p className="text-xs text-mute">{t("รับเงินบางส่วนได้ ยอดที่เหลือจะยังค้างอยู่ในบิล รับเกินยอดค้างไม่ได้", "Part payments are fine; the rest stays owed. You can't take more than is owed.")}</p>
          <button className="btn-primary w-full">{t("บันทึกการรับเงิน", "Save payment")}</button>
        </form>
      )}

      {fin && (pays ?? []).length > 0 && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">{t("ประวัติเงินเข้า-ออก", "Money history")}</h2>
          <ul className="divide-y divide-line">
            {(pays ?? []).map((p) => {
              const r = rcpt.get(p.id);
              return (
                <li key={p.id} className={`py-2 ${p.voided_at ? "opacity-60" : ""}`}>
                  <div className="flex justify-between gap-2">
                    <span className={p.voided_at ? "line-through" : ""}>
                      {p.deposit_offset ? t("หักจากเงินประกัน", "From deposit") : p.kind === "deposit" ? t("รับเงินประกัน", "Deposit received") : p.kind === "refund" ? t("คืนเงิน", "Refund") : label(PAY_KIND, p.kind, lang)}
                      {" · "}{fmtDate(p.received_on, lang)}{p.deposit_offset ? "" : ` · ${label(PAY_METHOD, p.method, lang)}`}
                    </span>
                    <b>{p.kind === "refund" ? "−" : ""}฿{fmtMoney(p.amount)}</b>
                  </div>
                  {p.voided_at && <div className="text-xs text-bad">{t("ยกเลิก", "Voided")}: {p.void_reason}</div>}
                  {!p.voided_at && edit && !p.deposit_offset && p.kind !== "refund" && (
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      {r ? <Link className="text-xs text-sage underline" href={`/receipt/${r.id}?lang=${r.language}`}>{t("ใบเสร็จ", "Receipt")} {r.number}</Link> : (
                        <details>
                          <summary className="cursor-pointer text-xs text-sage">{t("ออกใบเสร็จ", "Issue receipt")}</summary>
                          <form action={receiptAction} className="mt-1 grid grid-cols-2 gap-2">
                            <input type="hidden" name="back" value={back} /><input type="hidden" name="payment" value={p.id} />
                            <input name="issued_on" type="date" className="field min-h-9" defaultValue={today} max={today} aria-label={t("วันที่ใบเสร็จ", "Receipt date")} />
                            <select name="lang" className="field min-h-9" aria-label={t("ภาษา", "Language")}><option value="th">ไทย</option><option value="en">English</option></select>
                            <input name="reason" className="field col-span-2 min-h-9" placeholder={t("เหตุผล (ถ้าลงวันที่ย้อนหลัง)", "Reason (if backdated)")} />
                            <button className="btn col-span-2 min-h-9">{t("ออกใบเสร็จ", "Issue")}</button>
                          </form>
                        </details>
                      )}
                      {p.kind === "payment" && (
                        <details>
                          <summary className="cursor-pointer text-xs text-bad">{t("ยกเลิกรายการ", "Void")}</summary>
                          <form action={voidLeasePaymentAction} className="mt-1 flex gap-2">
                            <input type="hidden" name="back" value={back} /><input type="hidden" name="payment" value={p.id} />
                            <input name="reason" className="field min-h-9" placeholder={t("เหตุผล", "Reason")} required aria-label={t("เหตุผล", "Reason")} />
                            <button className="btn min-h-9 text-bad">{t("ยกเลิก", "Void")}</button>
                          </form>
                        </details>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {fin && (
        <section className="card space-y-2 text-sm" id="deposit">
          <div className="flex justify-between"><h2 className="font-semibold">{t("เงินประกัน (ไม่ใช่รายได้)", "Deposit (not income)")}</h2><b>฿{fmtMoney(depTotal)}</b></div>
          <p className="text-xs text-mute">{t("ตามสัญญา", "Agreed")} ฿{fmtMoney(l.deposit_amount)}{(dep ?? []).map((d) => ` · ${pick(DEPOSIT_KIND, d.kind, lang)} ${t("รับ", "in")} ${fmtMoney(d.received)} ${t("หัก", "ded.")} ${fmtMoney(d.deducted)} ${t("คืน", "ref.")} ${fmtMoney(d.refunded)}`).join("")}</p>
          {(ledger ?? []).length > 0 && (
            <ul className="divide-y divide-line">
              {(ledger ?? []).map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span>{pick(DEPOSIT_ENTRY, e.entry, lang)} · {pick(DEPOSIT_KIND, e.kind, lang)} · {fmtDate(e.entry_date, lang)}{e.note ? ` · ${e.note}` : ""}</span>
                  <span className="flex items-center gap-2">
                    <b className={Number(e.delta) < 0 ? "text-warn" : ""}>{Number(e.delta) > 0 ? "+" : "−"}฿{fmtMoney(Math.abs(Number(e.delta)))}</b>
                    {edit && e.entry !== "reversal" && e.entry !== "forfeit" && !reversed.has(e.id) && (
                      <details className="text-xs">
                        <summary className="cursor-pointer text-bad">{t("ยกเลิก", "Undo")}</summary>
                        <form action={depositReverseAction} className="mt-1 flex gap-1">
                          <input type="hidden" name="back" value={back} /><input type="hidden" name="entry" value={e.id} />
                          <input name="reason" className="field min-h-9" placeholder={t("เหตุผล", "Reason")} required aria-label={t("เหตุผล", "Reason")} />
                          <button className="btn min-h-9">OK</button>
                        </form>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {edit && (
            <details>
              <summary className="cursor-pointer text-sage">{t("รับ / หัก / คืน เงินประกัน", "Receive / deduct / refund")}</summary>
              <form action={depositAction} className="mt-2 grid grid-cols-2 gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} /><input type="hidden" name="idem" value={idem} />
                <select name="op" className="field" aria-label={t("รายการ", "Action")}>
                  <option value="receive">{t("รับเงินประกัน", "Receive")}</option>
                  <option value="deduct">{t("หักชำระบิล", "Deduct to a bill")}</option>
                  <option value="refund">{t("คืนผู้เช่า", "Refund")}</option>
                  <option value="forfeit">{t("ยึดเป็นรายได้", "Keep as income")}</option>
                </select>
                <select name="kind" className="field" aria-label={t("ประเภท", "Type")}>{Object.keys(DEPOSIT_KIND).map((k) => <option key={k} value={k}>{pick(DEPOSIT_KIND, k, lang)}</option>)}</select>
                <input name="amount" inputMode="decimal" className="field" placeholder={t("จำนวนเงิน", "Amount")} required aria-label={t("จำนวนเงิน", "Amount")} />
                <input name="date" type="date" className="field" defaultValue={today} max={today} aria-label={t("วันที่", "Date")} />
                <select name="method" className="field" aria-label={t("ช่องทาง", "Method")}>{["transfer", "cash", "promptpay", "other"].map((m) => <option key={m} value={m}>{label(PAY_METHOD, m, lang)}</option>)}</select>
                <select name="invoice_id" className="field" aria-label={t("บิล (เมื่อหักชำระ)", "Bill (for a deduction)")}>
                  <option value="">{t("บิล (เมื่อหักชำระ)", "Bill (for deduction)")}</option>
                  {open.map((b) => <option key={b.invoice_id} value={b.invoice_id}>{b.invoice_no} · ฿{fmtMoney(b.balance)}</option>)}
                </select>
                <input name="note" className="field col-span-2" placeholder={t("หมายเหตุ / เหตุผล", "Note / reason")} />
                <button className="btn-primary col-span-2">{t("บันทึก", "Save")}</button>
              </form>
            </details>
          )}
        </section>
      )}

      {(tm || edit) && active && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">{t("ลิงก์สำหรับผู้เช่า", "Links for the tenant")}</h2>
          {tm && (
            <div className="space-y-2">
              <form action={checkinLinkAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="stay" value={id} /><input type="hidden" name="kind" value="monthly" />
                <div><label className="label" htmlFor="guests">{t("จำนวนคน", "People")}</label><input id="guests" name="guests" type="number" min={1} max={10} defaultValue={Math.max(1, occ.length)} className="field w-20" /></div>
                <div><label className="label" htmlFor="days">{t("ใช้ได้กี่วัน", "Valid days")}</label><input id="days" name="days" type="number" min={1} max={60} defaultValue={7} className="field w-20" /></div>
                <button className="btn">{t("สร้างลิงก์เช็กอิน (กรอกข้อมูลบัตร/พาสปอร์ต)", "Create check-in link")}</button>
              </form>
              <LinkList now={now} rows={clinks ?? []} back={back} action={revokeCheckinLinkAction} t={t} lang={lang} extra={(r) => `${r.submissions}/${r.max_submissions} ${t("ครั้ง", "sent")}`} />
            </div>
          )}
          {edit && (
            <div className="space-y-2 border-t border-line pt-3">
              <form action={billLinkAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
                <div><label className="label" htmlFor="bdays">{t("ใช้ได้กี่วัน", "Valid days")}</label><input id="bdays" name="days" type="number" min={1} max={365} defaultValue={120} className="field w-24" /></div>
                <button className="btn">{t("สร้างลิงก์ดูบิล + แนบสลิป", "Create bill link")}</button>
              </form>
              <p className="text-xs text-mute">{t("สร้างใหม่แล้วลิงก์เก่าของห้องนี้จะถูกยกเลิกอัตโนมัติ ผู้เช่าเห็นเฉพาะบิลของห้องตัวเอง", "A new link revokes the old one. The tenant sees only this room's bills.")}</p>
              <LinkList now={now} rows={blinks ?? []} back={back} action={revokeBillLinkAction} t={t} lang={lang} />
            </div>
          )}
        </section>
      )}

      {ppl && edit && active && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">{t("สัญญา", "Contract")}</h2>
          <details>
            <summary className="cursor-pointer text-sage">{t("ต่อสัญญา / ปรับค่าเช่า", "Renew / change rent")}</summary>
            <form action={renewLeaseAction} className="mt-2 grid grid-cols-2 gap-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
              <div><label className="label" htmlFor="r_end">{t("สิ้นสุดใหม่ (ว่าง = ต่อเนื่อง)", "New end (blank = rolling)")}</label><input id="r_end" name="end_date" type="date" className="field" /></div>
              <div><label className="label" htmlFor="r_rent">{t("ค่าเช่าใหม่ (ว่าง = เท่าเดิม)", "New rent (blank = same)")}</label><input id="r_rent" name="monthly_rent" inputMode="decimal" className="field" /></div>
              <input name="note" className="field col-span-2" placeholder={t("หมายเหตุ", "Note")} aria-label={t("หมายเหตุ", "Note")} />
              <button className="btn col-span-2">{t("บันทึกการต่อสัญญา", "Save renewal")}</button>
            </form>
          </details>
          {l.status === "active" && (
            <details>
              <summary className="cursor-pointer text-sage">{t("ผู้เช่าแจ้งย้ายออก", "Tenant gives notice")}</summary>
              <form action={noticeAction} className="mt-2 flex gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
                <input name="move_out_date" type="date" className="field" required aria-label={t("วันที่จะย้ายออก", "Planned move-out")} />
                <button className="btn shrink-0">{t("บันทึก", "Save")}</button>
              </form>
            </details>
          )}
          <details>
            <summary className="cursor-pointer text-bad">{t("ย้ายออก (คืนห้อง)", "Move out")}</summary>
            <form action={moveOutAction} className="mt-2 grid grid-cols-2 gap-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
              <div className="col-span-2"><label className="label" htmlFor="mo_date">{t("วันที่ย้ายออกจริง", "Actual move-out date")}</label><input id="mo_date" name="move_out_date" type="date" className="field" defaultValue={l.move_out_date ?? today} required /></div>
              <div><label className="label" htmlFor="mo_e">{t("มิเตอร์ไฟวันออก", "Electric meter")}</label><input id="mo_e" name="read_electric" inputMode="decimal" className="field" /></div>
              <div><label className="label" htmlFor="mo_w">{t("มิเตอร์น้ำ", "Water meter")}</label><input id="mo_w" name="read_water" inputMode="decimal" className="field" /></div>
              <textarea name="inspection_note" className="field col-span-2 py-2" rows={2} placeholder={t("ผลตรวจห้อง (ความเสียหาย ของหาย)", "Room check (damage, missing items)")} aria-label={t("ผลตรวจห้อง", "Room check")} />
              <button className="btn col-span-2 text-bad">{t("ยืนยันย้ายออก", "Confirm move-out")}</button>
              <p className="col-span-2 text-xs text-mute">{t("หลังย้ายออก: ออกบิลเดือนสุดท้าย (คิดค่าเช่าตามวัน) แล้วหัก/คืนเงินประกันในหัวข้อเงินประกัน", "After move-out: make the last bill (rent by days), then deduct/refund the deposit above.")}</p>
            </form>
          </details>
        </section>
      )}
    </div>
  );
}

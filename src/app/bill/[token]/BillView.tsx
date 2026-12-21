"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { errorText } from "@/lib/errors";
import { fileToPayload } from "@/lib/shrink";
import type { PayQr } from "@/lib/promptpay";

type Line = { kind: string; description: string; amount: number; prev: number | null; curr: number | null; quantity: number };
type Bill = { id: string; number: string; period_month: string | null; issue_date: string; due_date: string; status: string; total: number; paid: number; balance: number; lines: Line[] | null };
export type BillData = {
  property: string; room: string; note: string | null; pay_to: { bank: string; account_name: string; account_no: string }[];
  bills: Bill[]; slips: { amount: number; transfer_date: string; status: string; reject_reason: string | null; submitted_at: string }[];
};
const money = (v: number) => Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type BillQr = { name: string; masked: string; bills: Record<string, PayQr>; all: PayQr | null } | null;

export type SlipSender = (payload: unknown) => Promise<{ ok: boolean; error?: string; flags?: string[] }>;

/** `submit` is a server action: the bill link page binds it to the token, the tenant account page uses the signed-in lease. */
export function BillView({ submit, data, qr, initialLang }: { submit: SlipSender; data: BillData; qr: BillQr; initialLang: "th" | "en" }) {
  const router = useRouter();
  const [lang, setLang] = useState<"th" | "en">(initialLang);
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const open = data.bills.filter((b) => b.status === "issued" || b.status === "partial");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const [inv, setInv] = useState(open[0]?.id ?? "");
  const [amount, setAmount] = useState(open[0] ? String(open[0].balance) : "");
  const [date, setDate] = useState(today);
  const [note, setNote] = useState("");
  const [file, setFile] = useState<{ b64: string; mime: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const d = (v: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));
  const mn = (v: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));
  const owed = open.reduce((a, b) => a + Number(b.balance), 0);
  const [qrKey, setQrKey] = useState<string>(open.find((b) => qr?.bills[b.id])?.id ?? "");
  const shown = qr ? (qrKey === "all" ? qr.all : qr.bills[qrKey]) ?? null : null;
  function pickQr(k: string) {
    setQrKey(k);
    if (k === "all") setAmount(String(Math.round(owed * 100) / 100));
    else { const b = open.find((x) => x.id === k); if (b) { setInv(b.id); setAmount(String(b.balance)); } }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!file) { setMsg({ ok: false, text: errorText("please attach the slip", lang) }); return; }
    setBusy(true); setMsg(null);
    const r = await submit({ invoice_id: inv || null, amount: amount.replace(/,/g, ""), transfer_date: date, note, file_b64: file.b64, file_mime: file.mime })
      .catch(() => ({ ok: false, error: "network" } as { ok: boolean; error?: string; flags?: string[] }));
    setBusy(false);
    if (r.ok) {
      setMsg({ ok: true, text: t("ส่งสลิปแล้ว เจ้าของหอจะตรวจและยืนยัน", "Slip sent. The owner will check and confirm it.") + (r.flags?.includes("amount_mismatch") ? t(" (ยอดไม่เท่ากับยอดค้าง)", " (amount differs from the balance)") : "") });
      setFile(null); router.refresh();
    } else setMsg({ ok: false, text: r.error === "network" ? t("ส่งไม่สำเร็จ ลองใหม่", "Could not send, try again") : errorText(r.error ?? "", lang) });
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div><p className="text-sm text-mute">{data.property}</p><h1 className="text-2xl font-semibold">{t("บิลห้อง", "Bills, room")} {data.room}</h1></div>
        <button type="button" className="btn min-h-9 px-3 text-sm" onClick={() => setLang(lang === "en" ? "th" : "en")}>{lang === "en" ? "ภาษาไทย" : "English"}</button>
      </div>
      <div className={`card text-center ${owed > 0 ? "border-warn" : ""}`}>
        <div className="text-sm text-mute">{t("ยอดที่ต้องชำระ", "Amount due")}</div>
        <div className={`text-3xl font-semibold ${owed > 0 ? "text-warn" : ""}`}>฿{money(owed)}</div>
      </div>

      {data.bills.map((b) => (
        <details key={b.id} className="card text-sm" open={b.id === open[0]?.id}>
          <summary className="flex cursor-pointer justify-between gap-2">
            <span><b>{b.period_month ? mn(b.period_month) : b.number}</b><span className="block text-xs text-mute">{b.number} · {t("ครบกำหนด", "due")} {d(b.due_date)}</span></span>
            <span className="text-right">฿{money(b.total)}<span className={`block text-xs ${b.status === "paid" ? "text-sage" : "text-warn"}`}>{b.status === "paid" ? t("ชำระแล้ว", "Paid") : b.status === "partial" ? `${t("ค้าง", "Owes")} ฿${money(b.balance)}` : t("รอชำระ", "Unpaid")}</span></span>
          </summary>
          <table className="mt-2 w-full">
            <tbody>
              {(b.lines ?? []).map((l, i) => (
                <tr key={i} className="border-t border-line"><td className="py-1">{l.description}{l.prev !== null ? <span className="block text-xs text-mute">{l.prev} → {l.curr} ({l.quantity} {t("หน่วย", "units")})</span> : null}</td><td className="py-1 text-right">{money(l.amount)}</td></tr>
              ))}
            </tbody>
          </table>
        </details>
      ))}
      {data.bills.length === 0 && <p className="card text-sm text-mute">{t("ยังไม่มีบิล", "No bills yet")}</p>}

      {qr && shown && (
        <section className="card space-y-3 text-sm" aria-labelledby="pp-h">
          <h2 id="pp-h" className="font-semibold">{t("สแกนจ่ายด้วยพร้อมเพย์", "Pay with PromptPay")}</h2>
          {(open.length > 1) && (
            <div className="flex flex-wrap gap-2" role="group" aria-label={t("เลือกยอดที่จะจ่าย", "Choose what to pay")}>
              {open.filter((b) => qr.bills[b.id]).map((b) => (
                <button key={b.id} type="button" className="btn min-h-9 px-3 text-xs" aria-pressed={qrKey === b.id} onClick={() => pickQr(b.id)}>
                  {b.period_month ? mn(b.period_month) : b.number} · ฿{money(b.balance)}</button>
              ))}
              {qr.all && <button type="button" className="btn min-h-9 px-3 text-xs" aria-pressed={qrKey === "all"} onClick={() => pickQr("all")}>{t("ทั้งหมด", "All")} · ฿{money(qr.all.amount)}</button>}
            </div>
          )}
          <div className="mx-auto w-56 max-w-full rounded-xl bg-white p-2 shadow-sm" role="img"
            aria-label={`${t("QR พร้อมเพย์ ยอด", "PromptPay QR for")} ${money(shown.amount)} ${t("บาท", "baht")}`} dangerouslySetInnerHTML={{ __html: shown.svg }} />
          <div className="text-center">
            <div className="text-2xl font-semibold tabular-nums">฿{money(shown.amount)}</div>
            <div className="text-mute">{t("ผู้รับ", "To")} <b className="text-ink">{qr.name}</b> · {qr.masked}</div>
          </div>
          <a className="btn w-full" href={shown.png} download={`promptpay-${data.room}-${shown.amount.toFixed(2)}.png`}>{t("บันทึกรูป QR ไปเปิดในแอปธนาคาร", "Save the QR to open in your bank app")}</a>
          <p className="rounded-xl bg-soft px-3 py-2 text-xs">{t("ตรวจชื่อผู้รับในแอปธนาคารก่อนกดโอน หลังโอนแล้วกรุณาแนบสลิปด้านล่าง การสแกน QR ยังไม่ถือว่าชำระ บิลจะเป็น \"ชำระแล้ว\" เมื่อเจ้าของหอตรวจสลิปและยืนยันเท่านั้น", "Check the receiver name in your bank app before paying, then attach the slip below. Scanning is not payment: the bill is marked paid only after the owner checks and confirms the slip.")}</p>
        </section>
      )}

      {data.pay_to.length > 0 && (
        <section className="card space-y-1 text-sm">
          <h2 className="font-semibold">{t("โอนเงินเข้าบัญชี", "Pay to")}</h2>
          {data.pay_to.map((p, i) => <div key={i}><b>{p.bank}</b> {p.account_no}<span className="block text-mute">{p.account_name}</span></div>)}
          {data.note && <p className="whitespace-pre-line text-xs text-mute">{data.note}</p>}
        </section>
      )}

      {open.length > 0 && (
        <form onSubmit={send} className="card space-y-3 text-sm">
          <h2 className="font-semibold">{t("แนบสลิปโอนเงิน", "Attach your transfer slip")}</h2>
          <div><label className="label" htmlFor="inv">{t("ชำระบิล", "For bill")}</label>
            <select id="inv" className="field" value={inv} onChange={(e) => { setInv(e.target.value); const b = open.find((x) => x.id === e.target.value); if (b) setAmount(String(b.balance)); if (qr?.bills[e.target.value]) setQrKey(e.target.value); }}>
              {open.map((b) => <option key={b.id} value={b.id}>{b.period_month ? mn(b.period_month) : b.number} · ฿{money(b.balance)}</option>)}
            </select></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label" htmlFor="amt">{t("ยอดที่โอน", "Amount sent")}</label><input id="amt" inputMode="decimal" className="field" value={amount} onChange={(e) => setAmount(e.target.value)} required /></div>
            <div><label className="label" htmlFor="dt">{t("วันที่โอน", "Transfer date")}</label><input id="dt" type="date" max={today} className="field" value={date} onChange={(e) => setDate(e.target.value)} required /></div>
          </div>
          <div><label className="label" htmlFor="slip">{t("รูปสลิป", "Slip image")}</label>
            <input id="slip" type="file" accept="image/*,application/pdf" className="field py-2" required
              onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; try { setFile(await fileToPayload(f, 1400)); } catch { setMsg({ ok: false, text: errorText("invalid file", lang) }); } }} /></div>
          <div><label className="label" htmlFor="note">{t("หมายเหตุ (ไม่บังคับ)", "Note (optional)")}</label><input id="note" className="field" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} /></div>
          {msg && <p role={msg.ok ? "status" : "alert"} className={msg.ok ? "rounded-xl bg-sage2 px-3 py-2" : "err"}>{msg.text}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? t("กำลังส่ง…", "Sending…") : t("ส่งสลิป", "Send slip")}</button>
          <p className="text-xs text-mute">{t("ยอดจะถือว่าชำระแล้วเมื่อเจ้าของหอตรวจและยืนยัน", "The bill counts as paid once the owner confirms the slip.")}</p>
        </form>
      )}

      {data.slips.length > 0 && (
        <section className="card text-sm">
          <h2 className="mb-1 font-semibold">{t("สลิปที่ส่งแล้ว", "Slips sent")}</h2>
          <ul className="divide-y divide-line">
            {data.slips.map((s, i) => (
              <li key={i} className="flex justify-between py-1.5">
                <span>{d(s.transfer_date)}{s.reject_reason ? ` · ${s.reject_reason}` : ""}</span>
                <span>฿{money(s.amount)} · {s.status === "approved" ? t("ยืนยันแล้ว", "Confirmed") : s.status === "rejected" ? t("ไม่ผ่าน", "Rejected") : t("รอตรวจ", "Waiting")}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

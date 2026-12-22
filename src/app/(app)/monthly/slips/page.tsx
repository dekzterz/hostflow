import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { slipReviewAction } from "../actions";

/** Slips sent by tenants from their bill link. Approve = the money is recorded on the bill. */
export default async function Slips({ searchParams }: PageProps<"/monthly/slips">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูสลิป", "You don't have permission to see slips")}</p>;
  const edit = can(prop, "finance_edit");
  const { data: slips } = await supabase.from("payment_slips")
    .select("id,lease_id,invoice_id,amount,transfer_date,note,file_id,flags,status,reject_reason,submitted_at,leases(rooms(code)),invoices(invoice_no,total,paid)")
    .eq("property_id", prop.property_id).order("submitted_at", { ascending: false }).limit(40);
  const pending = (slips ?? []).filter((s) => s.status === "pending");
  const images = new Map<string, { mime: string; data: string }>();
  for (const s of pending) {
    const { data } = await supabase.rpc("file_get", { p_file: s.file_id });
    if (data) images.set(s.id, data as { mime: string; data: string });
  }
  const done = (slips ?? []).filter((s) => s.status !== "pending");

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/monthly/rent" className="text-sm text-sage">← {t("จัดการค่าเช่าประจำเดือน", "Monthly rent")}</Link>
      <h1 className="text-2xl font-semibold">{t("สลิปรอตรวจ", "Slips to check")} ({pending.length})</h1>
      <Notice sp={sp} lang={lang} />
      {pending.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีสลิปรอตรวจ", "No slips waiting")}</p>}
      {pending.map((s) => {
        const room = (s.leases as unknown as { rooms: { code: string } | null } | null)?.rooms?.code;
        const inv = s.invoices as unknown as { invoice_no: string; total: number; paid: number } | null;
        const img = images.get(s.id);
        return (
          <section key={s.id} className="card space-y-2 text-sm">
            <div className="flex justify-between"><b>{t("ห้อง", "Room")} {room}{inv ? ` · ${inv.invoice_no}` : ""}</b><b>฿{fmtMoney(s.amount)}</b></div>
            <div className="text-mute">{t("โอนวันที่", "Transferred")} {fmtDate(s.transfer_date, lang, { dateStyle: "medium" })}{s.note ? ` · ${s.note}` : ""}</div>
            {inv && <div className="text-mute">{t("ยอดค้างของบิล", "Bill balance")} ฿{fmtMoney(Number(inv.total) - Number(inv.paid))}</div>}
            {s.flags.includes("amount_mismatch") && <p className="rounded-lg bg-warn-bg p-2 text-warn">⚠ {t("ยอดโอนไม่เท่ากับยอดค้างของบิล", "Amount differs from the bill balance")}</p>}
            {s.flags.includes("duplicate_amount_date") && <p className="rounded-lg bg-warn-bg p-2 text-warn">⚠ {t("มีสลิปยอดเดียวกัน วันเดียวกันแล้ว อาจส่งซ้ำ", "Same amount and date as another slip: possible duplicate")}</p>}
            {img && (img.mime === "application/pdf"
              ? <a className="btn" href={`data:${img.mime};base64,${img.data}`} download="slip.pdf">{t("เปิดไฟล์ PDF", "Open PDF")}</a>
              // eslint-disable-next-line @next/next/no-img-element -- private image from the database, not a public URL
              : <img src={`data:${img.mime};base64,${img.data}`} alt={t("สลิปโอนเงิน", "Transfer slip")} className="max-h-96 rounded-xl border border-line" />)}
            {edit && (
              <div className="grid grid-cols-2 gap-2">
                <form action={slipReviewAction} className="space-y-1">
                  <input type="hidden" name="back" value="/monthly/slips" /><input type="hidden" name="slip" value={s.id} /><input type="hidden" name="decision" value="approve" />
                  <input name="amount" inputMode="decimal" defaultValue={Number(s.amount).toFixed(2)} className="field min-h-9" aria-label={t("ยอดที่รับจริง", "Amount received")} />
                  <button className="btn-primary w-full">{t("ยืนยันรับเงิน", "Approve")}</button>
                </form>
                <form action={slipReviewAction} className="space-y-1">
                  <input type="hidden" name="back" value="/monthly/slips" /><input type="hidden" name="slip" value={s.id} /><input type="hidden" name="decision" value="reject" />
                  <input name="reason" className="field min-h-9" placeholder={t("เหตุผลที่ไม่รับ", "Reason")} required aria-label={t("เหตุผลที่ไม่รับ", "Reason")} />
                  <button className="btn w-full text-bad">{t("ไม่รับ", "Reject")}</button>
                </form>
              </div>
            )}
            <p className="text-xs text-mute">{t("ตรวจยอดเงินเข้าบัญชีจริงก่อนกดยืนยัน ระบบยังไม่ได้เชื่อมธนาคาร", "Check your bank account before approving. The system is not connected to the bank.")}</p>
          </section>
        );
      })}
      {done.length > 0 && (
        <section className="card text-sm">
          <h2 className="mb-1 font-semibold">{t("ตรวจแล้ว", "Checked")}</h2>
          <ul className="divide-y divide-line">
            {done.map((s) => (
              <li key={s.id} className="flex justify-between py-1.5">
                <span>{t("ห้อง", "Room")} {(s.leases as unknown as { rooms: { code: string } | null } | null)?.rooms?.code} · {fmtDate(s.transfer_date, lang)}{s.reject_reason ? ` · ${s.reject_reason}` : ""}</span>
                <span className={s.status === "approved" ? "" : "text-bad"}>{s.status === "approved" ? "✓" : "✕"} ฿{fmtMoney(s.amount)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { EXPENSE_CAT } from "@/lib/money";
import { recordExpenseAction, recordExpensesAction } from "../actions";

export default async function NewExpense({ searchParams }: PageProps<"/money/expense">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  if (!can(properties[0], "finance_edit")) return <p className="card">{t("คุณไม่มีสิทธิ์บันทึกค่าใช้จ่าย", "You don't have permission to record expenses")}</p>;
  const today = todayInBangkok();
  const { data: rooms } = await supabase.from("rooms").select("id,code,rental_mode").eq("property_id", properties[0].property_id).order("code");
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/money" className="text-sm text-sage">← {t("การเงิน", "Money")}</Link>
      <h1 className="text-2xl font-semibold">{t("บันทึกค่าใช้จ่าย", "Record an expense")}</h1>
      <p className="text-sm text-mute">{t("ของที่ซื้อเข้าสต๊อก (Welcome Set) ให้บันทึกที่ สต๊อก → รับของเข้า ระบบจะลงค่าใช้จ่ายให้เอง ไม่ต้องบันทึกซ้ำที่นี่", "Stock purchases (Welcome Set) go in Stock → Receive goods; the expense is added automatically.")}</p>
      <Notice sp={sp} lang={lang} />
      <form action={recordExpenseAction} className="card space-y-3">
        <input type="hidden" name="idem" value={crypto.randomUUID()} />
        <div><label className="label" htmlFor="category">{t("หมวด", "Category")}</label>
          <select id="category" name="category" className="field" required defaultValue="utilities">
            {Object.entries(EXPENSE_CAT).filter(([k]) => k !== "supplies").map(([k, v]) => <option key={k} value={k}>{lang === "en" ? v[1] : v[0]}</option>)}
            <option value="supplies">{lang === "en" ? EXPENSE_CAT.supplies[1] : EXPENSE_CAT.supplies[0]} ({t("ที่ไม่ได้เข้าสต๊อก", "not stocked")})</option>
          </select></div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className="label" htmlFor="amount">{t("จำนวนเงิน (บาท)", "Amount (THB)")}</label>
            <input id="amount" name="amount" inputMode="decimal" className="field" placeholder="0.00" required /></div>
          <div><label className="label" htmlFor="occurred_on">{t("วันที่จ่าย", "Date paid")}</label>
            <input id="occurred_on" name="occurred_on" type="date" className="field" defaultValue={today} max={today} required /></div>
        </div>
        <div><label className="label" htmlFor="room_id">{t("ห้อง (ไม่บังคับ: ใช้คิดต้นทุน/กำไรรายห้อง)", "Room (optional: for per-room cost / profit)")}</label>
          <select id="room_id" name="room_id" className="field" defaultValue="">
            <option value="">{t("ทั้งอาคาร / ไม่ระบุห้อง", "Whole building / no room")}</option>
            {(rooms ?? []).map((r) => <option key={r.id} value={r.id}>{r.code}{r.rental_mode === "daily" ? t(" (รายวัน)", " (daily)") : r.rental_mode === "storage" ? t(" (เก็บของ)", " (storage)") : ""}</option>)}
          </select></div>
        <div><label className="label" htmlFor="note">{t("รายละเอียด (จำเป็นถ้าเลือก อื่น ๆ)", "Details (required for Other)")}</label>
          <input id="note" name="note" className="field" placeholder={t("เช่น ค่าไฟเดือน ธ.ค.", "e.g. December electricity")} /></div>
        <button className="btn-primary w-full">{t("บันทึก", "Save")}</button>
      </form>

      <form action={recordExpensesAction} className="card space-y-3" aria-labelledby="multi-h">
        <h2 id="multi-h" className="font-semibold">{t("บันทึกหลายหมวดพร้อมกัน", "Several at once")}</h2>
        <p className="text-xs text-mute">{t("กรอกเฉพาะหมวดที่จ่าย ช่องที่เว้นว่างจะไม่ถูกบันทึก ทุกรายการใช้วันที่เดียวกัน และไม่ระบุห้อง", "Fill only what you paid; empty rows are skipped. All rows use the same date and no room.")}</p>
        <div><label className="label" htmlFor="m_date">{t("วันที่จ่าย", "Date paid")}</label>
          <input id="m_date" name="occurred_on" type="date" className="field" defaultValue={today} max={today} required /></div>
        <ul className="space-y-2">
          {(["utilities", "internet", "cleaning", "repair", "laundry", "tax", "other"] as const).map((k) => (
            <li key={k} className="grid grid-cols-[1fr_7rem] gap-2 sm:grid-cols-[10rem_7rem_1fr]">
              <input type="hidden" name={`idem_${k}`} value={crypto.randomUUID()} />
              <label htmlFor={`amt_${k}`} className="self-center text-sm">{lang === "en" ? EXPENSE_CAT[k][1] : EXPENSE_CAT[k][0]}</label>
              <input id={`amt_${k}`} name={`amt_${k}`} inputMode="decimal" className="field" placeholder={t("บาท", "THB")} />
              <input name={`note_${k}`} className="field col-span-2 sm:col-span-1" placeholder={k === "other" ? t("รายละเอียด (จำเป็น)", "Details (required)") : t("รายละเอียด (ไม่บังคับ)", "Details (optional)")} aria-label={t("รายละเอียด", "Details")} />
            </li>
          ))}
        </ul>
        <button className="btn-primary w-full" data-multi-save>{t("บันทึกทุกรายการที่กรอก", "Save all filled rows")}</button>
      </form>
    </div>
  );
}

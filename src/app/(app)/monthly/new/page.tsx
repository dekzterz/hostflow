import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { createLeaseAction } from "../actions";

export default async function NewLease({ searchParams }: PageProps<"/monthly/new">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!(can(prop, "guests") && can(prop, "finance_edit"))) return <p className="card">{t("คุณไม่มีสิทธิ์เพิ่มผู้เช่า", "You don't have permission to add tenants")}</p>;
  const today = todayInBangkok();
  const [{ data: rooms }, { data: p }] = await Promise.all([
    supabase.from("rooms").select("id,code,monthly_rent,rental_mode").eq("property_id", prop.property_id).in("rental_mode", ["monthly", "flex"]).eq("status", "active").order("code"),
    supabase.from("properties").select("bill_due_day,water_flat_fee,common_fee,electric_unit_price").eq("id", prop.property_id).single(),
  ]);
  const roomId = typeof sp.room === "string" ? sp.room : "";
  const room = (rooms ?? []).find((r) => r.id === roomId);

  return (
    <form action={createLeaseAction} className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ผังห้องพักและจัดการบิล", "Room board and bills")}</Link>
      <h1 className="text-2xl font-semibold">{t("ผู้เช่าใหม่ (ย้ายเข้า)", "New tenant (move in)")}</h1>
      <Notice sp={sp} lang={lang} />

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("ห้องและสัญญา", "Room and contract")}</h2>
        <div>
          <label className="label" htmlFor="room_id">{t("ห้อง", "Room")}</label>
          <select id="room_id" name="room_id" className="field" defaultValue={roomId} required>
            <option value="">{t("เลือกห้อง", "Choose a room")}</option>
            {(rooms ?? []).map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="start_date">{t("วันที่เริ่มเช่า", "Start date")}</label><input id="start_date" name="start_date" type="date" className="field" defaultValue={today} required /></div>
          <div><label className="label" htmlFor="end_date">{t("สิ้นสุด (ว่าง = รายเดือนต่อเนื่อง)", "End (blank = rolling)")}</label><input id="end_date" name="end_date" type="date" className="field" /></div>
          <div><label className="label" htmlFor="monthly_rent">{t("ค่าเช่า/เดือน (บาท)", "Rent / month (THB)")}</label><input id="monthly_rent" name="monthly_rent" inputMode="decimal" className="field" defaultValue={room?.monthly_rent ?? ""} required /></div>
          <div><label className="label" htmlFor="due_day">{t("ครบกำหนดทุกวันที่", "Due day")}</label><input id="due_day" name="due_day" type="number" min={1} max={28} className="field" defaultValue={p?.bill_due_day ?? 5} /></div>
          <div><label className="label" htmlFor="deposit_amount">{t("เงินประกันตามสัญญา", "Agreed deposit")}</label><input id="deposit_amount" name="deposit_amount" inputMode="decimal" className="field" /></div>
          <div>
            <label className="label" htmlFor="water_mode">{t("ค่าน้ำ", "Water")}</label>
            <select id="water_mode" name="water_mode" className="field" defaultValue="">
              <option value="">{t("ตามค่าตั้งต้นของอาคาร", "Building default")}</option>
              <option value="per_person">{t("ต่อคน", "Per person")}</option><option value="flat">{t("เหมาจ่าย", "Flat fee")}</option>
              <option value="metered">{t("ตามมิเตอร์", "Metered")}</option><option value="none">{t("ไม่คิด", "None")}</option>
            </select>
          </div>
          <div><label className="label" htmlFor="occupants">{t("จำนวนผู้พักจริง (คน)", "People staying")}</label><input id="occupants" name="occupants" type="number" min={1} max={20} className="field" required /></div>
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer text-sage">{t("ราคาพิเศษสำหรับห้องนี้ (ไม่ใส่ = ใช้ค่าตั้งต้นของอาคาร)", "Special rates for this room (blank = building default)")}</summary>
          <div className="mt-2 grid grid-cols-3 gap-2">
            <div><label className="label" htmlFor="electric_unit_price">{t("ไฟ/หน่วย", "Elec./unit")}</label><input id="electric_unit_price" name="electric_unit_price" inputMode="decimal" className="field" placeholder={String(p?.electric_unit_price ?? "")} /></div>
            <div><label className="label" htmlFor="water_flat">{t("น้ำเหมา", "Water flat")}</label><input id="water_flat" name="water_flat" inputMode="decimal" className="field" placeholder={String(p?.water_flat_fee ?? "")} /></div>
            <div><label className="label" htmlFor="common_fee">{t("ส่วนกลาง", "Common")}</label><input id="common_fee" name="common_fee" inputMode="decimal" className="field" placeholder={String(p?.common_fee ?? "")} /></div>
          </div>
        </details>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("ผู้เช่า", "Tenant")}</h2>
        <div><label className="label" htmlFor="full_name">{t("ชื่อ-นามสกุล", "Full name")}</label><input id="full_name" name="full_name" className="field" required /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="phone">{t("โทรศัพท์", "Phone")}</label><input id="phone" name="phone" inputMode="tel" className="field" /></div>
          <div><label className="label" htmlFor="nationality">{t("สัญชาติ (เช่น THA, MMR)", "Nationality (e.g. THA)")}</label><input id="nationality" name="nationality" className="field uppercase" maxLength={3} defaultValue="THA" /></div>
        </div>
        <div><label className="label" htmlFor="co_tenants">{t("ผู้พักร่วม (บรรทัดละ 1 คน ไม่บังคับ)", "Co-tenants (one per line, optional)")}</label><textarea id="co_tenants" name="co_tenants" rows={2} className="field py-2" /></div>
        <p className="text-xs text-mute">{t("ข้อมูลบัตร/พาสปอร์ตให้ผู้เช่ากรอกเองผ่านลิงก์เช็กอินออนไลน์ในหน้าถัดไป (ข้อมูลเข้ารหัส)", "ID/passport details: send the online check-in link on the next page (stored encrypted).")}</p>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("วันย้ายเข้า", "Move-in day")}</h2>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="label" htmlFor="read_electric">{t("เลขมิเตอร์ไฟตอนเข้า", "Electric meter now")}</label><input id="read_electric" name="read_electric" inputMode="decimal" className="field" /></div>
          <div><label className="label" htmlFor="read_water">{t("เลขมิเตอร์น้ำ (ถ้ามี)", "Water meter (if any)")}</label><input id="read_water" name="read_water" inputMode="decimal" className="field" /></div>
          <div><label className="label" htmlFor="deposit_paid">{t("รับเงินประกันแล้ว (บาท)", "Deposit received (THB)")}</label><input id="deposit_paid" name="deposit_paid" inputMode="decimal" className="field" /></div>
          <div>
            <label className="label" htmlFor="deposit_method">{t("รับทาง", "Method")}</label>
            <select id="deposit_method" name="deposit_method" className="field"><option value="transfer">{t("โอน", "Transfer")}</option><option value="cash">{t("เงินสด", "Cash")}</option><option value="promptpay">PromptPay</option></select>
          </div>
        </div>
        <p className="text-xs text-mute">{t("เงินประกันเก็บแยกจากรายได้ค่าเช่า และมีประวัติรับ หัก คืน ตรวจย้อนหลังได้", "Deposits are kept apart from rent income, with a full history.")}</p>
        <div><label className="label" htmlFor="note">{t("หมายเหตุ", "Note")}</label><input id="note" name="note" className="field" /></div>
      </section>
      <button className="btn-primary w-full">{t("บันทึกผู้เช่าและย้ายเข้า", "Save and move in")}</button>
    </form>
  );
}

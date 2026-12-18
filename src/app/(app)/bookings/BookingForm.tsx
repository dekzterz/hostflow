"use client";
import { useActionState, useState } from "react";
import { saveBookingAction } from "./actions";
import { errorText } from "@/lib/errors";

type Room = { id: string; code: string; max_guests: number };
export type BookingDefaults = {
  id?: string; channel?: string; room_id?: string; check_in_date?: string; check_out_date?: string;
  adults?: number; children?: number; expected_arrival_time?: string | null; early_check_in_time?: string | null;
  late_check_out_time?: string | null; luggage_storage?: boolean; bikes_requested?: number;
  gross_amount?: string | number | null; channel_fee?: string | number | null; notes?: string | null;
  guest_name?: string; nationality?: string | null; phone?: string | null;
};

export function BookingForm({ lang, rooms, bikes, canGuests, feePct, d }: {
  lang: "th" | "en"; rooms: Room[]; bikes: number; canGuests: boolean; feePct: number; d: BookingDefaults;
}) {
  const [state, action, pending] = useActionState(saveBookingAction, undefined);
  const v = state?.values;
  // After an error, re-show exactly what was typed (React clears a form after each submit).
  const merged: BookingDefaults = v ? {
    ...d, channel: v.channel, room_id: v.room_id, check_in_date: v.check_in_date, check_out_date: v.check_out_date,
    adults: Number(v.adults), children: Number(v.children), expected_arrival_time: v.expected_arrival_time,
    early_check_in_time: v.early ? v.early_check_in_time : null, late_check_out_time: v.late ? v.late_check_out_time : null,
    luggage_storage: v.luggage_storage === "on", bikes_requested: Number(v.bikes_requested),
    gross_amount: v.gross_amount, channel_fee: v.channel_fee ?? d.channel_fee, notes: v.notes,
    guest_name: v.guest_name, nationality: v.nationality, phone: v.phone,
  } : d;
  return <Inner key={state?.n ?? 0} lang={lang} rooms={rooms} bikes={bikes} canGuests={canGuests} feePct={feePct}
    d={merged} error={state?.error} action={action} pending={pending} />;
}

function Inner({ lang, rooms, bikes, canGuests, feePct, d, error, action, pending }: {
  lang: "th" | "en"; rooms: Room[]; bikes: number; canGuests: boolean; feePct: number; d: BookingDefaults;
  error?: string; action: (f: FormData) => void; pending: boolean;
}) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [channel, setChannel] = useState(d.channel ?? "direct");
  const [early, setEarly] = useState(!!d.early_check_in_time);
  const [late, setLate] = useState(!!d.late_check_out_time);
  const hhmm = (v?: string | null) => (v ? v.slice(0, 5) : "");

  return (
    <form action={action} className="space-y-4">
      {d.id && <input type="hidden" name="id" value={d.id} />}
      {error && <p role="alert" className="err">{errorText(error, lang)}</p>}

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("ห้องและวันที่", "Room and dates")}</h2>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="channel">{t("ช่องทาง", "Channel")}</label>
            <select id="channel" name="channel" className="field" value={channel} onChange={(e) => setChannel(e.target.value)}>
              <option value="direct">{t("จองตรง", "Direct")}</option>
              <option value="airbnb">Airbnb</option>
              <option value="other">{t("อื่น ๆ", "Other")}</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="room_id">{t("ห้อง", "Room")}</label>
            <select id="room_id" name="room_id" className="field" defaultValue={d.room_id ?? rooms[0]?.id} required>
              {rooms.map((r) => <option key={r.id} value={r.id}>{r.code} ({t("สูงสุด", "max")} {r.max_guests})</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="check_in_date">{t("วันเช็กอิน", "Check-in")}</label>
            <input id="check_in_date" name="check_in_date" type="date" className="field" defaultValue={d.check_in_date} required />
          </div>
          <div>
            <label className="label" htmlFor="check_out_date">{t("วันเช็กเอาต์", "Check-out")}</label>
            <input id="check_out_date" name="check_out_date" type="date" className="field" defaultValue={d.check_out_date} required />
          </div>
          <div>
            <label className="label" htmlFor="adults">{t("ผู้ใหญ่", "Adults")}</label>
            <input id="adults" name="adults" type="number" min={0} max={20} className="field" defaultValue={d.adults ?? 2} required />
          </div>
          <div>
            <label className="label" htmlFor="children">{t("เด็ก", "Children")}</label>
            <input id="children" name="children" type="number" min={0} max={20} className="field" defaultValue={d.children ?? 0} />
          </div>
        </div>
      </section>

      {canGuests && (
        <section className="card space-y-3">
          <h2 className="font-semibold">{t("ผู้จองหลัก", "Primary guest")}</h2>
          <div>
            <label className="label" htmlFor="guest_name">{t("ชื่อ-นามสกุล", "Full name")}</label>
            <input id="guest_name" name="guest_name" className="field" defaultValue={d.guest_name ?? ""} autoComplete="off" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="label" htmlFor="nationality">{t("สัญชาติ (3 ตัว)", "Nationality (3 letters)")}</label>
              <input id="nationality" name="nationality" className="field uppercase" maxLength={3} placeholder="THA" defaultValue={d.nationality ?? ""} autoComplete="off" />
            </div>
            <div>
              <label className="label" htmlFor="phone">{t("โทรศัพท์", "Phone")}</label>
              <input id="phone" name="phone" type="tel" className="field" defaultValue={d.phone ?? ""} autoComplete="off" />
            </div>
          </div>
          <p className="text-xs text-mute">{t("ผู้เข้าพักคนอื่นเพิ่มได้ที่หน้ารายละเอียดการจองหลังบันทึก", "Add other guests on the booking page after saving")}</p>
        </section>
      )}

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("เวลาและบริการ", "Times and services")}</h2>
        <div>
          <label className="label" htmlFor="expected_arrival_time">{t("เวลาที่คาดว่าจะมาถึง", "Expected arrival")}</label>
          <input id="expected_arrival_time" name="expected_arrival_time" type="time" className="field" defaultValue={hhmm(d.expected_arrival_time)} />
        </div>
        <label className="flex items-center gap-2"><input type="checkbox" name="early" checked={early} onChange={(e) => setEarly(e.target.checked)} className="size-5 accent-[var(--sage)]" />{t("Early check-in (ก่อน 14:00)", "Early check-in (before 14:00)")}</label>
        {early && <input aria-label={t("เวลา Early check-in", "Early check-in time")} name="early_check_in_time" type="time" className="field" defaultValue={hhmm(d.early_check_in_time) || "12:00"} />}
        <label className="flex items-center gap-2"><input type="checkbox" name="late" checked={late} onChange={(e) => setLate(e.target.checked)} className="size-5 accent-[var(--sage)]" />{t("Late check-out (หลัง 12:00)", "Late check-out (after 12:00)")}</label>
        {late && <input aria-label={t("เวลา Late check-out", "Late check-out time")} name="late_check_out_time" type="time" className="field" defaultValue={hhmm(d.late_check_out_time) || "14:00"} />}
        <label className="flex items-center gap-2"><input type="checkbox" name="luggage_storage" defaultChecked={!!d.luggage_storage} className="size-5 accent-[var(--sage)]" />{t("ฝากกระเป๋า", "Luggage storage")}</label>
        <div>
          <label className="label" htmlFor="bikes_requested">{t("ยืมจักรยาน (คัน)", "Bicycles (count)")}</label>
          <input id="bikes_requested" name="bikes_requested" type="number" min={0} max={bikes} className="field" defaultValue={d.bikes_requested ?? 0} />
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("ราคา (บาท)", "Price (THB)")}</h2>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="gross_amount">{t("ราคาที่แขกจ่าย", "Guest pays")}</label>
            <input id="gross_amount" name="gross_amount" inputMode="decimal" className="field" placeholder="0.00" defaultValue={d.gross_amount ?? ""} />
          </div>
          {channel === "airbnb" && (
            <div>
              <label className="label" htmlFor="channel_fee">{t("ค่าธรรมเนียม Airbnb", "Airbnb fee")}</label>
              <input id="channel_fee" name="channel_fee" inputMode="decimal" className="field" placeholder={t(`เว้นว่าง = ${feePct}%`, `blank = ${feePct}%`)} defaultValue={d.channel_fee ?? ""} />
            </div>
          )}
        </div>
        <p className="text-xs text-mute">{t("ถ้ายังไม่ทราบราคาให้เว้นว่าง ระบบจะเตือนว่ายังไม่มีราคา การรับเงินและใบเสร็จจะมาในงานย่อย 1F", "Leave blank if unknown; it will be flagged. Payments and receipts arrive in step 1F.")}</p>
        <div>
          <label className="label" htmlFor="notes">{t("หมายเหตุ", "Notes")}</label>
          <textarea id="notes" name="notes" rows={2} className="field py-2" defaultValue={d.notes ?? ""} />
        </div>
      </section>

      <button className="btn-primary w-full" disabled={pending}>{pending ? t("กำลังบันทึก…", "Saving…") : t("บันทึกการจอง", "Save booking")}</button>
    </form>
  );
}

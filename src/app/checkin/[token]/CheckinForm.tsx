"use client";
import { useState } from "react";
import { errorText } from "@/lib/errors";
import { fileToPayload } from "@/lib/shrink";
import { submitCheckin } from "./actions";
import { NATIONALITIES } from "@/lib/nationalities";
import { PassportScan, type ScanFill } from "./PassportScan";

export type Stay = {
  property: string; room: string | null; check_in: string | null; check_out: string | null; kind: "daily" | "monthly";
  expected_guests: number; check_in_time: string; check_out_time: string; house_rules_th: string | null; house_rules_en: string | null; guide_th?: string | null; guide_en?: string | null; photo_days?: number; result_days?: number;
};
type Guest = {
  first_name: string; middle_name: string; last_name: string; nationality: string; other_nat: string; gender: string; birth_date: string;
  phone: string; id_no: string; entry_date: string; visa_type: string; point_of_entry: string; arrival_card_no: string;
  stay_permitted_until: string; issuing_country: string; photo?: { b64: string; mime: string } | null;
};
const NAT = NATIONALITIES;
const blank = (): Guest => ({ first_name: "", middle_name: "", last_name: "", nationality: "", other_nat: "", gender: "", birth_date: "", phone: "",
  id_no: "", entry_date: "", visa_type: "", point_of_entry: "", arrival_card_no: "", stay_permitted_until: "", issuing_country: "", photo: null });

export function CheckinForm({ token, stay, initialLang }: { token: string; stay: Stay; initialLang: "th" | "en" }) {
  const [lang, setLang] = useState<"th" | "en">(initialLang);
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [guests, setGuests] = useState<Guest[]>(() => Array.from({ length: Math.min(stay.expected_guests, 4) }, blank));
  const [arrivalTime, setArrivalTime] = useState("");
  const [rules, setRules] = useState(false);
  const [privacy, setPrivacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // original passport photos, kept on this phone only for reading the MRZ (the upload uses the shrunk copy)
  const [scans, setScans] = useState<Record<number, File>>({});
  const applyScan = (i: number, f: ScanFill) => setGuests((all) => all.map((x, j) => {
    if (j !== i) return x;
    const known = NAT.some(([c]) => c === f.nationality);
    return { ...x, first_name: f.first_name || x.first_name, middle_name: f.middle_name, last_name: f.last_name || x.last_name,
      gender: f.gender || x.gender, birth_date: f.birth_date || x.birth_date, id_no: f.id_no || x.id_no, issuing_country: f.issuing_country || x.issuing_country,
      ...(f.nationality && f.nationality !== "THA" ? (known ? { nationality: f.nationality, other_nat: "" } : { nationality: "OTHER", other_nat: f.nationality }) : {}) };
  }));
  const [done, setDone] = useState(false);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
  const set = (i: number, k: keyof Guest, v: Guest[keyof Guest]) => setGuests((g) => g.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const nat = (g: Guest) => (g.nationality === "OTHER" ? g.other_nat.toUpperCase() : g.nationality);
  const d = (v: string | null) => v ? new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`)) : "-";
  const houseRules = (lang === "en" ? stay.house_rules_en : stay.house_rules_th) ?? stay.house_rules_th ?? stay.house_rules_en;
  const guideText = (lang === "en" ? stay.guide_en : stay.guide_th) || stay.guide_th || stay.guide_en;
  const guide = guideText ? (
    <section className="card space-y-2 text-left" data-guest-guide>
      <h2 className="font-semibold">📖 {t("คู่มือที่พัก", "Guest guide")}</h2>
        <p className="whitespace-pre-line text-sm">{guideText}</p>
    </section>
  ) : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    setBusy(true);
    const payload = {
      lang, arrival_date: stay.check_in, arrival_time: arrivalTime, house_rules_ok: rules, privacy_ok: privacy,
      guests: guests.map((g) => ({
        first_name: g.first_name, middle_name: g.middle_name, last_name: g.last_name, nationality: nat(g), gender: g.gender,
        birth_date: g.birth_date, phone: g.phone, id_no: g.id_no,
        ...(nat(g) !== "THA" ? { entry_date: g.entry_date, visa_type: g.visa_type, point_of_entry: g.point_of_entry,
          arrival_card_no: g.arrival_card_no, stay_permitted_until: g.stay_permitted_until, issuing_country: g.issuing_country } : {}),
        ...(g.photo ? { photo_b64: g.photo.b64, photo_mime: g.photo.mime } : {}),
      })),
    };
    const r = await submitCheckin(token, payload).catch(() => ({ ok: false, error: "network" }));
    setBusy(false);
    if (r.ok) setDone(true);
    else setErr(r.error === "network" ? t("ส่งไม่สำเร็จ กรุณาลองใหม่", "Could not send, please try again") : errorText(r.error ?? "", lang));
  }

  if (done) return (
    <div className="card space-y-2 text-center" role="status">
      <div className="text-4xl">✓</div>
      <h1 className="text-xl font-semibold">{t("ส่งข้อมูลเรียบร้อย ขอบคุณค่ะ", "Thank you, your details were sent")}</h1>
      <p className="text-sm text-mute">{t("ที่พักจะตรวจข้อมูลและแจ้ง ตม. ตามกฎหมาย คุณปิดหน้านี้ได้เลย", "The property will check your details and report to Immigration as required. You can close this page.")}</p>
      {guide}
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm text-mute">{stay.property}</p>
          <h1 className="text-2xl font-semibold">{t("เช็กอินออนไลน์", "Online check-in")}</h1>
        </div>
        <button type="button" className="btn min-h-9 px-3 text-sm" onClick={() => setLang(lang === "en" ? "th" : "en")}>{lang === "en" ? "ภาษาไทย" : "English"}</button>
      </div>

      <section className="card grid grid-cols-3 gap-2 text-center text-sm">
        <div><div className="text-xs text-mute">{t("ห้อง", "Room")}</div><b>{stay.room ?? "-"}</b></div>
        <div><div className="text-xs text-mute">{stay.kind === "monthly" ? t("เริ่มเช่า", "Move in") : t("เช็กอิน", "Check-in")}</div><b>{d(stay.check_in)}</b>{stay.kind === "daily" && <div className="text-xs">{stay.check_in_time}</div>}</div>
        <div><div className="text-xs text-mute">{stay.kind === "monthly" ? t("สิ้นสุด", "Until") : t("เช็กเอาต์", "Check-out")}</div><b>{d(stay.check_out)}</b>{stay.kind === "daily" && <div className="text-xs">{stay.check_out_time}</div>}</div>
      </section>

      {guide}

      {stay.kind === "daily" && (
        <div className="card">
          <label className="label" htmlFor="arrival_time">{t("เวลาที่คาดว่าจะถึง", "Expected arrival time")}</label>
          <input id="arrival_time" type="time" className="field" value={arrivalTime} onChange={(e) => setArrivalTime(e.target.value)} />
        </div>
      )}

      {guests.map((g, i) => {
        const thai = nat(g) === "THA";
        const foreign = nat(g) !== "" && !thai;
        const p = `g${i}_`;
        return (
          <fieldset key={i} className="card space-y-3">
            <legend className="sr-only">{t("ผู้เข้าพัก", "Guest")} {i + 1}</legend>
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">{i === 0 ? t("ผู้เข้าพักหลัก", "Main guest") : `${t("ผู้เข้าพักคนที่", "Guest")} ${i + 1}`}</h2>
              {i > 0 && <button type="button" className="text-sm text-bad" onClick={() => { setGuests((x) => x.filter((_, j) => j !== i)); setScans({}); }}>{t("ลบ", "Remove")}</button>}
            </div>
            <div>
              <label className="label" htmlFor={p + "nat"}>{t("สัญชาติ", "Nationality")}</label>
              <select id={p + "nat"} className="field" value={g.nationality} onChange={(e) => set(i, "nationality", e.target.value)} required>
                <option value="">{t("เลือกสัญชาติ", "Choose")}</option>
                {NAT.map(([c, th, en]) => <option key={c} value={c}>{lang === "en" ? en : th} ({c})</option>)}
                <option value="OTHER">{t("อื่น ๆ (พิมพ์รหัส 3 ตัว)", "Other (type 3-letter code)")}</option>
              </select>
              {g.nationality === "OTHER" && <input className="field mt-2 uppercase" maxLength={3} placeholder="e.g. ESP" value={g.other_nat} onChange={(e) => set(i, "other_nat", e.target.value)} aria-label={t("รหัสสัญชาติ", "Nationality code")} required />}
            </div>
                  {foreign && (<div>
                    <label className="label" htmlFor={p + "photo"}>{t("รูปหน้าพาสปอร์ต (ไม่บังคับ) ช่วยกรอกข้อมูลให้อัตโนมัติ", "Passport photo page (optional): we can fill the form from it")}</label>
                    <input id={p + "photo"} type="file" accept="image/*" className="field py-2 text-sm"
                      onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setScans((m) => ({ ...m, [i]: f })); try { set(i, "photo", await fileToPayload(f)); } catch { setErr(t("อ่านรูปไม่ได้", "Could not read the photo")); } }} />
                    {g.photo && <p className="mt-1 text-xs text-sage">✓ {t("แนบรูปแล้ว", "Photo attached")}</p>}
                    <PassportScan file={scans[i] ?? null} lang={lang} onApply={(f) => applyScan(i, f)} />
                  </div>)}
            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 sm:col-span-1"><label className="label" htmlFor={p + "fn"}>{thai ? t("ชื่อ", "First name") : t("ชื่อ (ตามพาสปอร์ต)", "First name (as in passport)")}</label><input id={p + "fn"} className="field" value={g.first_name} onChange={(e) => set(i, "first_name", e.target.value)} required autoComplete="off" /></div>
              {foreign && <div className="col-span-2 sm:col-span-1"><label className="label" htmlFor={p + "mn"}>{t("ชื่อกลาง (ถ้ามี)", "Middle name (if any)")}</label><input id={p + "mn"} className="field" value={g.middle_name} onChange={(e) => set(i, "middle_name", e.target.value)} autoComplete="off" /></div>}
              <div className="col-span-2"><label className="label" htmlFor={p + "ln"}>{t("นามสกุล", "Last name")}</label><input id={p + "ln"} className="field" value={g.last_name} onChange={(e) => set(i, "last_name", e.target.value)} required autoComplete="off" /></div>
              <div><label className="label" htmlFor={p + "gender"}>{t("เพศ", "Gender")}</label>
                <select id={p + "gender"} className="field" value={g.gender} onChange={(e) => set(i, "gender", e.target.value)} required>
                  <option value="">-</option><option value="M">{t("ชาย", "Male")}</option><option value="F">{t("หญิง", "Female")}</option><option value="X">{t("ไม่ระบุ", "Unspecified")}</option>
                </select></div>
              <div><label className="label" htmlFor={p + "bd"}>{t("วันเกิด", "Date of birth")}</label><input id={p + "bd"} type="date" max={today} className="field" value={g.birth_date} onChange={(e) => set(i, "birth_date", e.target.value)} required /></div>
              {i === 0 && <div className="col-span-2"><label className="label" htmlFor={p + "phone"}>{t("เบอร์โทร", "Phone")}</label><input id={p + "phone"} inputMode="tel" className="field" value={g.phone} onChange={(e) => set(i, "phone", e.target.value)} /></div>}
              {nat(g) !== "" && (
                <div className="col-span-2"><label className="label" htmlFor={p + "id"}>{thai ? t("เลขบัตรประชาชน 13 หลัก", "Thai ID number (13 digits)") : t("เลขหนังสือเดินทาง (Passport No.)", "Passport number")}</label>
                  <input id={p + "id"} className="field uppercase" inputMode={thai ? "numeric" : "text"} value={g.id_no} onChange={(e) => set(i, "id_no", e.target.value)} required autoComplete="off" /></div>
              )}
              {foreign && (
                <>
                  <div className="col-span-2"><label className="label" htmlFor={p + "iss"}>{t("ประเทศที่ออกพาสปอร์ต (รหัส 3 ตัว ถ้าทราบ)", "Passport issuing country (3-letter code, if known)")}</label>
                    <input id={p + "iss"} className="field uppercase" maxLength={3} pattern="[A-Za-z]{3}" placeholder="e.g. DEU" value={g.issuing_country} onChange={(e) => set(i, "issuing_country", e.target.value)} autoComplete="off" /></div>
                  <div><label className="label" htmlFor={p + "entry"}>{t("วันที่เดินทางเข้าไทย", "Date entered Thailand")}</label><input id={p + "entry"} type="date" max={today} className="field" value={g.entry_date} onChange={(e) => set(i, "entry_date", e.target.value)} required /></div>
                  <div><label className="label" htmlFor={p + "until"}>{t("อยู่ได้ถึง (ตามตราประทับ)", "Permitted to stay until")}</label><input id={p + "until"} type="date" className="field" value={g.stay_permitted_until} onChange={(e) => set(i, "stay_permitted_until", e.target.value)} /></div>
                  <div><label className="label" htmlFor={p + "visa"}>{t("ประเภทวีซ่า", "Visa type")}</label><input id={p + "visa"} className="field" placeholder="Exempt / TR / Non-B" value={g.visa_type} onChange={(e) => set(i, "visa_type", e.target.value)} /></div>
                  <div><label className="label" htmlFor={p + "poe"}>{t("ด่านที่เข้า", "Port of entry")}</label><input id={p + "poe"} className="field" placeholder="BKK / DMK" value={g.point_of_entry} onChange={(e) => set(i, "point_of_entry", e.target.value)} /></div>
                  <div className="col-span-2"><label className="label" htmlFor={p + "tdac"}>{t("เลข TDAC / ตม.6 (ถ้ามี)", "TDAC / arrival card no. (if any)")}</label><input id={p + "tdac"} className="field uppercase" value={g.arrival_card_no} onChange={(e) => set(i, "arrival_card_no", e.target.value)} /></div>
                </>
              )}
            </div>
          </fieldset>
        );
      })}
      {guests.length < stay.expected_guests + 2 && (
        <button type="button" className="btn w-full" onClick={() => setGuests((g) => [...g, blank()])}>+ {t("เพิ่มผู้เข้าพัก", "Add a guest")}</button>
      )}

      <section className="card space-y-3 text-sm">
        {houseRules && (
          <div>
            <h2 className="mb-1 font-semibold">{t("กฎของที่พัก", "House rules")}</h2>
            <p className="max-h-48 overflow-y-auto whitespace-pre-line rounded-xl bg-soft p-3">{houseRules}</p>
          </div>
        )}
        <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 size-5 shrink-0" checked={rules} onChange={(e) => setRules(e.target.checked)} required />
          <span>{t("ฉันอ่านและยอมรับกฎของที่พัก", "I have read and accept the house rules")}</span></label>
        <div className="rounded-xl bg-soft p-3 text-xs text-mute">
          {t(
            `การใช้ข้อมูลส่วนบุคคล: ที่พักใช้ข้อมูลนี้เพื่อลงทะเบียนผู้เข้าพักและแจ้งที่พักของคนต่างด้าว (ตม.30) ตามกฎหมายเท่านั้น เลขบัตร/พาสปอร์ตเก็บแบบเข้ารหัส เห็นได้เฉพาะเจ้าของที่พักและผู้ได้รับสิทธิ์ รูปพาสปอร์ตลบอัตโนมัติภายใน ${(stay.photo_days ?? 60) + 30} วันหลังเช็กเอาต์ และหลักฐานการแจ้ง ตม.30 ภายใน ${(stay.result_days ?? 365) + 30} วันหลังเช็กเอาต์ (รวมไฟล์สำรอง) ไม่ใช้ฝึก AI ไม่ขายหรือส่งต่อให้บุคคลอื่น ยกเว้นหน่วยงานรัฐตามกฎหมาย ขอดู แก้ไข หรือลบข้อมูลได้โดยติดต่อที่พัก`,
            `Privacy: the property uses these details only to register your stay and to notify Immigration (TM.30) as Thai law requires. ID/passport numbers are stored encrypted and seen only by the owner and authorised staff. Passport photos are deleted automatically within ${(stay.photo_days ?? 60) + 30} days after check-out, and the TM.30 confirmation within ${(stay.result_days ?? 365) + 30} days after check-out (backups included). Nothing is used to train AI, sold or shared except with government agencies as required by law. Contact the property to see, correct or delete your data.`,
          )}
        </div>
        <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 size-5 shrink-0" checked={privacy} onChange={(e) => setPrivacy(e.target.checked)} required />
          <span>{t("ฉันยินยอมให้ใช้ข้อมูลตามที่แจ้งข้างต้น", "I agree to this use of my data")}</span></label>
      </section>

      {err && <p role="alert" className="err">{err}</p>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? t("กำลังส่ง…", "Sending…") : t("ส่งข้อมูล", "Send")}</button>
    </form>
  );
}

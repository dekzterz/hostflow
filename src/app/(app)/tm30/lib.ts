export type Tm30Row = {
  reservation_id: string; guest_id: string; full_name: string; nationality: string | null; is_primary: boolean;
  rooms: string | null; check_in_date: string; check_out_date: string; booking_status: string;
  actual_check_in_at: string | null; due_at: string | null; status: "need_nationality" | "waiting_info" | "ready" | "overdue" | "reported";
  passport_last4: string | null; issuing_country: string | null; visa_type: string | null; entry_date: string | null;
  point_of_entry: string | null; arrival_card_no: string | null; stay_permitted_until: string | null;
  reference_no: string | null; reported_at: string | null; evidence_path: string | null; confirmed_at: string | null;
};

/** One person from tm30_people (daily guest or monthly tenant). */
export type Tm30Person = {
  kind: "daily" | "monthly"; stay_id: string; guest_id: string; full_name: string;
  first_name: string | null; middle_name: string | null; last_name: string | null; gender: string | null; birth_date: string | null;
  no_last_name?: boolean; missing?: string[]; // details still needed before reporting (migration 0042)
  nationality: string | null; room: string | null; check_in: string; check_out: string | null;
  arrived_at: string | null; due_at: string | null; status: "need_nationality" | "waiting_info" | "ready" | "overdue" | "reported";
  passport_last4: string | null; issuing_country: string | null; visa_type: string | null; entry_date: string | null;
  point_of_entry: string | null; arrival_card_no: string | null; stay_permitted_until: string | null;
  reference_no: string | null; reported_at: string | null; evidence_path: string | null; confirmed_at: string | null;
};

export const TM30_STATUS: Record<string, [string, string, string]> = {
  need_nationality: ["รอระบุสัญชาติ", "Nationality needed", "bg-soft text-ink"],
  waiting_info: ["รอข้อมูลแขก", "Waiting for guest info", "bg-warn-bg text-warn"],
  ready: ["พร้อมแจ้ง", "Ready to report", "bg-sage2 text-ink"],
  overdue: ["เลยกำหนด 24 ชม.", "Over 24 hours", "bg-bad-bg text-bad"],
  reported: ["แจ้งแล้ว", "Reported", "bg-soft text-mute"],
};

/** Names of the details the database says are missing (private.tm30_missing). */
export const MISSING: Record<string, [string, string]> = {
  first_name: ["ชื่อ", "First name"],
  last_name: ["นามสกุล", "Last name"],
  gender: ["เพศ", "Gender"],
  birth_date: ["วันเกิด", "Birth date"],
  nationality: ["สัญชาติ", "Nationality"],
  passport_no: ["เลขพาสปอร์ต", "Passport no."],
  entry_date: ["วันที่เดินทางเข้า", "Entry date"],
};
export const missingText = (keys: string[] | null | undefined, lang: "th" | "en") =>
  (keys ?? []).map((k) => MISSING[k]?.[lang === "en" ? 1 : 0] ?? k).join(", ");

export const dt = (v: string, lang: "th" | "en") =>
  new Date(v).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });

/** "เหลือ 5 ชม. 20 นาที" / "เลยมา 2 ชม." */
export function dueText(due: string | null, lang: "th" | "en", now = Date.now()) {
  if (!due) return lang === "en" ? "Starts at actual check-in" : "เริ่มนับเมื่อแขกเช็กอินจริง";
  const ms = Date.parse(due) - now;
  const h = Math.floor(Math.abs(ms) / 3600000), m = Math.floor((Math.abs(ms) % 3600000) / 60000);
  const span = lang === "en" ? `${h} h ${m} min` : `${h} ชม. ${m} นาที`;
  return ms >= 0 ? (lang === "en" ? `${span} left` : `เหลือ ${span}`) : (lang === "en" ? `${span} late` : `เลยมา ${span}`);
}

export type Tm30Row = {
  reservation_id: string; guest_id: string; full_name: string; nationality: string | null; is_primary: boolean;
  rooms: string | null; check_in_date: string; check_out_date: string; booking_status: string;
  actual_check_in_at: string | null; due_at: string | null; status: "need_nationality" | "waiting_info" | "ready" | "overdue" | "awaiting_result" | "reported";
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
  arrived_at: string | null; due_at: string | null; status: "need_nationality" | "waiting_info" | "ready" | "overdue" | "awaiting_result" | "reported";
  passport_last4: string | null; issuing_country: string | null; visa_type: string | null; entry_date: string | null;
  point_of_entry: string | null; arrival_card_no: string | null; stay_permitted_until: string | null;
  reference_no: string | null; reported_at: string | null; evidence_path: string | null; confirmed_at: string | null;
};

export const TM30_STATUS: Record<string, [string, string, string]> = {
  need_nationality: ["รอระบุสัญชาติ", "Nationality needed", "bg-soft text-ink"],
  waiting_info: ["รอข้อมูลแขก", "Waiting for guest info", "bg-warn-bg text-warn"],
  ready: ["พร้อมแจ้ง", "Ready to report", "bg-sage2 text-ink"],
  overdue: ["เลยกำหนด 24 ชม.", "Over 24 hours", "bg-bad-bg text-bad"],
  awaiting_result: ["แจ้งแล้ว รอแนบหลักฐาน", "Reported, file needed", "bg-warn-bg text-warn"],
  reported: ["แจ้งแล้ว", "Reported", "bg-soft text-mute"],
};

/** Where one person's documents stand (private.doc_status in the database). In the order work is done. */
export const DOC_STATUS: Record<string, [string, string, string]> = {
  review: ["ต้องตรวจสอบ", "To check", "bg-bad-bg text-bad"],
  wait_passport: ["รอ Passport", "Passport needed", "bg-warn-bg text-warn"],
  has_passport: ["มี Passport แล้ว", "Passport received", "bg-sage2 text-ink"],
  wait_report: ["รอแจ้ง ตม.30", "TM.30 to report", "bg-warn-bg text-warn"],
  wait_result: ["แจ้งแล้ว รอแนบหลักฐาน", "Reported, file needed", "bg-warn-bg text-warn"],
  complete: ["เอกสารครบถ้วน", "Complete", "bg-sage2 text-ink"],
  not_required: ["ไม่ต้องแจ้ง ตม.30", "TM.30 not needed", "bg-soft text-mute"],
};

export type DocRow = {
  kind: "daily" | "monthly"; stay_id: string; guest_id: string; booking_ref: string | null; channel: string; room: string | null;
  check_in: string; check_out: string | null; arrived_at: string | null; due_at: string | null; full_name: string; nationality: string | null;
  passport_last4: string | null; has_passport: boolean; has_result: boolean; reported_at: string | null; reference_no: string | null; doc_status: string;
};
export type StayDoc = {
  id: string; kind: "passport" | "tm30" | "other"; label: string | null; has_file: boolean; mime: string | null;
  mask: { p: number; x: number; y: number; w: number; h: number }[]; shared: boolean; created_at: string; by: string | null; purged_at: string | null; delete_on: string | null;
};
/** One person in one stay, from guest_doc_detail. */
export type DocDetail = Omit<Tm30Person, "status"> & {
  status: string; booking_ref: string | null; channel: string; doc_status: string; pending: boolean; operator: string | null; docs: StayDoc[];
  reported_as: { full_name?: string; nationality?: string; passport_last4?: string; visa_type?: string; entry_date?: string } | null;
  other_stays: { stay_id: string; guest_id: string; room: string | null; check_in: string; check_out: string | null; doc_status: string }[];
};
/** Names of roles when a person has no login name of their own. */
export const who = (v: string | null, lang: "th" | "en") =>
  v === "owner" ? (lang === "en" ? "Owner" : "เจ้าของที่พัก") : v === "admin" ? (lang === "en" ? "Admin" : "ผู้ดูแล") : v ?? "-";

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

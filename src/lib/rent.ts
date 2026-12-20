// Monthly-rental labels and small helpers (safe for server and browser code).
export type Lang = "th" | "en";

export const LEASE_STATUS: Record<string, [string, string, string]> = {
  draft: ["ร่าง", "Draft", "bg-soft text-mute"],
  active: ["เช่าอยู่", "Active", "bg-sage2 text-ink"],
  notice: ["แจ้งย้ายออก", "Notice given", "bg-warn-bg text-warn"],
  ended: ["ย้ายออกแล้ว", "Moved out", "bg-soft text-mute"],
  cancelled: ["ยกเลิก", "Cancelled", "bg-bad-bg text-bad"],
};
export const BILL_STATUS: Record<string, [string, string, string]> = {
  draft: ["ร่าง ยังไม่ออก", "Draft", "bg-soft text-mute"],
  issued: ["ออกแล้ว รอชำระ", "Issued, unpaid", "bg-warn-bg text-warn"],
  partial: ["ชำระบางส่วน", "Part paid", "bg-warn-bg text-warn"],
  paid: ["ชำระครบ", "Paid", "bg-sage2 text-ink"],
  void: ["ยกเลิก", "Void", "bg-bad-bg text-bad"],
};
export const MODE: Record<string, [string, string]> = {
  daily: ["รายวัน", "Daily"],
  monthly: ["รายเดือน", "Monthly"],
  flex: ["ได้ทั้งสองแบบ", "Daily or monthly"],
  storage: ["ห้องเก็บของ", "Storage"],
};
export const DEPOSIT_KIND: Record<string, [string, string]> = {
  security: ["เงินประกัน", "Security deposit"],
  advance: ["ค่าเช่าล่วงหน้า", "Advance rent"],
  key: ["มัดจำกุญแจ/คีย์การ์ด", "Key deposit"],
  other: ["อื่น ๆ", "Other"],
};
export const DEPOSIT_ENTRY: Record<string, [string, string]> = {
  received: ["รับเงิน", "Received"],
  deduct: ["หักชำระบิล", "Deducted to a bill"],
  refund: ["คืนผู้เช่า", "Refunded"],
  forfeit: ["หักเป็นรายได้ (ทำความสะอาด/เสียหาย/ยึด)", "Kept as income (cleaning/damage/forfeit)"],
  reversal: ["ยกเลิกรายการ", "Reversal"],
};
export const LINE_KIND: Record<string, [string, string]> = {
  rent: ["ค่าเช่า", "Rent"], electric: ["ค่าไฟ", "Electricity"], water: ["ค่าน้ำ", "Water"], common: ["ค่าส่วนกลาง", "Common fee"],
  room: ["ค่าห้องพัก", "Room"], late_fee: ["ค่าปรับล่าช้า", "Late fee"], damage: ["ค่าเสียหาย", "Damage"], other: ["อื่น ๆ", "Other"],
  discount: ["ส่วนลด", "Discount"],
};

export const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7);
};
export const monthName = (m: string, lang: Lang) =>
  new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
export const pick = (m: Record<string, [string, string] | [string, string, string]>, k: string, lang: Lang) =>
  (m[k] ? (lang === "en" ? m[k][1] : m[k][0]) : k);
export const nowMs = () => Date.now();

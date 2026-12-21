// Room board (ผังห้อง): one status per room for the current month, used for the badge, the colour bar and the filters.
export type BoardState = "vacant" | "inactive" | "notice" | "late" | "slip" | "partial" | "unpaid" | "paid" | "draft" | "meter" | "nobill" | "occupied";

/** [Thai, English, badge classes, card border class] */
export const BOARD_STATE: Record<BoardState, [string, string, string, string]> = {
  late: ["เลยกำหนด", "Late", "bg-bad-bg text-bad", "border-bad/70"],
  slip: ["สลิปรอตรวจ", "Slip to check", "bg-sage2 text-ink", "border-sky/60"],
  partial: ["จ่ายบางส่วน", "Part paid", "bg-warn-bg text-warn", "border-warn/40"],
  unpaid: ["รอชำระ", "Unpaid", "bg-warn-bg text-warn", "border-warn/40"],
  paid: ["จ่ายแล้ว", "Paid", "bg-ok-bg text-ok", "border-ok/40"],
  draft: ["รอออกบิล", "Bill not issued", "bg-soft text-mute", "border-line"],
  meter: ["รอจดมิเตอร์", "Meter to read", "bg-warn-bg text-warn", "border-warn/40"],
  nobill: ["ยังไม่มีบิล", "No bill yet", "bg-soft text-mute", "border-line"],
  notice: ["แจ้งย้ายออก", "Leaving", "bg-warn-bg text-warn", "border-warn/40"],
  vacant: ["ห้องว่าง", "Vacant", "bg-soft text-mute", "border-line"],
  occupied: ["มีผู้เช่า", "Occupied", "bg-sage2 text-ink", "border-sage/40"],
  inactive: ["ปิดใช้งาน", "Inactive", "bg-soft text-mute", "border-line"],
};

export type BoardInput = {
  active: boolean; lease: boolean; notice: boolean;
  bill: string | null;          // this month's bill status, null if none
  late: boolean;                // any unpaid bill past its due date
  slip: boolean;                // a tenant slip waits for review
  meterTodo: boolean;           // this month's meter not read yet
  money: boolean;               // the viewer may see bills
};

/** Most urgent first: late money, a slip to check, then this month's bill, then the meter. */
export function boardState(x: BoardInput): BoardState {
  if (!x.active) return "inactive";
  if (!x.lease) return "vacant";
  if (x.money) {
    if (x.late) return "late";
    if (x.slip) return "slip";
    if (x.bill === "partial") return "partial";
    if (x.bill === "issued") return "unpaid";
    if (x.bill === "paid") return x.notice ? "notice" : "paid";
  }
  if (x.meterTodo) return "meter";
  if (x.notice) return "notice";
  if (!x.money) return "occupied";
  return x.bill === "draft" ? "draft" : "nobill";
}

/** Whole days from today to a date (both YYYY-MM-DD, Bangkok). Negative when the date has passed. */
export function daysUntil(today: string, date: string): number {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

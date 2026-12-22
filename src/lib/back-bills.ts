// Back bills (บิลย้อนหลัง): one status per old bill, for the bills page, the history and the bill page.
export type BackState = "draft" | "excel" | "issued" | "unpaid" | "partial" | "paid" | "ignored" | "vacant";

/** [Thai, English, badge classes]. Always shown with text, never colour alone. */
export const BACK_STATE: Record<BackState, [string, string, string]> = {
  excel: ["นำเข้า Excel · ยังไม่ยืนยัน", "From Excel · unverified", "bg-soft text-ink"],
  draft: ["บิลร่าง", "Draft", "bg-soft text-mute"],
  issued: ["ออกบิลแล้ว · รอชำระ", "Issued · awaiting payment", "bg-warn-bg text-warn"],
  unpaid: ["ยืนยันว่ายังค้าง", "Confirmed unpaid", "bg-bad-bg text-bad"],
  partial: ["รับเงินบางส่วน", "Part paid", "bg-warn-bg text-warn"],
  paid: ["ชำระแล้ว", "Paid", "bg-ok-bg text-ok"],
  ignored: ["ไม่ใช้", "Not used", "bg-soft text-mute"],
  vacant: ["ไม่มีผู้เช่า", "No tenant", "bg-soft text-mute"],
};

export function backState(b: { origin?: string; bill_state: string; status: string; paid: number | string | null; total: number | string | null; occupied: boolean }): BackState {
  if (b.bill_state === "draft") return "draft";
  if (b.status === "ignored") return "ignored";
  if (!b.occupied || b.total === null) return "vacant";
  const paid = Number(b.paid ?? 0), total = Number(b.total ?? 0);
  if (b.status === "confirmed_paid" || (total > 0 && paid >= total)) return "paid";
  if (paid > 0) return "partial";
  if (b.status === "confirmed_unpaid") return "unpaid";
  return b.bill_state === "issued" ? "issued" : "excel";
}

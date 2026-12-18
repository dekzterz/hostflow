// Turns database / app error codes into plain Thai or English for the person using the app.
type Pair = [string, string];

const EXACT: Record<string, Pair> = {
  forbidden: ["คุณไม่มีสิทธิ์ทำรายการนี้", "You don't have permission for this"],
  "forbidden: guest details": ["คุณไม่มีสิทธิ์แก้ข้อมูลแขก", "You don't have permission to edit guest details"],
  rule_invalid: ["จำนวนหรือหลักการคำนวณไม่ถูกต้อง", "Invalid quantity or rule"],
  prefix_invalid: ["ตัวนำหน้าเลขใบเสร็จใช้ A–Z, 0–9 หรือ - ได้ไม่เกิน 8 ตัว", "Receipt prefix: up to 8 of A–Z, 0–9, -"],
  "no account with this email yet": ["ยังไม่มีบัญชีที่ใช้อีเมลนี้ ให้ผู้ช่วยสร้างบัญชีก่อน", "No account with this email yet. Ask them to create one first."],
  "already a member": ["คนนี้อยู่ในทีมแล้ว", "Already a team member"],
  "check-out must be after check-in": ["วันเช็กเอาต์ต้องอยู่หลังวันเช็กอิน", "Check-out must be after check-in"],
  "room not found": ["ไม่พบห้องนี้", "Room not found"],
  "booking not found": ["ไม่พบการจองนี้", "Booking not found"],
  "at least one guest": ["ต้องมีแขกอย่างน้อย 1 คน", "At least one guest is required"],
  "too many guests for this room": ["จำนวนแขกเกินที่ห้องนี้รับได้", "Too many guests for this room"],
  "this booking is closed and cannot be edited": ["การจองนี้ปิดแล้ว (เช็กเอาต์/ยกเลิก/No-show) จึงแก้ไขไม่ได้", "This booking is closed and cannot be edited"],
  "name is required": ["กรุณากรอกชื่อแขก", "Guest name is required"],
  "this guest already has a TM.30 record": ["แขกคนนี้มีรายการ ตม.30 แล้ว จึงลบออกไม่ได้", "This guest already has a TM.30 record"],
  "cannot remove the primary guest": ["ลบผู้จองหลักไม่ได้ ให้แก้ชื่อในหน้าแก้ไขการจองแทน", "The primary guest can't be removed; edit the booking instead"],
  "only a confirmed booking can be checked in": ["เช็กอินได้เฉพาะการจองที่สถานะ ยืนยันแล้ว", "Only a confirmed booking can be checked in"],
  "check-in date has not arrived yet": ["ยังไม่ถึงวันเช็กอิน", "The check-in date has not arrived yet"],
  "not checked in": ["การจองนี้ยังไม่ได้เช็กอิน", "This booking is not checked in"],
  "TM.30 already confirmed for this stay": ["ยืนยัน ตม.30 ไปแล้ว จึงยกเลิกการเช็กอินไม่ได้", "TM.30 is already confirmed for this stay"],
  "only a checked-in booking can be checked out": ["เช็กเอาต์ได้เฉพาะการจองที่เช็กอินแล้ว", "Only a checked-in booking can be checked out"],
  "only a confirmed booking can be a no-show": ["ตั้งเป็น No-show ได้เฉพาะการจองที่ยังไม่เช็กอิน", "Only a confirmed booking can be a no-show"],
  "only a confirmed booking can be cancelled": ["ยกเลิกได้เฉพาะการจองที่ยังไม่เช็กอิน", "Only a confirmed booking can be cancelled"],
  "please give a reason": ["กรุณาระบุเหตุผลการยกเลิก", "Please give a reason"],
  "iCal URL must start with https://": ["ลิงก์ iCal ต้องขึ้นต้นด้วย https://", "The iCal link must start with https://"],
  ical_not_airbnb: ["ลิงก์นี้ไม่ใช่ลิงก์ปฏิทินของ Airbnb (ต้องเป็นโดเมน airbnb)", "This is not an Airbnb calendar link"],
  money_invalid: ["จำนวนเงินไม่ถูกต้อง (ทศนิยมได้ไม่เกิน 2 ตำแหน่ง)", "Invalid amount (max 2 decimals)"],
  nationality_invalid: ["สัญชาติใช้รหัส 3 ตัวอักษร เช่น THA, CHN, JPN", "Nationality uses a 3-letter code, e.g. THA, CHN, JPN"],
};

export function errorText(e: string, lang: "th" | "en"): string {
  const pick = (p: Pair) => (lang === "en" ? p[1] : p[0]);
  if (EXACT[e]) return pick(EXACT[e]);
  if (e.includes("no_double_booking"))
    return pick(["ห้องนี้มีการจองในช่วงวันนั้นแล้ว (กันจองซ้ำ)", "This room is already booked on those dates"]);
  return e;
}

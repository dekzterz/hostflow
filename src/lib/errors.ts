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
  qty_invalid: ["จำนวนไม่ถูกต้อง (ตัวเลข ทศนิยมได้ไม่เกิน 2 ตำแหน่ง)", "Invalid quantity"],
  opening_all_items: ["สต๊อกตั้งต้นต้องนับให้ครบทุกรายการ (ถ้าไม่มีให้ใส่ 0)", "Opening stock needs every item (enter 0 if none)"],
  "opening stock must be the first entry of the ledger": ["มีรายการสต๊อกแล้ว จึงตั้งยอดตั้งต้นซ้ำไม่ได้ ให้ใช้การนับประจำงวดแทน", "Stock already has entries; use a regular count instead"],
  "confirm the opening stock first": ["ต้องยืนยันสต๊อกตั้งต้นก่อน", "Confirm the opening stock first"],
  "nothing counted": ["ยังไม่ได้กรอกจำนวนที่นับ", "Nothing counted yet"],
  vendor_required: ["กรุณาใส่ร้านที่ซื้อ", "Please enter the shop"],
  date_required: ["กรุณาใส่วันที่ซื้อ", "Please enter the purchase date"],
  line_invalid: ["รายการสินค้าไม่ครบ: เลือกของ ใส่จำนวน และราคารวมของบรรทัดนั้น", "Each line needs an item, quantity and line total"],
  photo_failed: ["บันทึกการซื้อแล้ว แต่อัปโหลดรูปใบเสร็จไม่สำเร็จ", "Purchase saved, but the receipt photo failed to upload"],
  "already prepared": ["จัด Welcome Set ห้องนี้ไปแล้ว (กันตัดสต๊อกซ้ำ)", "Already prepared (stock is never deducted twice)"],
  "booking is not active": ["การจองนี้ไม่ได้อยู่ในสถานะที่ทำรายการได้", "This booking is not active"],
  "quantity must be more than 0": ["จำนวนต้องมากกว่า 0", "Quantity must be more than 0"],
  "invalid code": ["รหัส Locker ต้องเป็นตัวเลข 3–8 หลัก", "Locker code must be 3–8 digits"],
  "lend bicycles to checked-in guests only": ["ให้ยืมจักรยานได้เมื่อแขกเช็กอินแล้ว", "Lend bicycles to checked-in guests only"],
  "this bicycle is already out": ["จักรยานคันนี้ถูกยืมอยู่", "This bicycle is already out"],
  "guest has not checked out yet": ["แขกยังไม่เช็กเอาต์", "The guest has not checked out yet"],
  "already reversed": ["ยกเลิกไปแล้ว", "Already reversed"],
  "one_booking_per_locker": ["Locker นี้ถูกใช้กับการจองอื่นในช่วงวันเดียวกัน", "This locker is taken on those dates"],
  "invalid amount": ["จำนวนเงินไม่ถูกต้อง (มากกว่า 0 ทศนิยมได้ไม่เกิน 2 ตำแหน่ง)", "Invalid amount (more than 0, max 2 decimals)"],
  "invalid payment": ["ข้อมูลการรับเงินไม่ครบ", "Payment details are incomplete"],
  "payment date cannot be in the future": ["วันที่ต้องไม่เกินวันนี้", "The date can't be in the future"],
  "payouts are for Airbnb bookings only": ["\"Airbnb โอนให้\" ใช้กับการจองจาก Airbnb เท่านั้น", "Airbnb payout is for Airbnb bookings only"],
  "refund is more than the money received": ["ยอดคืนเงินมากกว่าเงินที่ได้รับไว้", "The refund is more than the money received"],
  "possible duplicate payment": ["มีรายการยอดเดียวกัน วันเดียวกันอยู่แล้ว อาจบันทึกซ้ำ ถ้าเป็นเงินอีกก้อนจริงให้ติ๊กยืนยันแล้วบันทึกอีกครั้ง", "Same amount on the same day already exists. If it really is a separate payment, tick the confirmation and save again."],
  "missing idempotency key": ["ฟอร์มหมดอายุ กรุณาโหลดหน้าใหม่", "The form expired, please reload"],
  "already voided": ["รายการนี้ถูกยกเลิกไปแล้ว", "Already voided"],
  "void the refund first": ["ต้องยกเลิกรายการคืนเงินก่อน เพราะยอดคืนเงินอ้างอิงเงินก้อนนี้", "Void the refund first; it depends on this payment"],
  "receipts are issued for deposits and payments only": ["ออกใบเสร็จได้เฉพาะมัดจำและการชำระเงิน", "Receipts are for deposits and payments only"],
  "invalid category": ["กรุณาเลือกหมวดค่าใช้จ่าย", "Please choose a category"],
  "please describe the expense": ["หมวด อื่น ๆ ต้องใส่รายละเอียด", "\"Other\" needs a description"],
  "this expense comes from a stock purchase": ["รายการนี้มาจากการรับของเข้าสต๊อก จึงยกเลิกจากหน้านี้ไม่ได้", "This expense comes from a stock purchase"],
  "guest is not in this booking": ["แขกคนนี้ไม่ได้อยู่ในการจองนี้", "This guest is not in this booking"],
  "passport number looks wrong": ["เลขหนังสือเดินทางไม่ถูกต้อง (ตัวอักษรอังกฤษหรือตัวเลข 5–20 ตัว)", "Passport number looks wrong (5–20 letters or digits)"],
  "invalid date": ["วันที่ไม่ถูกต้อง", "Invalid date"],
  "entry date cannot be in the future": ["วันที่เดินทางเข้าต้องไม่เกินวันนี้", "Entry date can't be in the future"],
  "permitted stay ends before entry": ["วันที่อยู่ได้ถึงต้องอยู่หลังวันที่เดินทางเข้า", "Permitted-until must be after the entry date"],
  "reference number is required": ["กรุณาใส่เลขอ้างอิงจากระบบ ตม.", "Please enter the official reference number"],
  "reported time cannot be in the future": ["วันเวลาที่แจ้งต้องไม่เกินตอนนี้", "Reported time can't be in the future"],
  "invalid evidence file": ["ไฟล์หลักฐานไม่ถูกต้อง", "Invalid evidence file"],
  evidence_invalid: ["ไฟล์หลักฐานต้องเป็นรูปหรือ PDF ขนาดไม่เกิน 3.5 MB", "Evidence must be an image or PDF up to 3.5 MB"],
  evidence_upload_failed: ["อัปโหลดไฟล์หลักฐานไม่สำเร็จ ยังไม่ได้บันทึก ลองใหม่อีกครั้ง", "Evidence upload failed; nothing was saved. Please try again."],
  "link must start with https://": ["ลิงก์ต้องขึ้นต้นด้วย https://", "The link must start with https://"],
  money_invalid: ["จำนวนเงินไม่ถูกต้อง (ทศนิยมได้ไม่เกิน 2 ตำแหน่ง)", "Invalid amount (max 2 decimals)"],
  nationality_invalid: ["สัญชาติใช้รหัส 3 ตัวอักษร เช่น THA, CHN, JPN", "Nationality uses a 3-letter code, e.g. THA, CHN, JPN"],
};

export function errorText(e: string, lang: "th" | "en"): string {
  const pick = (p: Pair) => (lang === "en" ? p[1] : p[0]);
  if (EXACT[e]) return pick(EXACT[e]);
  if (e.startsWith("not enough stock on hand"))
    return pick([`ของในสต๊อกไม่พอ: ${e.split(": ")[1] ?? ""} (รับของเข้าหรือนับสต๊อกก่อน)`, `Not enough stock: ${e.split(": ")[1] ?? ""}`]);
  if (e.startsWith("lines (")) return pick(["ยอดรวมของแต่ละบรรทัดไม่เท่ากับยอดรวมใบเสร็จ", "Line totals don't add up to the receipt total"]);
  if (e.includes("one_booking_per_locker")) return pick(EXACT.one_booking_per_locker);
  if (e.includes("no_double_booking"))
    return pick(["ห้องนี้มีการจองในช่วงวันนั้นแล้ว (กันจองซ้ำ)", "This room is already booked on those dates"]);
  return e;
}

// Money helpers shared by server and browser code. No secrets here.
export type Lang = "th" | "en";

export const PAY_KIND: Record<string, [string, string]> = {
  deposit: ["มัดจำ", "Deposit"],
  payment: ["ชำระเงิน", "Payment"],
  refund: ["คืนเงิน", "Refund"],
  channel_payout: ["Airbnb โอนให้", "Airbnb payout"],
};
export const PAY_METHOD: Record<string, [string, string]> = {
  transfer: ["โอนเงิน", "Bank transfer"],
  promptpay: ["พร้อมเพย์", "PromptPay"],
  cash: ["เงินสด", "Cash"],
  airbnb: ["ผ่าน Airbnb", "Via Airbnb"],
  other: ["อื่น ๆ", "Other"],
};
/** Same list as private.expense_categories() in the database. */
export const EXPENSE_CAT: Record<string, [string, string]> = {
  supplies: ["ของใช้ / Welcome Set", "Supplies / Welcome Set"],
  utilities: ["ค่าน้ำ ค่าไฟ", "Water & electricity"],
  internet: ["อินเทอร์เน็ต", "Internet"],
  cleaning: ["ทำความสะอาด", "Cleaning"],
  laundry: ["ซักผ้า", "Laundry"],
  repair: ["ซ่อมแซม", "Repairs"],
  platform_fee: ["ค่าบริการแพลตฟอร์ม", "Platform fees"],
  tax: ["ภาษี / ค่าธรรมเนียม", "Tax / fees"],
  other: ["อื่น ๆ", "Other"],
};
export const label = (m: Record<string, [string, string]>, k: string, lang: Lang) => (m[k] ? m[k][lang === "en" ? 1 : 0] : k);

/** "1,234.50" style text → "1234.50", or null when it is not a valid amount with at most 2 decimals. */
export function parseMoney(v: string): string | null {
  const s = v.replace(/[,\s฿]/g, "");
  return /^\d{1,10}(\.\d{1,2})?$/.test(s) && Number(s) > 0 ? s : null;
}

const DIGIT = ["ศูนย์", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"];
const PLACE = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"];
function thaiInt(n: string, higher = false): string {
  // n: digits without leading zeros (may be "0"); higher = there are millions above this part
  if (n.length > 6) return thaiInt(n.slice(0, -6)) + "ล้าน" + (/^0+$/.test(n.slice(-6)) ? "" : thaiInt(String(Number(n.slice(-6))), true));
  const len = n.length;
  let out = "";
  for (let i = 0; i < len; i++) {
    const d = Number(n[i]);
    const pos = len - i - 1;
    if (d === 0) continue;
    if (pos === 1 && d === 1) out += "สิบ";
    else if (pos === 1 && d === 2) out += "ยี่สิบ";
    else if (pos === 0 && d === 1 && (higher || (len > 1 && Number(n.slice(0, -1)) > 0))) out += "เอ็ด";
    else out += DIGIT[d] + PLACE[pos];
  }
  return out || DIGIT[0];
}
/** Amount in Thai words for receipts, e.g. 1250.5 → "หนึ่งพันสองร้อยห้าสิบบาทห้าสิบสตางค์". */
export function bahtText(amount: number | string): string {
  const [b, s = "00"] = Number(amount).toFixed(2).split(".");
  const baht = String(Number(b));
  const satang = Number(s);
  if (baht === "0" && satang === 0) return "ศูนย์บาทถ้วน";
  return (baht !== "0" ? thaiInt(baht) + "บาท" : "") + (satang === 0 ? "ถ้วน" : thaiInt(String(satang)) + "สตางค์");
}

/** CSV that Excel opens correctly in Thai (UTF-8 with BOM). */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? "" : String(v);
    // stop spreadsheet formulas sneaking in through text fields
    const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return "\uFEFF" + rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

// Reads the monthly tenant workbook used at Ban Rim Nam (sheet "ฐานข้อมูลผู้เช่า"):
// ห้อง | ชั้น | ชื่อผู้เช่า | ที่อยู่ | ค่าห้อง | ค่าน้ำ | ค่าไฟ (1) | ค่าไฟ (2) | ค่าไฟฟ้า | ส่วนกลาง | รวมเป็นเงิน | หมายเหตุ
// The name and address go only to the owner-only old-bill copy (legacy_bills) so it can be printed like the Excel sheet.
import type { Cell, Sheet } from "./xlsx";

export type ExcelRow = {
  month: string; room: string; floor?: string; tenant_name?: string; address?: string; rent?: string; water?: string;
  e_prev?: string; e_curr?: string; e_amount?: string; common?: string; total?: string; note?: string; file: string;
};
export type ExcelMonth = { month: string | null; rows: ExcelRow[]; fileTotal: number; problems: string[] };

const TH_MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const EN_MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "ธันวาคม 2569" / "December 2026" / "ธันวาคม 2569.xlsx" -> "2026-12-01" */
export function parseMonthLabel(s: string | null | undefined): string | null {
  if (!s) return null;
  const txt = String(s).normalize("NFC").toLowerCase();
  let m = TH_MONTHS.findIndex((n) => txt.includes(n));
  if (m < 0) m = EN_MONTHS.findIndex((n) => txt.includes(n));
  const y = /(\d{4})/.exec(txt);
  if (m < 0 || !y) return null;
  let year = Number(y[1]);
  if (year > 2400) year -= 543;          // Buddhist year
  if (year < 2000 || year > 2100) return null;
  return `${year}-${String(m + 1).padStart(2, "0")}-01`;
}

const str = (c: Cell | undefined) => (c === null || c === undefined ? "" : String(c).trim());
const num = (c: Cell | undefined) => {
  if (c === null || c === undefined || c === "") return undefined;
  const n = typeof c === "number" ? c : Number(String(c).replace(/,/g, ""));
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : String(c);
};

export function findTenantSheet(sheets: Sheet[]) {
  return sheets.find((s) => s.name.trim() === "ฐานข้อมูลผู้เช่า")
    ?? sheets.find((s) => s.rows.some((r) => str(r[0]) === "ห้อง" && r.some((c) => str(c) === "ค่าห้อง")));
}

export function readMonthlyWorkbook(sheets: Sheet[], fileName: string): ExcelMonth {
  const problems: string[] = [];
  const sh = findTenantSheet(sheets);
  if (!sh) return { month: null, rows: [], fileTotal: 0, problems: ["ไม่พบแผ่นงาน ฐานข้อมูลผู้เช่า"] };
  const hi = sh.rows.findIndex((r) => str(r[0]) === "ห้อง");
  if (hi < 0) return { month: null, rows: [], fileTotal: 0, problems: ["ไม่พบหัวตาราง (ห้อง)"] };
  const head = sh.rows[hi].map(str);
  const col = (name: string, fallback: number) => {
    const i = head.findIndex((h) => h.replace(/\s+/g, "") === name.replace(/\s+/g, ""));
    return i >= 0 ? i : fallback;
  };
  const C = {
    room: 0, floor: col("ชั้น", 1), name: col("ชื่อผู้เช่า", 2), address: col("ที่อยู่", 3), rent: col("ค่าห้อง", 4), water: col("ค่าน้ำ", 5),
    e1: col("ค่าไฟ (1)", 6), e2: col("ค่าไฟ (2)", 7), eAmt: col("ค่าไฟฟ้า", 8), common: col("ส่วนกลาง", 9), total: col("รวมเป็นเงิน", 10), note: col("หมายเหตุ", 11),
  };
  // month: the cell next to "กรอกเดือนที่จะบันทึกข้อมูล", else the file name
  let month: string | null = null;
  for (const r of sh.rows) {
    const i = r.findIndex((c) => str(c).startsWith("กรอกเดือน"));
    if (i >= 0) { month = parseMonthLabel(str(r[i + 1])); if (month) break; }
  }
  const fromName = parseMonthLabel(fileName);
  if (!month) month = fromName;
  else if (fromName && fromName !== month) problems.push(`เดือนในไฟล์ (${month.slice(0, 7)}) ไม่ตรงกับชื่อไฟล์ (${fromName.slice(0, 7)})`);
  if (!month) problems.push("ไม่รู้ว่าเป็นไฟล์ของเดือนไหน");

  const rows: ExcelRow[] = [];
  let fileTotal = 0;
  for (const r of sh.rows.slice(hi + 1)) {
    const room = str(r[C.room]).replace(/\.0+$/, "");
    if (!/^\d{2,4}[A-Za-z]?$/.test(room)) continue;
    const row: ExcelRow = {
      month: month ?? "", room, floor: num(r[C.floor]), tenant_name: str(r[C.name]) || undefined, address: str(r[C.address]) || undefined,
      rent: num(r[C.rent]), water: num(r[C.water]), e_prev: num(r[C.e1]), e_curr: num(r[C.e2]), e_amount: num(r[C.eAmt]),
      common: num(r[C.common]), total: num(r[C.total]), note: str(r[C.note]) || undefined, file: fileName,
    };
    if (row.total) fileTotal += Number(row.total) || 0;
    rows.push(row);
  }
  if (!rows.length) problems.push("ไม่พบแถวห้องในตาราง");
  return { month, rows, fileTotal: Math.round(fileTotal * 100) / 100, problems };
}

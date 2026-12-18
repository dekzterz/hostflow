// Shared booking helpers (safe for both server and browser code).
export type Lang = "th" | "en";

export const STATUS: Record<string, [string, string, string]> = {
  confirmed: ["ยืนยันแล้ว", "Confirmed", "bg-sage2 text-ink"],
  checked_in: ["เข้าพักอยู่", "Checked in", "bg-sage text-sage-ink"],
  checked_out: ["เช็กเอาต์แล้ว", "Checked out", "bg-soft text-mute"],
  cancelled: ["ยกเลิก", "Cancelled", "bg-bad-bg text-bad"],
  no_show: ["ไม่มา (No-show)", "No-show", "bg-warn-bg text-warn"],
};
export const CHANNEL: Record<string, [string, string]> = {
  airbnb: ["Airbnb", "Airbnb"],
  direct: ["จองตรง", "Direct"],
  other: ["อื่น ๆ", "Other"],
};

const asUtc = (d: string) => new Date(`${d}T00:00:00Z`);
export const nights = (ci: string, co: string) => Math.round((+asUtc(co) - +asUtc(ci)) / 86400000);
export const addDays = (d: string, n: number) => new Date(+asUtc(d) + n * 86400000).toISOString().slice(0, 10);

export function fmtDate(d: string, lang: Lang, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) {
  return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { ...opts, timeZone: "UTC" }).format(asUtc(d));
}
export function fmtMoney(v: number | string | null | undefined) {
  if (v === null || v === undefined || v === "") return "-";
  return Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Missing-information warnings shown on imported (iCal) or incomplete bookings. */
export function bookingWarnings(r: { gross_amount: unknown; guest_count_confirmed: boolean; primary_name: string | null; status: string }, lang: Lang) {
  if (r.status === "cancelled" || r.status === "no_show") return [];
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const w: string[] = [];
  if (r.gross_amount === null || r.gross_amount === undefined) w.push(t("ยังไม่มีราคา", "No price"));
  if (!r.primary_name) w.push(t("ยังไม่มีชื่อแขก", "No guest name"));
  if (!r.guest_count_confirmed) w.push(t("ยังไม่ยืนยันจำนวนแขก", "Guest count not confirmed"));
  return w;
}

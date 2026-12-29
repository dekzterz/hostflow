// Meter walk-round helpers shared by the phone screen (instant preview) and tests.
// The database repeats the same rules (private.meter_flag / private.reading_units) and is the one that counts.

export type Flag = "lower" | "zero" | "high" | "low" | null;
export type Limits = { high_factor: number; low_factor: number; max_units: number };
export type Replace = { old_final: number; new_start: number } | null;

export type RoomState = "needs_opening" | "todo" | "opening" | "done";
export type RoundRoom = {
  room_id: string; code: string; required: boolean; meter_id: string | null;
  mode: string; room_status: string; billable: boolean; state: RoomState;
  checks: { read_on: string; reading: number; note: string | null; file_id: string | null }[];
  reading_id: string | null; reading: number | null; read_at: string | null; prev: number | null; avg3: number | null;
  replaced: { old_final: number; new_start: number } | null; units: number | null; flag: Flag;
  price: number | null; amount: number | null; photos: { file_id: string; taken_at: string }[];
};
export type Round = Limits & {
  month: string; kind: string; today: string; read_day: number; bill_day: number; due_day: number; billing_from: string | null;
  rooms: RoundRoom[]; required: number; done: number; needs_opening: number; billing_required: number; billing_done: number;
  bills: { draft: number; issued: number; needs_review: number } | null;
};

const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** Database numbers arrive as strings: make them numbers once. */
export function normalizeRound(r: Record<string, unknown>): Round {
  const rooms = ((r.rooms ?? []) as Record<string, unknown>[]).map((x) => ({
    ...(x as unknown as RoundRoom),
    reading: n(x.reading), prev: n(x.prev), avg3: n(x.avg3), units: n(x.units), price: n(x.price), amount: n(x.amount),
    replaced: x.replaced ? { old_final: Number((x.replaced as Record<string, unknown>).old_final), new_start: Number((x.replaced as Record<string, unknown>).new_start) } : null,
    photos: (x.photos ?? []) as RoundRoom["photos"],
    checks: ((x.checks ?? []) as Record<string, unknown>[]).map((c) => ({ ...(c as unknown as RoundRoom["checks"][number]), reading: Number(c.reading) })),
    billable: !!x.billable, mode: String(x.mode ?? "monthly"), state: (x.state ?? "todo") as RoomState,
  }));
  return {
    ...(r as unknown as Round), rooms,
    read_day: Number(r.read_day), bill_day: Number(r.bill_day), due_day: Number(r.due_day),
    high_factor: Number(r.high_factor), low_factor: Number(r.low_factor), max_units: Number(r.max_units),
    required: Number(r.required), done: Number(r.done), needs_opening: Number(r.needs_opening ?? 0),
    billing_required: Number(r.billing_required ?? 0), billing_done: Number(r.billing_done ?? 0),
  };
}

/** Units used: this month − last month; with a meter replacement both meters add up. */
export function unitsUsed(prev: number | null, reading: number | null, replace: Replace): number | null {
  if (reading === null || !Number.isFinite(reading)) return null;
  if (replace) return round2((prev === null ? 0 : replace.old_final - prev) + (reading - replace.new_start));
  if (prev === null) return null;
  return round2(reading - prev);
}

export function meterFlag(units: number | null, avg: number | null, required: boolean, l: Limits): Flag {
  if (units === null) return null;
  if (units < 0) return "lower";
  if (units === 0 && required) return "zero";
  if (avg !== null && avg > 0 && units > avg * l.high_factor) return "high";
  if (avg !== null && avg > 0 && units > 0 && units < avg * l.low_factor) return "low";
  if (avg === null && units > l.max_units) return "high";
  return null;
}

export const FLAG_TEXT: Record<Exclude<Flag, null>, [string, string]> = {
  lower: ["เลขน้อยกว่าเดือนก่อน: จดผิด หรือเปลี่ยนมิเตอร์?", "Lower than last month: misread, or a new meter?"],
  zero: ["ไม่ใช้ไฟเลย (0 หน่วย) ทั้งที่มีผู้เช่า", "No use at all (0 units) in a rented room"],
  high: ["ใช้ไฟสูงผิดปกติ ตรวจเลขอีกครั้ง", "Unusually high use: check the number again"],
  low: ["ใช้ไฟต่ำผิดปกติ ตรวจเลขอีกครั้ง", "Unusually low use: check the number again"],
};

/** Photo check on the phone (nothing leaves the device): too dark, or too blurry to read.
 *  lum = mean brightness 0–255, sharp = variance of a Laplacian on a small grey copy. */
export function photoWarning(lum: number, sharp: number): "dark" | "blurry" | null {
  if (lum < 45) return "dark";
  if (sharp < 60) return "blurry";
  return null;
}

/** Brightness and sharpness from grey pixels (row by row, w × h). */
export function photoStats(grey: ArrayLike<number>, w: number, h: number): { lum: number; sharp: number } {
  let sum = 0;
  for (let i = 0; i < grey.length; i++) sum += grey[i];
  const lum = grey.length ? sum / grey.length : 0;
  let s = 0, s2 = 0, c = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const v = 4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - w] - grey[i + w];
    s += v; s2 += v * v; c++;
  }
  const sharp = c ? s2 / c - (s / c) ** 2 : 0;
  return { lum, sharp };
}

/** Next room to read after `code` (wraps around), required rooms first. */
export function nextRoom(rooms: RoundRoom[], code: string | null): RoundRoom | null {
  const todo = rooms.filter((r) => r.required && !r.reading_id);
  if (!todo.length) return null;
  return todo.find((r) => code === null || r.code > code) ?? todo[0];
}

/** Room groups for the round (by how the room is used; no room numbers in code). */
export const GROUPS = [
  { key: "monthly", modes: ["monthly", "flex"], th: "ห้องเช่ารายเดือน", en: "Monthly rentals" },
  { key: "daily", modes: ["daily"], th: "ห้องรายวัน / Airbnb", en: "Daily / Airbnb rooms" },
  { key: "storage", modes: ["storage"], th: "ห้องเก็บของ", en: "Storage" },
] as const;
export const groupOf = (mode: string) => GROUPS.find((g) => (g.modes as readonly string[]).includes(mode))?.key ?? "monthly";

export const STATE_TEXT: Record<RoomState, [string, string]> = {
  needs_opening: ["รอบันทึกเลขตั้งต้น", "Waiting for an opening number"],
  todo: ["ยังไม่จด", "Not read yet"],
  opening: ["บันทึกเลขตั้งต้นแล้ว (ยังไม่คิดหน่วย)", "Opening number saved (no units yet)"],
  done: ["จดแล้ว", "Read"],
};

/** Billing is ready when every billable room has its number; other rooms never block it. */
export const billingReady = (r: { billing_required: number; billing_done: number }) => r.billing_required > 0 && r.billing_done === r.billing_required;

/** Which step of the monthly cycle today is in (for the home screen). */
export function cycleStep(day: number, r: { read_day: number; bill_day: number; due_day: number }): "read" | "bill" | "due" | null {
  if (day >= r.bill_day) return "bill";
  if (day >= r.read_day) return "read";
  if (day <= r.due_day) return "due";
  return null;
}

const round2 = (v: number) => Math.round(v * 100) / 100;

export type CostRate = { rate: number; from: "bill" | "estimate" | "last_bill"; month: string };

/** What one unit costs the owner: this month's utility bill, else the estimate set by the owner, else the newest earlier bill.
 *  `bills` = utility bills up to this month. Null when there is nothing to go on (no number is made up). */
export function costRate(month: string, bills: { period_month: string; units: unknown; amount: unknown }[], estimate: unknown): CostRate | null {
  const usable = bills
    .map((b) => ({ month: b.period_month.slice(0, 7), units: n(b.units), amount: n(b.amount) }))
    .filter((b) => b.month <= month && b.units !== null && b.units > 0 && b.amount !== null)
    .sort((a, b) => b.month.localeCompare(a.month));
  const last = usable[0];
  const rate = last ? Math.round((last.amount! / last.units!) * 10000) / 10000 : 0;   // same rounding as private.electric_rate
  if (last?.month === month) return { rate, from: "bill", month };
  const est = n(estimate);
  if (est !== null) return { rate: est, from: "estimate", month };
  return last ? { rate, from: "last_bill", month: last.month } : null;
}

/** The owner's cost of a room's units; null while there are no (valid) units. */
export const unitCost = (units: number | null, r: CostRate | null) => (units === null || units < 0 || !r ? null : round2(units * r.rate));

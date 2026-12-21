/** Room overview: one plain status per room, worked out from data the page already has. Pure, so it is unit-tested. */

export type RoomKind = "monthly" | "daily" | "storage";
export type RoomStatus =
  | "off" // room switched off in settings
  | "vacant" | "overdue" | "review" | "due" | "nometer" | "clear" // monthly
  | "arrive" | "depart" | "inhouse" | "free" // daily (Airbnb / direct)
  | "store"; // storage: never billed, never vacant

export type BoardInput = {
  id: string; code: string; floor: number | null; rental_mode: string; status: string;
  lease?: { id: string; status: string; tenant: string | null; end_date: string | null } | null;
  owed?: { sum: number; late: boolean } | null;
  slipsPending?: number;
  meter?: { required: boolean; state: string; units: number | null } | null;
  stays?: { check_in_date: string; check_out_date: string; guests_count: number; status: string }[];
};

export type BoardRoom = {
  id: string; code: string; floor: number; kind: RoomKind; status: RoomStatus;
  leaseId: string | null; tenant: string | null; leaseEnd: string | null; leaving: boolean; endingSoon: boolean;
  owed: number; slips: number; meterDone: boolean; meterRequired: boolean; units: number | null;
  guests: number | null;
};

/** Floor from the setting, else from the room number (101 → 1, 1203 → 12), else 1. */
export function floorOf(code: string, floor: number | null): number {
  if (floor !== null && floor !== undefined) return floor;
  const d = code.match(/\d+/)?.[0];
  if (!d || d.length < 3) return 1;
  return Number(d.slice(0, d.length - 2)) || 1;
}

function addDaysIso(d: string, n: number) {
  const t = new Date(d + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

export function boardRoom(r: BoardInput, today: string): BoardRoom {
  const kind: RoomKind = r.rental_mode === "storage" ? "storage" : r.rental_mode === "daily" ? "daily" : "monthly";
  const meterDone = !!r.meter && r.meter.state === "done";
  const meterRequired = !!r.meter?.required;
  const base = {
    id: r.id, code: r.code, floor: floorOf(r.code, r.floor), kind,
    leaseId: r.lease?.id ?? null, tenant: r.lease?.tenant ?? null, leaseEnd: r.lease?.end_date ?? null,
    leaving: r.lease?.status === "notice",
    endingSoon: !!r.lease?.end_date && r.lease.end_date >= today && r.lease.end_date <= addDaysIso(today, 60),
    owed: r.owed?.sum ?? 0, slips: r.slipsPending ?? 0, meterDone, meterRequired, units: r.meter?.units ?? null, guests: null as number | null,
  };
  if (r.status !== "active") return { ...base, status: "off" };
  if (kind === "storage") return { ...base, status: "store" };
  if (kind === "daily" || (kind === "monthly" && !r.lease && (r.stays ?? []).length > 0 && r.rental_mode === "flex")) {
    const stays = (r.stays ?? []).filter((s) => s.status !== "cancelled");
    const arrive = stays.find((s) => s.check_in_date === today);
    const depart = stays.find((s) => s.check_out_date === today);
    const inhouse = stays.find((s) => s.check_in_date < today && s.check_out_date > today);
    const s = arrive ?? inhouse ?? depart;
    return { ...base, kind: "daily", guests: s?.guests_count ?? null, status: arrive ? "arrive" : inhouse ? "inhouse" : depart ? "depart" : "free" };
  }
  if (!r.lease) return { ...base, status: "vacant" };
  if (r.owed && r.owed.sum > 0 && r.owed.late) return { ...base, status: "overdue" };
  if ((r.slipsPending ?? 0) > 0) return { ...base, status: "review" };
  if (r.owed && r.owed.sum > 0) return { ...base, status: "due" };
  if (meterRequired && !meterDone) return { ...base, status: "nometer" };
  return { ...base, status: "clear" };
}

/** Filter chips. "all" shows every room; the rest match a status or a room type. */
export const FILTERS = ["all", "overdue", "review", "due", "nometer", "vacant", "clear", "daily", "storage"] as const;
export type Filter = (typeof FILTERS)[number];

export function matches(r: BoardRoom, f: Filter, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (s && !r.code.toLowerCase().includes(s) && !(r.tenant ?? "").toLowerCase().includes(s)) return false;
  if (f === "all") return true;
  if (f === "daily") return r.kind === "daily";
  if (f === "storage") return r.kind === "storage";
  return r.status === f;
}

export function countBy(rooms: BoardRoom[]) {
  const c: Record<string, number> = {};
  for (const f of FILTERS) c[f] = rooms.filter((r) => matches(r, f, "")).length;
  return c;
}

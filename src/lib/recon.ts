// Works out, per room, where HostFlow, the Excel file and the signed contracts disagree.
// Pure functions (no database), so they are unit tested. Nothing here changes data.

export type Evidence = {
  ref: string; as_of: string | null; tenant_name?: string; monthly_rent?: number | string; start_date?: string; end_date?: string;
  deposit_amount?: number | string; meter_curr?: number | string; meter_prev?: number | string; water?: number | string; total?: number | string; note?: string;
};
export type ReconRow = {
  room: string; room_id: string; floor: number | null; rental_mode: string; room_status: string; room_rent: number | string | null;
  lease: null | {
    id: string; lease_no: string; status: string; tenant_name: string | null; monthly_rent: number | string; start_date: string;
    end_date: string | null; occupants: number | null; people: number; deposit_amount: number | string; deposit_received: number | string; pending: string[];
  };
  meter: null | { reading: number | string; month: string; source: string };
  excel: (Evidence & { ref: string }) | null;
  contracts: Evidence[];
  decisions: { id: string; field: string; choice: string; value: string | null; note: string | null; applied_at: string | null; decided_at: string }[];
};
export type Field = "tenant" | "monthly_rent" | "start_date" | "end_date" | "occupants" | "deposit_amount" | "deposit_received" | "meter" | "room_status";
export type Issue = {
  field: Field; th: string; en: string;
  hostflow?: string | null; excel?: string | null; contract?: string | null;
  /** value the owner can accept with one tap (from Excel or the contract) */
  suggest?: { choice: "excel" | "contract"; value: string };
  /** true = can be applied to the lease from the reconciliation screen */
  applicable: boolean;
};

const TITLES = /^(นางสาว|นาง|นาย|น\.ส\.|ด\.ช\.|ด\.ญ\.|mr\.?|mrs\.?|ms\.?|miss)\s*/i;
export function normName(s: string | null | undefined) {
  if (!s) return "";
  let x = s.normalize("NFC").trim().toLowerCase();
  x = x.replace(TITLES, "");
  return x.replace(/[\s.()]+/g, "");
}
/** same person if the normalised names match, or one contains the other's first name + last name */
export function samePerson(a: string | null | undefined, b: string | null | undefined) {
  const x = normName(a), y = normName(b);
  if (!x || !y) return false;
  return x === y || (x.length >= 6 && y.includes(x)) || (y.length >= 6 && x.includes(y));
}
const n = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));
const money = (v: unknown) => (n(v) === null ? null : String(n(v)));

/** Contracts that belong to the person living in the room now (HostFlow or Excel name), newest first. */
export function currentContracts(r: ReconRow) {
  const who = [r.lease?.tenant_name, r.excel?.tenant_name].filter(Boolean) as string[];
  return r.contracts.filter((c) => who.some((w) => samePerson(w, c.tenant_name)));
}

export function roomIssues(r: ReconRow, today: string): Issue[] {
  const out: Issue[] = [];
  const L = r.lease, X = r.excel;
  const mine = currentContracts(r);
  const C = mine[0];
  const latestOther = r.contracts[0] && !mine.includes(r.contracts[0]) ? r.contracts[0] : null;

  // tenant
  if (L && X && X.tenant_name && !samePerson(L.tenant_name, X.tenant_name)) {
    out.push({ field: "tenant", th: "ชื่อผู้เช่าใน HostFlow ไม่ตรงกับ Excel", en: "Tenant differs between HostFlow and Excel",
      hostflow: L.tenant_name, excel: X.tenant_name, contract: C?.tenant_name ?? null, applicable: false });
  } else if (L && X && !X.tenant_name) {
    out.push({ field: "tenant", th: "HostFlow มีผู้เช่า แต่ Excel ไม่มีชื่อผู้เช่า", en: "HostFlow has a tenant, Excel has none",
      hostflow: L.tenant_name, excel: null, applicable: false });
  } else if (!L && X?.tenant_name) {
    out.push({ field: "tenant", th: "Excel มีผู้เช่า แต่ HostFlow ไม่มีสัญญา", en: "Excel has a tenant, HostFlow has no lease",
      hostflow: null, excel: X.tenant_name, applicable: false });
  }
  if (latestOther && (L || X?.tenant_name)) {
    out.push({ field: "tenant", th: "สัญญาล่าสุดในโฟลเดอร์เป็นชื่อคนอื่น (ไม่มีสัญญาของผู้เช่าปัจจุบัน)",
      en: "The newest contract file is for someone else", contract: `${latestOther.tenant_name ?? "-"} (${latestOther.ref})`,
      hostflow: L?.tenant_name ?? null, excel: X?.tenant_name ?? null, applicable: false });
  }

  if (L) {
    // rent
    const hf = n(L.monthly_rent), xr = n(X?.monthly_rent), cr = n(C?.monthly_rent);
    if (xr !== null && hf !== xr) {
      out.push({ field: "monthly_rent", th: "ค่าเช่าไม่ตรงกัน", en: "Rent differs", hostflow: money(hf), excel: money(xr), contract: money(cr),
        suggest: { choice: "excel", value: String(xr) }, applicable: true });
    } else if (xr === null && cr !== null && hf !== cr) {
      out.push({ field: "monthly_rent", th: "ค่าเช่าไม่ตรงกับสัญญา", en: "Rent differs from the contract", hostflow: money(hf), contract: money(cr),
        suggest: { choice: "contract", value: String(cr) }, applicable: true });
    }
    // start date
    if (L.pending.includes("start_date")) {
      out.push(C?.start_date
        ? { field: "start_date", th: "วันเริ่มสัญญายังไม่ยืนยัน (มีในสัญญา)", en: "Start date not confirmed (contract has one)",
            hostflow: null, contract: C.start_date, suggest: { choice: "contract", value: C.start_date }, applicable: true }
        : { field: "start_date", th: "วันเริ่มสัญญายังไม่มีหลักฐาน รอเจ้าของยืนยัน", en: "No evidence of the start date", hostflow: null, applicable: true });
    } else if (C?.start_date && C.start_date !== L.start_date && mine.length === 1) {
      out.push({ field: "start_date", th: "วันเริ่มไม่ตรงกับสัญญา", en: "Start date differs from the contract", hostflow: L.start_date,
        contract: C.start_date, suggest: { choice: "contract", value: C.start_date }, applicable: true });
    }
    // end date / expired contract
    if (C?.end_date && C.end_date < today && (L.end_date === null || L.end_date < today)) {
      out.push({ field: "end_date", th: "สัญญาฉบับล่าสุดหมดอายุแล้ว ยังอยู่ต่อแบบรายเดือน หรือทำสัญญาใหม่", en: "Latest contract has expired",
        hostflow: L.end_date, contract: C.end_date, applicable: true });
    } else if (C?.end_date && L.end_date !== C.end_date && C.end_date >= today) {
      out.push({ field: "end_date", th: "วันสิ้นสุดไม่ตรงกับสัญญา", en: "End date differs from the contract", hostflow: L.end_date,
        contract: C.end_date, suggest: { choice: "contract", value: C.end_date }, applicable: true });
    }
    // occupants (water per person)
    if (L.occupants === null) {
      out.push({ field: "occupants", th: "ไม่ทราบจำนวนผู้พัก (ใช้คิดค่าน้ำต่อคน)", en: "Number of people unknown", hostflow: null, applicable: true });
    }
    // deposit agreed
    const cd = n(C?.deposit_amount);
    if (L.pending.includes("deposit_amount")) {
      out.push(cd !== null
        ? { field: "deposit_amount", th: "เงินประกันตามสัญญายังไม่ยืนยัน", en: "Agreed deposit not confirmed", hostflow: null, contract: money(cd),
            suggest: { choice: "contract", value: String(cd) }, applicable: true }
        : { field: "deposit_amount", th: "ไม่มีสัญญายืนยันเงินประกัน", en: "No contract shows the deposit", hostflow: null, applicable: true });
    }
    // deposit actually received
    if (L.pending.includes("deposit_received") || n(L.deposit_received) === 0) {
      out.push({ field: "deposit_received", th: "ไม่มีหลักฐานการรับเงินประกันใน HostFlow", en: "No record of the deposit being received",
        hostflow: money(L.deposit_received), contract: cd !== null ? money(cd) : null, applicable: false });
    }
  }

  // meter
  const xm = n(X?.meter_curr);
  if (xm !== null && X?.as_of) {
    const hm = r.meter ? n(r.meter.reading) : null;
    const hMonth = r.meter?.month ?? null;
    if (hm === null || (hMonth !== null && hMonth < X.as_of)) {
      out.push({ field: "meter", th: "ยังไม่มีเลขมิเตอร์ล่าสุดใน HostFlow (นำเข้าเป็นเลขตั้งต้นได้)", en: "Latest meter reading not in HostFlow",
        hostflow: hm === null ? null : `${hm} (${hMonth?.slice(0, 7)})`, excel: `${xm} (${X.as_of.slice(0, 7)})`, applicable: false });
    } else if (hMonth === X.as_of && hm !== xm) {
      out.push({ field: "meter", th: "เลขมิเตอร์เดือนเดียวกันไม่ตรงกัน", en: "Meter reading differs for the same month",
        hostflow: String(hm), excel: String(xm), applicable: false });
    }
  }

  // room status
  const xHasMoney = n(X?.monthly_rent) !== null || n(X?.total) !== null;
  if (!L && X && !X.tenant_name && xHasMoney) {
    out.push({ field: "room_status", th: "Excel มีค่าห้องแต่ไม่มีชื่อผู้เช่า", en: "Excel has rent but no tenant",
      hostflow: `${r.rental_mode}/${r.room_status}`, excel: money(X.monthly_rent), applicable: false });
  } else if (L && r.rental_mode === "storage") {
    out.push({ field: "room_status", th: "ห้องเป็นห้องเก็บของแต่มีผู้เช่า", en: "Storage room has a tenant", hostflow: r.rental_mode, applicable: false });
  }
  return out;
}

/** An issue is closed once the owner has decided on its field (a later decision overrides). */
export function openIssues(r: ReconRow, today: string) {
  const decided = new Set(r.decisions.filter((d) => d.choice !== "later").map((d) => d.field));
  return roomIssues(r, today).filter((i) => !decided.has(i.field));
}

export function summary(rows: ReconRow[], today: string) {
  // vacant = a rentable monthly room with no tenant; storage and daily rooms are counted apart, never as vacant
  let ok = 0, confirm = 0, vacant = 0, storage = 0, other = 0, items = 0;
  for (const r of rows) {
    const open = openIssues(r, today).length;
    items += open;
    if (open) confirm++;
    else if (r.rental_mode === "storage") storage++;
    else if (!r.lease && (r.rental_mode === "monthly" || r.rental_mode === "flex") && r.room_status === "active") vacant++;
    else if (!r.lease) other++;
    else ok++;
  }
  return { rooms: rows.length, ok, confirm, vacant, storage, other, items };
}

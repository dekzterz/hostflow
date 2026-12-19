/** Small RFC 4180 CSV reader/writer (quotes, commas and new lines inside quotes). No dependency. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x.trim() !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) rows.push(row);
  return rows;
}

/** First row = headers (lower-cased, trimmed). Returns one object per data row. */
export function csvObjects(text: string): Record<string, string>[] {
  const [head, ...body] = parseCsv(text);
  if (!head) return [];
  const keys = head.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // also stops spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export function toCsv(headers: string[], rows: unknown[][]): string {
  return "\uFEFF" + [headers, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** Import file columns per source, with one clearly fake example row. */
export const IMPORT_COLUMNS: Record<"rooms" | "tenants" | "bookings" | "bills", { cols: string[]; example: string[] }> = {
  rooms: { cols: ["code", "rental_mode", "monthly_rent", "floor", "max_guests", "name"], example: ["T01", "monthly", "3000", "1", "2", "ห้องตัวอย่าง"] },
  tenants: {
    cols: ["room", "full_name", "phone", "nationality", "start_date", "end_date", "monthly_rent", "deposit_amount", "deposit_received", "deposit_received_on", "water_mode"],
    example: ["T01", "ผู้เช่าตัวอย่าง (ข้อมูลจำลอง)", "0800000000", "THA", "2026-01-01", "", "3000", "3000", "3000", "2026-01-01", "flat"],
  },
  bookings: {
    cols: ["room", "channel", "external_uid", "check_in_date", "check_out_date", "adults", "gross_amount", "channel_fee", "guest_name"],
    example: ["T02", "airbnb", "HMEXAMPLE1", "2026-02-01", "2026-02-03", "2", "1800", "270", "Example Guest"],
  },
  bills: {
    cols: ["room", "period_month", "total", "rent", "electric", "water", "common", "other", "legacy_status"],
    example: ["T01", "2026-08-01", "3450", "3000", "350", "100", "", "", "ค้างชำระ"],
  },
};

/** Turn CSV objects into the row shape import_stage expects. Bills: rent/electric/... columns become lines. */
export function toImportRows(source: keyof typeof IMPORT_COLUMNS, objs: Record<string, string>[]) {
  if (source !== "bills") return objs;
  return objs.map((o) => {
    const lines = ["rent", "electric", "water", "common", "other"]
      .filter((k) => o[k] && o[k] !== "0")
      .map((k) => ({ kind: k, amount: o[k].replace(/,/g, "") }));
    const { rent: _r, electric: _e, water: _w, common: _c, other: _o, ...rest } = o;
    void _r; void _e; void _w; void _c; void _o;
    return { ...rest, total: (o.total ?? "").replace(/,/g, ""), ...(lines.length ? { lines } : {}) };
  });
}

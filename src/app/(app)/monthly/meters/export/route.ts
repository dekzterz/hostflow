import { requireUser, todayInBangkok } from "@/lib/session";
import { toCsv } from "@/lib/csv";
import { cycleMonth, pickMonth } from "@/lib/cycle";
import { meterSummary } from "@/lib/meter-summary";

/** Meter readings of one bill month as a file that opens in Excel (Thai headings, UTF-8 with BOM). Room codes and numbers only. */
export async function GET(req: Request) {
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!prop) return new Response("forbidden", { status: 403 });
  const cycle = await cycleMonth(supabase, prop.property_id, todayInBangkok());
  const month = pickMonth(new URL(req.url).searchParams.get("month") ?? undefined, cycle, cycle);
  const lines = await meterSummary(supabase, prop.property_id, month);
  const total = lines.filter((l) => !l.noBill && l.units !== null).reduce((s, l) => s + (l.units as number), 0);
  const rows = lines.map((l) => [l.code, l.prev ?? "", l.cur ?? "", l.units ?? "", l.noBill ? "ไม่ออกบิล" : l.cur === null ? "ยังไม่จด" : ""]);
  rows.push(["รวม (ห้องที่ออกบิล)", "", "", Math.round(total * 100) / 100, ""]);
  const csv = toCsv(["ห้อง", "ค่าไฟ (1) ครั้งก่อน", "ค่าไฟ (2) ครั้งนี้", "ใช้ไป (หน่วย)", "หมายเหตุ"], rows);
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="meters-${month}.csv"`, "cache-control": "no-store" },
  });
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { shiftMonth } from "@/lib/rent";

export type MeterLine = { code: string; prev: number | null; cur: number | null; units: number | null; noBill: boolean };

/** Electric readings for one bill month, one line per room, as shown on the meter page: previous, this reading, units used.
 *  Office / storage meters come last and are marked noBill. Room codes and numbers only, no tenant data. */
export async function meterSummary(supabase: SupabaseClient, propertyId: string, month: string): Promise<MeterLine[]> {
  const m0 = `${month}-01`;
  const [{ data: rooms }, { data: extra }, { data: meters }, { data: readings }] = await Promise.all([
    supabase.from("rooms").select("id,code").eq("property_id", propertyId).in("rental_mode", ["monthly", "flex"]).eq("status", "active").order("code"),
    supabase.from("rooms").select("id,code").eq("property_id", propertyId).eq("rental_mode", "storage").eq("meter_enabled", true).order("sort_order").order("code"),
    supabase.from("meters").select("id,room_id").eq("property_id", propertyId).eq("kind", "electric").eq("active", true),
    supabase.from("meter_readings_current").select("meter_id,period_month,read_type,reading,replaced_new_start").eq("property_id", propertyId)
      .gte("period_month", `${shiftMonth(month, -12)}-01`).lte("period_month", m0),
  ]);
  const meterOf = new Map((meters ?? []).map((m) => [m.room_id, m.id]));
  type R = { meter_id: string; period_month: string; read_type: string; reading: number; replaced_new_start: number | null };
  const rs = (readings ?? []) as R[];
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const line = (r: { id: string; code: string }, noBill: boolean): MeterLine => {
    const mid = meterOf.get(r.id);
    const curRow = rs.find((x) => x.meter_id === mid && x.period_month === m0 && x.read_type === "regular");
    const prevRow = rs.filter((x) => x.meter_id === mid && (x.period_month < m0 || (x.period_month === m0 && x.read_type === "move_in")))
      .sort((a, b) => (a.period_month + a.read_type < b.period_month + b.read_type ? 1 : -1))[0];
    const prev = num(prevRow?.reading), cur = num(curRow?.reading);
    const base = num(curRow?.replaced_new_start) ?? prev;
    return { code: r.code, prev, cur, units: cur === null || base === null ? null : Math.round((cur - base) * 100) / 100, noBill };
  };
  return [...(rooms ?? []).map((r) => line(r, false)), ...(extra ?? []).map((r) => line(r, true))];
}

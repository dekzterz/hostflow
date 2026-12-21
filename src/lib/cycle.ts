import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The month whose bills are being prepared now (Excel cycle: the bill for month M is read on the 24th
 * and issued on the 25th of month M-1, due on the 5th of month M). From 3 days before the meter-read day
 * this is next month. Worked out in the database so every screen agrees.
 */
export async function cycleMonth(supabase: SupabaseClient, propertyId: string, today: string): Promise<string> {
  const { data } = await supabase.rpc("cycle_month", { p_property: propertyId });
  return typeof data === "string" && /^\d{4}-\d{2}/.test(data) ? data.slice(0, 7) : today.slice(0, 7);
}

/** A ?month=YYYY-MM value, or the fallback. `max` caps it (months after the cycle month cannot be opened). */
export function pickMonth(v: unknown, fallback: string, max?: string): string {
  return typeof v === "string" && /^\d{4}-\d{2}$/.test(v) && (!max || v <= max) ? v : fallback;
}

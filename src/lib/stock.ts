import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type StockItem = {
  id: string; name_th: string; name_en: string | null; unit_th: string; unit_en: string | null;
  reorder_point: number; avg_unit_cost: number | null; on_hand: number; reserved: number; available: number;
};

/** Real stock, stock held for bookings, and what is free to use: kept apart on purpose. */
export async function stockItems(supabase: SupabaseClient, propertyId: string): Promise<StockItem[]> {
  const [{ data: items }, { data: levels }] = await Promise.all([
    supabase.from("inventory_items").select("id,name_th,name_en,unit_th,unit_en,reorder_point,avg_unit_cost")
      .eq("property_id", propertyId).eq("active", true).order("name_th"),
    supabase.from("inventory_levels").select("item_id,on_hand,reserved").eq("property_id", propertyId),
  ]);
  const lv = new Map((levels ?? []).map((l) => [l.item_id, l]));
  return (items ?? []).map((i) => {
    const on_hand = Number(lv.get(i.id)?.on_hand ?? 0), reserved = Number(lv.get(i.id)?.reserved ?? 0);
    return { ...i, reorder_point: Number(i.reorder_point), avg_unit_cost: i.avg_unit_cost === null ? null : Number(i.avg_unit_cost), on_hand, reserved, available: on_hand - reserved };
  });
}

export const itemName = (i: { name_th: string; name_en: string | null }, lang: "th" | "en") => (lang === "en" ? i.name_en || i.name_th : i.name_th);
export const unitName = (i: { unit_th: string; unit_en: string | null }, lang: "th" | "en") => (lang === "en" ? i.unit_en || i.unit_th : i.unit_th);
export const fmtQty = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export type Need = { item_id: string; qty: number; name_th: string; name_en: string | null; unit_th: string; unit_en: string | null };
export type WorkRow = {
  reservation_room_id: string; reservation_id: string; room_code: string; check_in_date: string; check_out_date: string;
  guests_count: number; status: string; early_check_in_time: string | null; late_check_out_time: string | null;
  expected_arrival_time: string | null; luggage_storage: boolean; bikes_requested: number;
  preparation_id: string | null; prepared_at: string | null; cleaned_at: string | null; locker_code: string | null; needs: Need[];
};
export type Equip = { kind: "bicycle" | "locker"; id: string; label: string; in_use: boolean; room_code: string | null; loan_id: string | null; assignment_id: string | null; reset_pending: boolean };

export async function workBoard(supabase: SupabaseClient, propertyId: string, from: string, to: string) {
  const { data, error } = await supabase.rpc("work_board", { p_property: propertyId, p_from: from, p_to: to });
  if (error) throw new Error(error.message);
  return (data ?? []) as WorkRow[];
}
export async function equipment(supabase: SupabaseClient, propertyId: string) {
  const { data } = await supabase.rpc("equipment_status", { p_property: propertyId });
  return (data ?? []) as Equip[];
}

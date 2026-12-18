import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export const BOOKING_COLS =
  "id,channel,status,external_uid,check_in_date,check_out_date,adults,children,expected_arrival_time,actual_check_in_at,actual_check_out_at," +
  "early_check_in_time,late_check_out_time,luggage_storage,bikes_requested,gross_amount,channel_fee,expected_net,notes,cancel_reason,guest_count_confirmed," +
  "reservation_rooms(room_id,rooms(code))";

export type BookingRow = {
  id: string; channel: string; status: string; external_uid: string | null; check_in_date: string; check_out_date: string;
  adults: number; children: number; expected_arrival_time: string | null; actual_check_in_at: string | null; actual_check_out_at: string | null;
  early_check_in_time: string | null; late_check_out_time: string | null; luggage_storage: boolean; bikes_requested: number;
  gross_amount: number | null; channel_fee: number; expected_net: number; notes: string | null; cancel_reason: string | null;
  guest_count_confirmed: boolean; reservation_rooms: { room_id: string; rooms: { code: string } | null }[];
};
export type GuestLink = { reservation_id: string; is_primary: boolean; guests: { id: string; full_name: string; nationality: string | null; phone: string | null } | null };

/** Guest names are read separately: people without the "guests" permission simply get none back (database rule). */
export async function guestsFor(supabase: SupabaseClient, ids: string[]) {
  if (!ids.length) return [] as GuestLink[];
  const { data } = await supabase
    .from("reservation_guests")
    .select("reservation_id,is_primary,guests(id,full_name,nationality,phone)")
    .in("reservation_id", ids);
  return (data ?? []) as unknown as GuestLink[];
}

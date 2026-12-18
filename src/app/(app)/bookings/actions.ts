"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { can } from "@/lib/perm";
import { fetchIcal, isAirbnbUrl } from "@/lib/ical";

export type FormState = { error?: string; values?: Record<string, string>; n?: number } | undefined;

async function ctx(perm: string) {
  const c = await requireUser();
  const prop = c.properties[0];
  if (!prop || !can(prop, perm)) return { ...c, prop, denied: true as const };
  return { ...c, prop, denied: false as const };
}
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const MONEY = /^\d{1,9}(\.\d{1,2})?$/;

/** Create or edit a booking. Everything is saved in one database call (all or nothing). */
export async function saveBookingAction(prev: FormState, f: FormData): Promise<FormState> {
  const r = await saveBooking(f);
  // Send back what was typed, so an error never wipes the form.
  const values: Record<string, string> = {};
  f.forEach((v, k) => { if (typeof v === "string" && !k.startsWith("$")) values[k] = v; });
  return { error: r.error, values, n: (prev?.n ?? 0) + 1 };
}

async function saveBooking(f: FormData): Promise<{ error: string }> {
  const { supabase, prop, denied } = await ctx("bookings");
  if (denied) return { error: "forbidden" };
  const gross = str(f, "gross_amount").replace(/,/g, "");
  const fee = str(f, "channel_fee").replace(/,/g, "");
  if ((gross && !MONEY.test(gross)) || (fee && !MONEY.test(fee))) return { error: "money_invalid" };
  const nat = str(f, "nationality");
  if (nat && !/^[A-Za-z]{3}$/.test(nat)) return { error: "nationality_invalid" };
  const id = str(f, "id");
  const name = str(f, "guest_name");
  const payload: Record<string, unknown> = {
    id: id || null,
    channel: str(f, "channel") || "direct",
    room_id: str(f, "room_id"),
    check_in_date: str(f, "check_in_date"),
    check_out_date: str(f, "check_out_date"),
    adults: Number(str(f, "adults") || 1),
    children: Number(str(f, "children") || 0),
    expected_arrival_time: str(f, "expected_arrival_time"),
    early_check_in_time: f.get("early") ? str(f, "early_check_in_time") : "",
    late_check_out_time: f.get("late") ? str(f, "late_check_out_time") : "",
    luggage_storage: f.get("luggage_storage") === "on",
    bikes_requested: Number(str(f, "bikes_requested") || 0),
    gross_amount: gross,
    channel_fee: fee,
    notes: str(f, "notes"),
  };
  if (name && can(prop, "guests")) payload.primary_guest = { full_name: name, nationality: nat, phone: str(f, "phone") };
  const { data, error } = await supabase.rpc("save_reservation", { p_property: prop.property_id, p: payload });
  if (error) return { error: error.message };
  revalidatePath("/bookings");
  redirect(`/bookings/${data}?ok=1`);
}

export async function statusAction(f: FormData) {
  const id = str(f, "id");
  const { supabase, denied } = await ctx("bookings");
  if (denied) redirect(`/bookings/${id}?error=forbidden`);
  const { error } = await supabase.rpc("set_reservation_status", {
    p_reservation: id, p_action: str(f, "action"), p_reason: str(f, "reason") || null,
  });
  if (error) redirect(`/bookings/${id}?error=${encodeURIComponent(error.message)}`);
  redirect(`/bookings/${id}?ok=1`);
}

export async function addGuestAction(f: FormData) {
  const id = str(f, "id");
  const { supabase, denied } = await ctx("guests");
  if (denied) redirect(`/bookings/${id}?error=forbidden`);
  const nat = str(f, "nationality");
  if (nat && !/^[A-Za-z]{3}$/.test(nat)) redirect(`/bookings/${id}?error=nationality_invalid`);
  const { error } = await supabase.rpc("add_co_guest", { p_reservation: id, p_full_name: str(f, "full_name"), p_nationality: nat });
  if (error) redirect(`/bookings/${id}?error=${encodeURIComponent(error.message)}`);
  redirect(`/bookings/${id}?ok=1`);
}

export async function removeGuestAction(f: FormData) {
  const id = str(f, "id");
  const { supabase, denied } = await ctx("guests");
  if (denied) redirect(`/bookings/${id}?error=forbidden`);
  const { error } = await supabase.rpc("remove_co_guest", { p_reservation: id, p_guest: str(f, "guest_id") });
  if (error) redirect(`/bookings/${id}?error=${encodeURIComponent(error.message)}`);
  redirect(`/bookings/${id}?ok=1`);
}

/** Save the private Airbnb calendar link of one room (stored encrypted). */
export async function setIcalAction(f: FormData) {
  const path = "/settings/ical";
  const { supabase, denied } = await ctx("settings");
  if (denied) redirect(`${path}?error=forbidden`);
  const url = str(f, "url");
  if (!isAirbnbUrl(url)) redirect(`${path}?error=ical_not_airbnb`);
  const { error } = await supabase.rpc("set_ical_url", { p_room: str(f, "room_id"), p_url: url });
  if (error) redirect(`${path}?error=${encodeURIComponent(error.message)}`);
  redirect(`${path}?ok=1`);
}

/** Pull every room's Airbnb calendar now. Not real-time: it only runs when someone presses the button. */
export async function syncIcalAction(f: FormData) {
  const back = str(f, "back") === "/settings/ical" ? "/settings/ical" : "/bookings";
  const { supabase, prop, denied } = await ctx("bookings");
  if (denied) redirect(`${back}?error=forbidden`);
  const { data: feeds, error } = await supabase.rpc("ical_feeds_for_sync", { p_property: prop.property_id });
  if (error) redirect(`${back}?error=${encodeURIComponent(error.message)}`);
  const sum = { n: 0, u: 0, c: 0, x: 0, e: 0, f: (feeds ?? []).length };
  for (const feed of (feeds ?? []) as { feed_id: string; url: string }[]) {
    let events = null, problem: string | null = null;
    try { events = await fetchIcal(feed.url); } catch (e) { problem = e instanceof Error ? e.message : String(e); }
    const { data: r, error: e2 } = await supabase.rpc("apply_ical_events", { p_feed: feed.feed_id, p_events: events ?? [], p_error: problem });
    if (problem || e2) { sum.e++; continue; }
    const res = r as { new: number; updated: number; cancelled: number; conflicts: unknown[] };
    sum.n += res.new; sum.u += res.updated; sum.c += res.cancelled; sum.x += res.conflicts.length;
  }
  revalidatePath("/bookings");
  redirect(`${back}?synced=${[sum.f, sum.n, sum.u, sum.c, sum.x, sum.e].join("-")}`);
}

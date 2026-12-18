"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";

const BACKS = ["/work", "/bookings/"];
function backTo(f: FormData) {
  const b = String(f.get("back") ?? "/work");
  return BACKS.some((p) => b === p || (p.endsWith("/") && b.startsWith(p) && /^\/bookings\/[0-9a-f-]{36}$/.test(b))) ? b : "/work";
}
async function run(f: FormData, fn: string, args: Record<string, unknown>) {
  const { supabase } = await requireUser();
  const back = backTo(f);
  const { error } = await supabase.rpc(fn, args);
  revalidatePath(back);
  redirect(`${back}?${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}`);
}
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function prepareAction(f: FormData) { await run(f, "prepare_welcome_set", { p_reservation_room: s(f, "rr") }); }
export async function reversePrepAction(f: FormData) { await run(f, "reverse_welcome_set", { p_preparation: s(f, "prep") }); }
export async function cleanedAction(f: FormData) { await run(f, "mark_room_cleaned", { p_reservation_room: s(f, "rr") }); }
export async function lockerResetAction(f: FormData) { await run(f, "confirm_locker_reset", { p_assignment: s(f, "assignment") }); }
export async function returnBikeAction(f: FormData) { await run(f, "return_bicycle", { p_loan: s(f, "loan") }); }
export async function lendBikeAction(f: FormData) { await run(f, "lend_bicycle", { p_reservation: s(f, "reservation"), p_bicycle: s(f, "bicycle") }); }
export async function addExtraAction(f: FormData) {
  const qty = s(f, "qty");
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(qty)) redirect(`${backTo(f)}?error=qty_invalid`);
  await run(f, "add_welcome_extra", { p_reservation_room: s(f, "rr"), p_item: s(f, "item"), p_qty: Number(qty), p_reason: s(f, "reason") });
}
export async function removeExtraAction(f: FormData) { await run(f, "remove_welcome_extra", { p_extra: s(f, "extra") }); }
export async function assignLockerAction(f: FormData) {
  await run(f, "assign_locker", { p_reservation: s(f, "reservation"), p_locker: s(f, "locker"), p_pin: s(f, "pin") });
}

/** Shows the code on screen only (never in the address bar). Every reveal is written to the audit log. */
export async function revealPinAction(assignment: string): Promise<{ pin?: string; error?: string }> {
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("reveal_locker_pin", { p_assignment: assignment });
  return error ? { error: error.message } : { pin: (data as string | null) ?? "" };
}

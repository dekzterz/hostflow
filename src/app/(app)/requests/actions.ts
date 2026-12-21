"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TABS = ["repairs", "parcels", "news", "door"] as const;
function tabOf(f: FormData) { const t = s(f, "tab"); return (TABS as readonly string[]).includes(t) ? t : "repairs"; }
function done(tab: string, error?: string): never {
  revalidatePath("/requests");
  redirect(`/requests?tab=${tab}&${error ? `error=${encodeURIComponent(error)}` : "ok=1"}`);
}

/** New repair from staff. Photo comes already shrunk on the phone. */
export async function repairCreateAction(payload: { room_id: string; title: string; detail: string; photo_b64?: string; photo_mime?: string }) {
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("repair_create", { p_property: properties[0].property_id, p: payload });
  revalidatePath("/requests");
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function repairUpdateAction(f: FormData) {
  const id = s(f, "id");
  if (!UUID.test(id)) done("repairs", "not found");
  const { supabase } = await requireUser();
  const p: Record<string, string> = {};
  if (s(f, "status")) p.status = s(f, "status");
  if (f.has("staff_note")) p.staff_note = s(f, "staff_note");
  const { error } = await supabase.rpc("repair_update", { p_id: id, p });
  done("repairs", error?.message);
}

export async function repairCostAction(f: FormData) {
  const id = s(f, "id");
  if (!UUID.test(id)) done("repairs", "not found");
  const amount = Number(s(f, "amount"));
  if (!(amount > 0)) done("repairs", "invalid amount");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("repair_cost", { p_id: id, p_amount: amount, p_date: s(f, "date") });
  done("repairs", error?.message);
}

export async function parcelAddAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("parcel_add", { p_property: properties[0].property_id,
    p: { room_id: s(f, "room_id"), carrier: s(f, "carrier"), note: s(f, "note") } });
  done("parcels", error?.message);
}

export async function parcelPickupAction(f: FormData) {
  const id = s(f, "id");
  if (!UUID.test(id)) done("parcels", "not found");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("parcel_pickup", { p_id: id, p_undo: s(f, "undo") === "1" });
  done("parcels", error?.message);
}

export async function announcementSaveAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const id = s(f, "id");
  const { error } = await supabase.rpc("announcement_save", { p_property: properties[0].property_id, p: {
    ...(UUID.test(id) ? { id } : {}), title: s(f, "title"), body: s(f, "body"), starts_on: s(f, "starts_on"), ends_on: s(f, "ends_on"),
    published: s(f, "published") !== "0" } });
  done(tabOf(f), error?.message);
}

export async function doorCodesAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const room = s(f, "room");
  const { error } = await supabase.rpc("door_codes", { p_property: properties[0].property_id,
    p_room: UUID.test(room) ? room : null, p_rotate: s(f, "rotate") === "1" });
  done("door", error?.message);
}

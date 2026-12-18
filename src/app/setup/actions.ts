"use server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";

function fail(code: string): never {
  redirect(`/setup?error=${encodeURIComponent(code)}`);
}

async function ownerContext() {
  const ctx = await requireUser();
  const prop = ctx.properties[0];
  if (!prop || prop.role !== "owner") fail("owner_only");
  return { ...ctx, prop };
}

type Sb = Awaited<ReturnType<typeof requireUser>>["supabase"];
async function already(supabase: Sb, table: string, propertyId: string) {
  const { count } = await supabase.from(table).select("id", { count: "exact", head: true }).eq("property_id", propertyId);
  return (count ?? 0) > 0;
}

export async function createPropertyAction(formData: FormData) {
  const { supabase } = await requireUser();
  const name = String(formData.get("name") ?? "").trim();
  const province = String(formData.get("province") ?? "").trim();
  if (!name) fail("name_required");
  const { data: id, error } = await supabase.rpc("create_property", { p_name: name, p_province: province });
  if (error || !id) fail(error?.message ?? "create_failed");
  const checkIn = String(formData.get("check_in_time") ?? "14:00");
  const checkOut = String(formData.get("check_out_time") ?? "12:00");
  const { error: e2 } = await supabase.from("properties").update({ check_in_time: checkIn, check_out_time: checkOut }).eq("id", id);
  if (e2) fail(e2.message);
  redirect("/setup");
}

export async function saveRoomsAction(formData: FormData) {
  const { supabase, prop } = await ownerContext();
  const codes = formData.getAll("code").map((v) => String(v).trim());
  const maxes = formData.getAll("max_guests").map((v) => Number(v));
  const rows = codes
    .map((code, i) => ({ property_id: prop.property_id, code, max_guests: maxes[i], sort_order: i }))
    .filter((r) => r.code);
  if (!rows.length) fail("room_required");
  if (rows.some((r) => !Number.isInteger(r.max_guests) || r.max_guests < 1 || r.max_guests > 50)) fail("max_guests_invalid");
  if (new Set(rows.map((r) => r.code)).size !== rows.length) fail("room_duplicate");
  // A double tap sends the form twice: if rooms are already saved, just move on.
  if (await already(supabase, "rooms", prop.property_id)) redirect("/setup");
  const { error } = await supabase.from("rooms").insert(rows);
  if (error) fail(error.message);
  redirect("/setup");
}

export async function saveLockersBikesAction(formData: FormData) {
  const { supabase, prop } = await ownerContext();
  const lockers = String(formData.get("lockers") ?? "")
    .split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  const bikes = Number(formData.get("bikes") ?? 0);
  if (new Set(lockers).size !== lockers.length) fail("locker_duplicate");
  if (!Number.isInteger(bikes) || bikes < 0 || bikes > 50) fail("bikes_invalid");
  if ((await already(supabase, "lockers", prop.property_id)) || (await already(supabase, "bicycles", prop.property_id))) redirect("/setup");
  if (lockers.length) {
    const { error } = await supabase.from("lockers").insert(lockers.map((code) => ({ property_id: prop.property_id, code })));
    if (error) fail(error.message);
  }
  if (bikes > 0) {
    const { error } = await supabase.from("bicycles").insert(
      Array.from({ length: bikes }, (_, i) => ({ property_id: prop.property_id, name: `Bike ${i + 1}` })),
    );
    if (error) fail(error.message);
  }
  // Mark the step done even with zero lockers/bikes.
  if (!lockers.length && bikes === 0) redirect("/setup?skip_lockers=1");
  redirect("/setup");
}

const BASES = new Set(["per_guest_per_night", "per_guest_per_stay", "per_room_per_stay"]);

export async function saveWelcomeAction(formData: FormData) {
  const { supabase, prop } = await ownerContext();
  const names = formData.getAll("name_th").map(String);
  const namesEn = formData.getAll("name_en").map(String);
  const unitsTh = formData.getAll("unit_th").map(String);
  const unitsEn = formData.getAll("unit_en").map(String);
  const qtys = formData.getAll("qty").map((v) => Number(v));
  const bases = formData.getAll("basis").map(String);
  if (await already(supabase, "inventory_items", prop.property_id)) redirect("/setup");
  for (let i = 0; i < names.length; i++) {
    const name = names[i].trim();
    if (!name) continue;
    if (!(qtys[i] >= 0) || !BASES.has(bases[i])) fail("rule_invalid");
    const { data: item, error } = await supabase
      .from("inventory_items")
      .insert({ property_id: prop.property_id, name_th: name, name_en: namesEn[i]?.trim() || null, unit_th: unitsTh[i].trim() || "ชิ้น", unit_en: unitsEn[i]?.trim() || null })
      .select("id")
      .single();
    if (error || !item) fail(error?.message ?? "item_failed");
    const { error: e2 } = await supabase
      .from("welcome_rules")
      .insert({ property_id: prop.property_id, item_id: item.id, qty: qtys[i], basis: bases[i] });
    if (e2) fail(e2.message);
  }
  redirect("/setup");
}

export async function finishSetupAction(formData: FormData) {
  const { supabase, prop } = await ownerContext();
  const goLive = String(formData.get("go_live_on") ?? "") || null;
  const { error } = await supabase.rpc("complete_setup", { p_property: prop.property_id, p_go_live: goLive });
  if (error) fail(error.message);
  redirect("/");
}

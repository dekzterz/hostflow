"use server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";

const PATH = "/settings/images";
const SLOTS = new Set(["logo", "logo_en", "cover", "room"]);
const MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

async function ctx() {
  const c = await requireUser();
  const prop = c.properties[0];
  if (!prop || !(prop.role === "owner" || (prop.role === "admin" && prop.permissions?.settings))) redirect(`${PATH}?error=forbidden`);
  return { ...c, prop };
}
const room = (f: FormData) => {
  const r = String(f.get("room") ?? "");
  return /^[0-9a-f-]{36}$/.test(r) ? r : null;
};

export async function saveImageAction(formData: FormData) {
  const { supabase, prop } = await ctx();
  const slot = String(formData.get("slot") ?? "");
  const mime = String(formData.get("mime") ?? "");
  const b64 = String(formData.get("b64") ?? "");
  if (!SLOTS.has(slot) || !MIMES.has(mime)) redirect(`${PATH}?error=invalid%20picture`);
  const { error } = await supabase.rpc("set_property_image", {
    p_property: prop.property_id, p_slot: slot, p_room: slot === "room" ? room(formData) : null, p_mime: mime, p_b64: b64,
  });
  if (error) redirect(`${PATH}?error=${encodeURIComponent(error.message)}`);
  redirect(`${PATH}?ok=1`);
}

export async function removeImageAction(formData: FormData) {
  const { supabase, prop } = await ctx();
  const slot = String(formData.get("slot") ?? "");
  if (!SLOTS.has(slot)) redirect(`${PATH}?error=invalid%20picture`);
  const { error } = await supabase.rpc("remove_property_image", {
    p_property: prop.property_id, p_slot: slot, p_room: slot === "room" ? room(formData) : null,
  });
  if (error) redirect(`${PATH}?error=${encodeURIComponent(error.message)}`);
  redirect(`${PATH}?ok=1`);
}

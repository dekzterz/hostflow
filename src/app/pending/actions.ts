"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

/** A new account asks the owner to join as Admin, Staff/Housekeeping or a monthly tenant. Nothing is visible until the owner approves. */
export async function requestAccessAction(formData: FormData) {
  const supabase = await createClient();
  const w = formData.get("wanted");
  const wanted = w === "admin" ? "admin" : w === "tenant" ? "tenant" : "housekeeping";
  const { error } = await supabase.rpc("request_access", {
    p_full_name: String(formData.get("full_name") ?? "").slice(0, 100),
    p_phone: String(formData.get("phone") ?? "").slice(0, 30),
    p_wanted: wanted,
    p_note: String(formData.get("note") ?? "").slice(0, 300),
    p_room: wanted === "tenant" ? String(formData.get("room") ?? "").slice(0, 20) : null,
  });
  if (error) redirect(`/pending?error=${encodeURIComponent(error.message)}`);
  redirect("/pending?sent=1");
}

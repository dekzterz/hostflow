"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

/** A new account asks the owner to join as Admin or Staff/Housekeeping. Nothing is visible until the owner approves. */
export async function requestAccessAction(formData: FormData) {
  const supabase = await createClient();
  const wanted = formData.get("wanted") === "admin" ? "admin" : "housekeeping";
  const { error } = await supabase.rpc("request_access", {
    p_full_name: String(formData.get("full_name") ?? "").slice(0, 100),
    p_phone: String(formData.get("phone") ?? "").slice(0, 30),
    p_wanted: wanted,
    p_note: String(formData.get("note") ?? "").slice(0, 300),
  });
  if (error) redirect(`/pending?error=${encodeURIComponent(error.message)}`);
  redirect("/pending?sent=1");
}

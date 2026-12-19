"use server";
import { createClient } from "@/lib/supabase/server";

/** Guest submits the check-in form. Runs as a signed-out visitor; the database checks the link token. */
export async function submitCheckin(token: string, payload: unknown): Promise<{ ok: boolean; error?: string }> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { ok: false, error: "link_invalid" };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("checkin_submit", { p_token: token, p: payload });
  if (error) return { ok: false, error: error.message };
  return (data as { ok: boolean }).ok ? { ok: true } : { ok: false, error: "link_invalid" };
}

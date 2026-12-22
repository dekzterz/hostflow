"use server";
import { createClient } from "@/lib/supabase/server";

/** Repair report from the door QR (not verified; the database rate-limits it per room). */
export async function doorRepair(code: string, payload: { title: string; detail: string }): Promise<{ ok: boolean; error?: string }> {
  if (!/^[0-9A-F]{12}$/.test(code)) return { ok: false, error: "link_invalid" };
  const supabase = await createClient();
  if ((await supabase.rpc("tenant_portal_open")).data !== true) return { ok: false, error: "link_invalid" };
  const { data, error } = await supabase.rpc("door_repair", { p_code: code, p: payload });
  if (error) return { ok: false, error: error.message };
  return (data as { ok: boolean }).ok ? { ok: true } : { ok: false, error: "link_invalid" };
}

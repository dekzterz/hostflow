"use server";
import { createClient } from "@/lib/supabase/server";

/** Tenant sends a transfer slip from their bill link. The owner approves it before it counts as paid. */
export async function submitSlip(token: string, payload: unknown): Promise<{ ok: boolean; error?: string; flags?: string[] }> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { ok: false, error: "link_invalid" };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("bill_submit_slip", { p_token: token, p: payload });
  if (error) return { ok: false, error: error.message };
  const r = data as { ok: boolean; flags?: string[] };
  return r.ok ? { ok: true, flags: r.flags } : { ok: false, error: "link_invalid" };
}

/** Tenant reports a repair from their private link (verified: the link belongs to their lease). */
export async function portalRepair(token: string, payload: { title: string; detail: string; photo_b64?: string; photo_mime?: string }): Promise<{ ok: boolean; error?: string }> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { ok: false, error: "link_invalid" };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("portal_repair", { p_token: token, p: payload });
  if (error) return { ok: false, error: error.message };
  return (data as { ok: boolean }).ok ? { ok: true } : { ok: false, error: "link_invalid" };
}


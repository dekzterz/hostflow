"use server";
import { createClient } from "@/lib/supabase/server";

/** Tenant account sends a transfer slip for their own lease. The owner approves it before it counts as paid. */
export async function tenantSlip(payload: unknown): Promise<{ ok: boolean; error?: string; flags?: string[] }> {
  const supabase = await createClient();
  if ((await supabase.rpc("tenant_portal_open")).data !== true) return { ok: false, error: "closed" };
  const { data, error } = await supabase.rpc("tenant_submit_slip", { p: payload });
  if (error) return { ok: false, error: error.message };
  const r = data as { ok: boolean; flags?: string[] };
  return r.ok ? { ok: true, flags: r.flags } : { ok: false, error: "link_invalid" };
}

/** Tenant account reports a repair for their own room. */
export async function tenantRepair(payload: { title: string; detail: string; photo_b64?: string; photo_mime?: string }): Promise<{ ok: boolean; error?: string }> {
  const supabase = await createClient();
  if ((await supabase.rpc("tenant_portal_open")).data !== true) return { ok: false, error: "closed" };
  const { data, error } = await supabase.rpc("tenant_repair", { p: payload });
  if (error) return { ok: false, error: error.message };
  return (data as { ok: boolean }).ok ? { ok: true } : { ok: false, error: "link_invalid" };
}

"use server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";

const PERMS = ["bookings", "guests", "finance_view", "finance_edit", "inventory_edit", "tm30", "locker_pin", "settings"] as const;
const BASES = new Set(["per_guest_per_night", "per_guest_per_stay", "per_room_per_stay"]);

async function ctx(path: string, needOwner = false) {
  const c = await requireUser();
  const prop = c.properties[0];
  const allowed = prop && (prop.role === "owner" || (!needOwner && prop.role === "admin" && prop.permissions?.settings));
  if (!allowed) redirect(`${path}?error=forbidden`);
  return { ...c, prop };
}
const back = (path: string, q: string): never => redirect(`${path}?${q}`);

export async function saveRulesAction(formData: FormData) {
  const path = "/settings/welcome";
  const { supabase, prop } = await ctx(path);
  const ids = formData.getAll("rule_id").map(String);
  const qtys = formData.getAll("qty").map(Number);
  const bases = formData.getAll("basis").map(String);
  const active = new Set(formData.getAll("active").map(String));
  for (let i = 0; i < ids.length; i++) {
    if (!(qtys[i] >= 0) || !BASES.has(bases[i])) back(path, "error=rule_invalid");
    const { error } = await supabase
      .from("welcome_rules")
      .update({ qty: Math.round(qtys[i] * 100) / 100, basis: bases[i], active: active.has(ids[i]) })
      .eq("id", ids[i])
      .eq("property_id", prop.property_id);
    if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  }
  back(path, "ok=1");
}

export async function saveReceiptAction(formData: FormData) {
  const path = "/settings/receipt";
  const { supabase, prop } = await ctx(path);
  const s = (k: string) => String(formData.get(k) ?? "").trim() || null;
  const prefix = (s("receipt_prefix") ?? "RN").toUpperCase();
  if (!/^[A-Z0-9-]{1,8}$/.test(prefix)) back(path, "error=prefix_invalid");
  const { error } = await supabase
    .from("properties")
    .update({ legal_name: s("legal_name"), address: s("address"), phone: s("phone"), tax_id: s("tax_id"), receipt_payee_name: s("receipt_payee_name"), receipt_prefix: prefix })
    .eq("id", prop.property_id);
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

function readPerms(formData: FormData) {
  const picked = new Set(formData.getAll("perm").map(String));
  return Object.fromEntries(PERMS.filter((p) => picked.has(p)).map((p) => [p, true]));
}
function readRole(formData: FormData) {
  return formData.get("role") === "housekeeping" ? "housekeeping" : "admin";
}

export async function addMemberAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase, prop } = await ctx(path, true);
  const { error } = await supabase.rpc("add_member", {
    p_property: prop.property_id, p_email: String(formData.get("email") ?? ""), p_role: readRole(formData), p_permissions: readPerms(formData),
  });
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

export async function updateMemberAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase, prop } = await ctx(path, true);
  const { error } = await supabase.rpc("update_member", {
    p_property: prop.property_id, p_user: String(formData.get("user_id")), p_role: readRole(formData), p_permissions: readPerms(formData),
  });
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

export async function removeMemberAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase, prop } = await ctx(path, true);
  const { error } = await supabase.rpc("remove_member", { p_property: prop.property_id, p_user: String(formData.get("user_id")) });
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

/** Owner approves (as Admin or Staff/Housekeeping) or turns down someone who asked to join. */
export async function decideAccessAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase } = await ctx(path, true);
  const approve = formData.get("decision") === "approve";
  const { error } = await supabase.rpc("decide_access_request", {
    p_id: String(formData.get("request_id") ?? ""), p_approve: approve,
    p_role: approve ? readRole(formData) : null, p_permissions: approve ? readPerms(formData) : {},
  });
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

/** Owner links a tenant's account to their existing lease (or turns the request down). */
export async function decideTenantAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase } = await ctx(path, true);
  const approve = formData.get("decision") === "approve";
  const lease = String(formData.get("lease_id") ?? "");
  if (approve && !lease) back(path, `error=${encodeURIComponent("choose the tenant's current lease")}`);
  const { error } = await supabase.rpc("decide_tenant_request", {
    p_id: String(formData.get("request_id") ?? ""), p_approve: approve, p_lease: approve ? lease : null,
  });
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

/** Owner ends a tenant account's access (for example after move-out). */
export async function revokeTenantAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase } = await ctx(path, true);
  const { error } = await supabase.rpc("revoke_tenant_account", { p_user: String(formData.get("user_id") ?? "") });
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

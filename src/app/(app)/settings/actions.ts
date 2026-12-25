"use server";
import { redirect } from "next/navigation";
import { randomInt } from "node:crypto";
import { requireUser } from "@/lib/session";
import { errorText } from "@/lib/errors";
import { BILL_MSG_KEYS, BILL_MSG_MAX, cleanTemplate, unknownWords } from "@/lib/bill-message";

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

// ---------- Logins made by the Owner (username + temporary password) ----------

export type LoginState = { error?: string; username?: string; password?: string; name?: string };

/** Easy to read aloud and type on a phone: no 0/O, 1/l/I. 12 letters and digits in 3 groups. */
function tempPassword() {
  const A = "abcdefghjkmnpqrstuvwxyz23456789";
  const g = () => Array.from({ length: 4 }, () => A[randomInt(A.length)]).join("");
  return `${g()}-${g()}-${g()}`;
}

export async function createLoginAction(_: LoginState, formData: FormData): Promise<LoginState> {
  const { supabase, prop } = await ctx("/settings/team", true);
  const lang = formData.get("lang") === "en" ? "en" : "th";
  const username = String(formData.get("username") ?? "").trim().toLowerCase();
  const name = String(formData.get("display_name") ?? "").trim();
  if (!name) return { error: lang === "en" ? "Please enter their name" : "กรุณาใส่ชื่อที่ใช้เรียก" };
  const password = tempPassword();
  const { error } = await supabase.rpc("team_create_login", {
    p_property: prop.property_id, p_username: username, p_display_name: name, p_password: password,
    p_role: readRole(formData), p_permissions: readPerms(formData),
  });
  if (error) return { error: errorText(error.message, lang) };
  return { username, password, name };
}

export async function resetLoginAction(_: LoginState, formData: FormData): Promise<LoginState> {
  const { supabase, prop } = await ctx("/settings/team", true);
  const lang = formData.get("lang") === "en" ? "en" : "th";
  const password = tempPassword();
  const { error } = await supabase.rpc("team_reset_login", { p_property: prop.property_id, p_user: String(formData.get("user_id") ?? ""), p_password: password });
  if (error) return { error: errorText(error.message, lang) };
  return { username: String(formData.get("username") ?? ""), password };
}

export async function suspendLoginAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase, prop } = await ctx(path, true);
  const { error } = await supabase.rpc("team_suspend_login", {
    p_property: prop.property_id, p_user: String(formData.get("user_id") ?? ""), p_suspend: formData.get("suspend") === "1",
  });
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  back(path, "ok=1");
}

/** Owner changes a login's username and/or display name. Passwords are never touched here. */
export async function updateLoginAction(formData: FormData) {
  const path = "/settings/team";
  const { supabase, prop } = await ctx(path, true);
  const { error } = await supabase.rpc("team_update_login", {
    p_property: prop.property_id, p_user: String(formData.get("user_id") ?? ""),
    p_username: String(formData.get("username") ?? "").trim().slice(0, 40),
    p_display_name: String(formData.get("display_name") ?? "").trim().slice(0, 60) || null,
  });
  if (error) {
    const msg = /taken/.test(error.message) ? "ชื่อผู้ใช้นี้มีคนใช้แล้ว"
      : /invalid username/.test(error.message) ? "ชื่อผู้ใช้ต้องเป็น a-z 0-9 . _ - ยาว 3-30 ตัว"
      : /invalid/.test(error.message) ? "ชื่อที่แสดงต้องยาว 1-60 ตัวอักษร" : error.message;
    back(path, `error=${encodeURIComponent(msg)}`);
  }
  back(path, "ok=1");
}

/** Bicycles: name, which room they belong to, status, where they are parked, how to use them, and the lock code
 *  (encrypted; written through a function only). One form per bicycle. */
export async function saveBikeAction(formData: FormData) {
  const path = "/settings/bikes";
  const { supabase, prop } = await ctx(path);
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim().slice(0, 60);
  const room = String(formData.get("room") ?? "");
  const status = String(formData.get("status") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id) || !name || !["available", "repair", "inactive"].includes(status) || (room && !/^[0-9a-f-]{36}$/.test(room))) back(path, "error=invalid");
  const { error } = await supabase.from("bicycles").update({
    name, status, room_id: room || null,
    parking: String(formData.get("parking") ?? "").trim().slice(0, 300) || null,
    how_to: String(formData.get("how_to") ?? "").trim().slice(0, 1000) || null,
  }).eq("id", id).eq("property_id", prop.property_id);
  if (error) back(path, `error=${encodeURIComponent(error.message)}`);
  const code = String(formData.get("code") ?? "").trim();
  if (code || formData.get("clear_code")) {
    const r = await supabase.rpc("set_bicycle_code", { p_bike: id, p_code: formData.get("clear_code") ? "" : code });
    if (r.error) back(path, `error=${encodeURIComponent(r.error.message)}`);
  }
  back(path, "ok=1");
}

/** The text that tells a tenant about a bill. Empty or unchanged = the standard text. */
export async function saveBillMessageAction(formData: FormData) {
  const bill = String(formData.get("bill") ?? "");
  const path = "/settings/bill-message";
  const keep = /^[0-9a-f-]{36}$/.test(bill) ? `bill=${bill}&` : "";
  const { supabase, prop } = await ctx(path);
  const vals = Object.fromEntries(BILL_MSG_KEYS.map((k) => [k, cleanTemplate(k, String(formData.get(k) ?? ""))]));
  for (const v of Object.values(vals)) {
    if (v && v.length > BILL_MSG_MAX) back(path, `${keep}error=bill_message_long`);
    if (v && unknownWords(v).length) back(path, `${keep}error=bill_message_word`);
  }
  const { error } = await supabase.from("properties").update(vals).eq("id", prop.property_id);
  if (error) back(path, `${keep}error=${encodeURIComponent(error.message)}`);
  back(path, `${keep}ok=1`);
}

"use server";
// Phase 2B actions: reconciliation, lease rules, contract files and address, room rules,
// billing / late-fee / contract settings, deduction presets, old-bill status.
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { parseMoney } from "@/lib/money";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = (f: FormData, k: string) => (UUID.test(s(f, k)) ? s(f, k) : "00000000-0000-0000-0000-000000000000");
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function backTo(f: FormData) {
  const b = s(f, "back");
  return /^\/(monthly|deposits)(\/[a-z0-9/-]*)?(\?[a-z_]+=[0-9a-z-]+)?(#[a-z0-9-]+)?$/.test(b) ? b : "/monthly";
}
function done(back: string, error?: string): never {
  const [path, hash] = back.split("#");
  revalidatePath(path.split("?")[0]);
  const sep = path.includes("?") ? "&" : "?";
  redirect(`${path}${sep}${error ? `error=${encodeURIComponent(error)}` : "ok=1"}${hash ? `#${hash}` : ""}`);
}
/** "" stays "" (= clear / follow default); bad money -> null */
const money = (v: string) => (v === "" ? "" : parseMoney(v));

// ---------------- reconciliation ----------------
const FIELDS = ["tenant", "monthly_rent", "start_date", "end_date", "occupants", "deposit_amount", "deposit_received", "meter", "room_status", "other"];
const CHOICES = ["hostflow", "excel", "contract", "custom", "later"];

export async function reconDecideAction(f: FormData) {
  const back = backTo(f);
  const field = s(f, "field"), choice = s(f, "choice"), value = s(f, "value");
  if (!FIELDS.includes(field) || !CHOICES.includes(choice)) done(back, "invalid choice");
  if (field === "monthly_rent" || field === "deposit_amount") { if (value && money(value) === null) done(back, "money_invalid"); }
  if ((field === "start_date" || field === "end_date") && value && !DATE.test(value)) done(back, "invalid date");
  if (field === "occupants" && value && !/^\d{1,2}$/.test(value)) done(back, "invalid number");
  const { supabase, properties } = await requireUser();
  const { data, error } = await supabase.rpc("recon_decide", {
    p_property: properties[0].property_id, p_room: s(f, "room"), p_field: field, p_choice: choice,
    p_value: field === "monthly_rent" || field === "deposit_amount" ? (value ? String(money(value)) : "") : value, p_note: s(f, "note"),
  });
  if (error) done(back, error.message);
  if (s(f, "apply") === "1" && choice !== "later") {
    const { error: e2 } = await supabase.rpc("recon_apply", { p_decision: data });
    if (e2) done(back, e2.message);
  }
  done(back);
}

export async function reconApplyAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("recon_apply", { p_decision: id(f, "decision") });
  done(back, error?.message);
}

export async function reconEvidenceAction(f: FormData) {
  const back = backTo(f);
  const ref = s(f, "ref");
  if (!ref) done(back, "please name the contract file");
  for (const k of ["start_date", "end_date"]) if (s(f, k) && !DATE.test(s(f, k))) done(back, "invalid date");
  const data: Record<string, string | number> = {};
  if (s(f, "tenant_name")) data.tenant_name = s(f, "tenant_name").slice(0, 120);
  if (s(f, "start_date")) data.start_date = s(f, "start_date");
  if (s(f, "end_date")) data.end_date = s(f, "end_date");
  for (const k of ["monthly_rent", "deposit_amount"]) {
    if (!s(f, k)) continue;
    const v = money(s(f, k));
    if (v === null || v === "") done(back, "money_invalid");
    data[k] = Number(v);
  }
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("recon_add_evidence", {
    p_property: properties[0].property_id, p_room: s(f, "room"), p_source: "contract", p_ref: ref,
    p_as_of: s(f, "start_date") || null, p_data: data,
  });
  done(back, error?.message);
}

// ---------------- lease ----------------
export async function leaseRulesAction(f: FormData) {
  const back = backTo(f);
  const p: Record<string, unknown> = {};
  for (const k of ["water_mode", "prorate_mode"]) if (f.has(k)) p[k] = s(f, k);
  for (const k of ["water_flat", "water_per_person", "electric_unit_price", "common_fee", "prorate_daily_rate"]) {
    if (!f.has(k)) continue;
    const v = money(s(f, k));
    if (v === null) done(back, "money_invalid");
    p[k] = v;
  }
  if (f.has("occupants")) {
    const o = s(f, "occupants");
    if (o && !/^\d{1,2}$/.test(o)) done(back, "invalid number");
    p.occupants = o;
  }
  if (s(f, "due_day")) p.due_day = String(Math.min(28, Math.max(1, Number(s(f, "due_day")) || 5)));
  const confirm = f.getAll("confirm").map(String).filter((x) => ["start_date", "deposit_amount", "deposit_received", "occupants"].includes(x));
  if (confirm.length) p.confirm = confirm;
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("update_lease_rules", { p_lease: id(f, "lease"), p });
  done(back, error?.message);
}

export async function leaseFactsAction(f: FormData) {
  const back = backTo(f);
  const p: Record<string, string> = {};
  for (const k of ["start_date", "end_date"]) if (f.has(k) && s(f, k) !== s(f, `${k}_was`)) {
    if (s(f, k) && !DATE.test(s(f, k))) done(back, "invalid date");
    p[k] = s(f, k);
  }
  for (const k of ["monthly_rent", "deposit_amount"]) if (f.has(k) && s(f, k) !== s(f, `${k}_was`)) {
    const v = money(s(f, k));
    if (!v) done(back, "money_invalid");
    p[k] = String(v);
  }
  if (f.getAll("confirm").includes("deposit_amount")) p.deposit_amount ??= s(f, "deposit_amount_was");
  if (f.getAll("confirm").includes("start_date")) p.start_date ??= s(f, "start_date_was");
  if (!Object.keys(p).length) done(back, "nothing changed");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("correct_lease_facts", { p_lease: id(f, "lease"), p, p_reason: s(f, "reason") });
  done(back, error?.message);
}

export async function tenantAddressAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("set_tenant_address", { p_guest: id(f, "guest"), p_address: s(f, "address") });
  done(back, error?.message);
}

const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
export async function attachContractAction(f: FormData) {
  const back = backTo(f);
  const file = f.get("file");
  if (!(file instanceof File) || file.size === 0) done(back, "choose a file");
  const fl = file as File;
  if (!FILE_TYPES.includes(fl.type)) done(back, "contract_file_invalid");
  if (fl.size > 10 * 1024 * 1024) done(back, "contract_file_invalid");
  const b64 = Buffer.from(await fl.arrayBuffer()).toString("base64");
  const { supabase } = await requireUser();
  const term = s(f, "term");
  const { error } = await supabase.rpc("attach_lease_file", {
    p_lease: id(f, "lease"), p_term: UUID.test(term) ? term : null, p_mime: fl.type, p_b64: b64, p_file_name: fl.name.slice(0, 120),
  });
  done(back, error?.message);
}

export async function removeContractAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("remove_lease_file", { p_file: id(f, "file"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

// ---------------- rooms and building settings ----------------
export async function roomRulesAction(f: FormData) {
  const back = backTo(f);
  const v: Record<string, unknown> = {};
  for (const k of ["water_flat", "water_per_person", "electric_unit_price", "common_fee", "prorate_daily_rate", "monthly_rent"]) {
    const m = money(s(f, k));
    if (m === null) done(back, "money_invalid");
    v[k] = m === "" ? null : m;
  }
  const wm = s(f, "water_mode"), pm = s(f, "prorate_mode");
  v.water_mode = ["flat", "metered", "per_person", "none"].includes(wm) ? wm : null;
  v.prorate_mode = ["days", "daily_rate", "none"].includes(pm) ? pm : null;
  v.due_day = s(f, "due_day") ? Math.min(28, Math.max(1, Number(s(f, "due_day")) || 5)) : null;
  const { supabase } = await requireUser();
  const { error } = await supabase.from("rooms").update(v).eq("id", id(f, "room"));
  done(back, error?.message);
}

export async function rulesSettingsAction(f: FormData) {
  const back = "/monthly/settings";
  const v: Record<string, unknown> = {};
  for (const k of ["water_per_person", "prorate_daily_rate", "late_fee_per_day", "late_fee_max"]) {
    const m = money(s(f, k));
    if (m === null) done(back, "money_invalid");
    v[k] = m === "" ? null : m;
  }
  const pick = (k: string, ok: string[], dflt: string) => (ok.includes(s(f, k)) ? s(f, k) : dflt);
  v.water_mode_default = pick("water_mode_default", ["flat", "metered", "per_person", "none"], "flat");
  v.prorate_mode = pick("prorate_mode", ["days", "daily_rate", "none"], "days");
  v.partial_month_fees = pick("partial_month_fees", ["full", "half", "days", "none"], "full");
  v.late_fee_mode = pick("late_fee_mode", ["off", "suggest"], "off");
  v.late_fee_grace_days = Math.min(60, Math.max(0, Number(s(f, "late_fee_grace_days")) || 0));
  const bf = s(f, "monthly_billing_from");
  v.monthly_billing_from = /^\d{4}-\d{2}$/.test(bf) ? `${bf}-01` : null;
  v.early_exit_forfeit = s(f, "early_exit_forfeit") === "on";
  v.contract_landlord_name = s(f, "contract_landlord_name").slice(0, 120) || null;
  v.contract_landlord_address = s(f, "contract_landlord_address").slice(0, 300) || null;
  v.contract_place = s(f, "contract_place").slice(0, 120) || null;
  v.contract_term_months = Math.min(60, Math.max(1, Number(s(f, "contract_term_months")) || 3));
  v.contract_notice_days = Math.min(365, Math.max(0, Number(s(f, "contract_notice_days")) || 30));
  v.utility_notice_day = s(f, "utility_notice_day") ? Math.min(31, Math.max(1, Number(s(f, "utility_notice_day")) || 25)) : null;
  const clamp = (k: string, lo: number, hi: number, dflt: number) => {
    const x = Number(s(f, k));
    return s(f, k) === "" || !Number.isFinite(x) ? dflt : Math.min(hi, Math.max(lo, x));
  };
  v.meter_read_day = Math.round(clamp("meter_read_day", 1, 28, 24));
  v.meter_photo_keep_months = Math.round(clamp("meter_photo_keep_months", 1, 120, 24));
  v.meter_high_factor = clamp("meter_high_factor", 1.1, 20, 2);
  v.meter_low_factor = clamp("meter_low_factor", 0, 0.95, 0.3);
  v.meter_max_units = Math.round(clamp("meter_max_units", 1, 100000, 2000));
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.from("properties").update(v).eq("id", properties[0].property_id);
  done(back, error?.message);
}

export async function presetAction(f: FormData) {
  const back = "/monthly/settings/deductions";
  const { supabase, properties } = await requireUser();
  if (s(f, "op") === "off" || s(f, "op") === "on") {
    const { error } = await supabase.from("deposit_deduction_presets").update({ active: s(f, "op") === "on" }).eq("id", id(f, "preset"));
    done(back, error?.message);
  }
  const amt = money(s(f, "amount"));
  if (!amt) done(back, "money_invalid");
  if (!s(f, "name_th")) done(back, "please describe the line");
  const { error } = await supabase.from("deposit_deduction_presets").insert({
    property_id: properties[0].property_id, name_th: s(f, "name_th").slice(0, 80), name_en: s(f, "name_en").slice(0, 80) || null, amount: amt,
  });
  done(back, error?.message);
}

// ---------------- old bills ----------------
export async function legacyStatusAction(f: FormData) {
  const back = backTo(f);
  const st = s(f, "status");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("legacy_bill_set_status", { p_bill: id(f, "bill"), p_status: st, p_note: s(f, "note") });
  done(back, error?.message);
}

/** "ข้อมูลรอตรวจสอบ": mark checked with a note, or open again. Never changes the data itself. */
export async function reviewItemAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("review_item_set", { p_item: id(f, "item"), p_checked: s(f, "checked") === "1", p_note: s(f, "note") });
  done(back, error?.message);
}

// ---------------- สัญญาและเอกสาร (room documents) ----------------
const DOC_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document"];
/** Add the original contract file to a room. A PDF opens on the web; a Word file is kept as is for download. */
export async function roomDocumentAddAction(f: FormData) {
  const back = backTo(f);
  const file = f.get("file");
  if (!(file instanceof File) || file.size === 0) done(back, "choose a file");
  const fl = file as File;
  if (!DOC_TYPES.includes(fl.type) || fl.size > 10 * 1024 * 1024) done(back, "contract_file_invalid");
  const pdf = f.get("pdf");
  const pf = pdf instanceof File && pdf.size > 0 ? pdf : null;
  if (pf && (pf.type !== "application/pdf" || pf.size > 10 * 1024 * 1024)) done(back, "contract_file_invalid");
  const { supabase, properties } = await requireUser();
  const d = (k: string) => (DATE.test(s(f, k)) ? s(f, k) : "");
  const { error } = await supabase.rpc("room_document_add", {
    p_property: properties[0].property_id,
    p: {
      room: s(f, "room"), category: s(f, "category") || "current", title: s(f, "title"), tenant_name: s(f, "tenant_name"),
      period_from: d("period_from"), period_to: d("period_to"), monthly_rent: money(s(f, "monthly_rent")) ?? "",
      deposit_amount: money(s(f, "deposit_amount")) ?? "", lease_id: UUID.test(s(f, "lease")) ? s(f, "lease") : "", note: s(f, "note"),
      original: { mime: fl.type, name: fl.name.slice(0, 200), b64: Buffer.from(await fl.arrayBuffer()).toString("base64") },
      pdf: pf ? { mime: "application/pdf", b64: Buffer.from(await pf.arrayBuffer()).toString("base64") } : null,
    },
  });
  done(back, error?.message);
}

/** Owner: move a document to another group, or hide it with a reason (never deleted). */
export async function roomDocumentSetAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("room_document_set", { p_doc: id(f, "doc"), p_category: s(f, "category"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

/** Edit a document's details: title, tenant, dates, money, note, group, room (moves it), owner-only flag. */
export async function roomDocumentUpdateAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const d = (k: string) => (DATE.test(s(f, k)) ? s(f, k) : "");
  const p: Record<string, unknown> = {
    title: s(f, "title"), tenant_name: s(f, "tenant_name"), period_from: d("period_from"), period_to: d("period_to"),
    monthly_rent: money(s(f, "monthly_rent")) ?? "", deposit_amount: money(s(f, "deposit_amount")) ?? "", note: s(f, "note"),
    category: s(f, "category"),
  };
  if (s(f, "room")) p.room = s(f, "room");
  if (f.has("restricted_set")) p.restricted = s(f, "restricted") === "1";
  const { error } = await supabase.rpc("room_document_update", { p_doc: id(f, "doc"), p });
  done(back, error?.message);
}

/** Upload a new file instead of the old one. The old file is kept in the history, not deleted. */
export async function roomDocumentReplaceAction(f: FormData) {
  const back = backTo(f);
  const file = f.get("file");
  if (!(file instanceof File) || file.size === 0) done(back, "choose a file");
  const fl = file as File;
  if (!DOC_TYPES.includes(fl.type) || fl.size > 10 * 1024 * 1024) done(back, "contract_file_invalid");
  const pdf = f.get("pdf");
  const pf = pdf instanceof File && pdf.size > 0 ? pdf : null;
  if (pf && (pf.type !== "application/pdf" || pf.size > 10 * 1024 * 1024)) done(back, "contract_file_invalid");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("room_document_replace", {
    p_doc: id(f, "doc"),
    p: {
      original: { mime: fl.type, name: fl.name.slice(0, 200), b64: Buffer.from(await fl.arrayBuffer()).toString("base64") },
      pdf: pf ? { mime: "application/pdf", b64: Buffer.from(await pf.arrayBuffer()).toString("base64") } : null,
    },
  });
  done(back, error?.message);
}

/** Move a document to the trash (reason needed) or restore it from the trash. */
export async function roomDocumentTrashAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("room_document_trash", { p_doc: id(f, "doc"), p_reason: s(f, "reason"), p_restore: s(f, "restore") === "1" });
  done(back, error?.message);
}

// ---------------- back bills (บิลย้อนหลัง): owner only, checked again in the database ----------------
const LEGACY_FIELDS = ["tenant_name", "tenant_address", "rent", "water", "electric_prev", "electric_curr", "electric_amount", "common_fee"] as const;
const MONEY_FIELDS = new Set(["rent", "water", "electric_prev", "electric_curr", "electric_amount", "common_fee"]);
function legacyFields(f: FormData) {
  const p: Record<string, string> = {};
  for (const k of LEGACY_FIELDS) {
    if (!f.has(k)) continue;
    const v = s(f, k);
    if (MONEY_FIELDS.has(k)) {
      const m = v.replace(/[,\s฿]/g, "");
      if (m !== "" && !/^\d{1,10}(\.\d{1,2})?$/.test(m)) return null; // 0 is allowed (e.g. no water this month); "" = not on the bill
      p[k] = m;
    } else p[k] = v;
  }
  return p;
}

export async function legacyUpdateAction(f: FormData) {
  const back = backTo(f);
  const p = legacyFields(f);
  if (!p) done(back, "please enter numbers only");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("legacy_bill_update", { p_bill: id(f, "bill"), p, p_reason: s(f, "reason") });
  done(back, error?.message);
}

export async function legacyCreateAction(f: FormData) {
  const back = backTo(f);
  const month = s(f, "month");
  const p = legacyFields(f);
  if (!p) done(back, "please enter numbers only");
  if (!/^\d{4}-\d{2}$/.test(month)) done(back, "please enter numbers only");
  const { supabase, properties } = await requireUser();
  const { data, error } = await supabase.rpc("legacy_bill_create", {
    p_property: properties[0].property_id, p_room: s(f, "room"), p_month: `${month}-01`, p, p_reason: s(f, "reason"),
  });
  if (error) done(back, error.message);
  done(`/monthly/history/${data}`);
}

export async function legacyIssueAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("legacy_bill_issue", { p_bill: id(f, "bill") });
  done(back, error?.message);
}

export async function legacyDiscardAction(f: FormData) {
  const back = backTo(f);
  const month = s(f, "month");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("legacy_bill_discard", { p_bill: id(f, "bill") });
  if (error) done(back, error.message);
  done(/^\d{4}-\d{2}$/.test(month) ? `/monthly/bills?month=${month}` : "/monthly/bills");
}

export async function legacyPayAction(f: FormData) {
  const back = backTo(f);
  const amount = parseMoney(s(f, "amount"));
  const on = s(f, "paid_on");
  if (amount === null || amount === "" || !DATE.test(on)) done(back, "please enter the amount received");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("legacy_payment_record", {
    p_bill: id(f, "bill"), p_amount: Number(amount), p_paid_on: on, p_method: s(f, "method"), p_evidence: s(f, "evidence"),
  });
  done(back, error?.message);
}

export async function legacyPayVoidAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("legacy_payment_void", { p_payment: id(f, "payment"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

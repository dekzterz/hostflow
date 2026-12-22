"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { parseMoney } from "@/lib/money";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = (f: FormData, k: string) => (UUID.test(s(f, k)) ? s(f, k) : "00000000-0000-0000-0000-000000000000");

/** Only return to pages inside the monthly area. */
function backTo(f: FormData) {
  const b = s(f, "back");
  return /^\/(monthly|deposits)(\/[a-z0-9/-]*)?(\?[a-z]+=[0-9a-z-]+)?$/.test(b) ? b : "/monthly";
}
function done(back: string, error?: string, extra = ""): never {
  revalidatePath(back.split("?")[0]);
  const sep = back.includes("?") ? "&" : "?";
  redirect(`${back}${sep}${error ? `error=${encodeURIComponent(error)}` : "ok=1"}${extra}`);
}
const money = (v: string) => (v === "" ? "" : parseMoney(v) ?? "bad");

export async function createLeaseAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const fields = ["monthly_rent", "deposit_amount", "deposit_paid", "water_flat", "common_fee", "electric_unit_price", "read_electric", "read_water"];
  const m: Record<string, string> = {};
  for (const k of fields) {
    const v = money(s(f, k));
    if (v === "bad") redirect(`/monthly/new?room=${s(f, "room_id")}&error=money_invalid`);
    m[k] = v as string;
  }
  const co = s(f, "co_tenants").split("\n").map((x) => x.trim()).filter(Boolean).map((full_name) => ({ full_name }));
  const { data, error } = await supabase.rpc("create_lease", {
    p_property: properties[0].property_id,
    p: {
      room_id: s(f, "room_id"), start_date: s(f, "start_date"), end_date: s(f, "end_date"),
      monthly_rent: m.monthly_rent, deposit_amount: m.deposit_amount || "0", due_day: s(f, "due_day"),
      water_mode: s(f, "water_mode"), water_flat: m.water_flat, common_fee: m.common_fee,
      electric_unit_price: m.electric_unit_price, note: s(f, "note"),
      tenant: { full_name: s(f, "full_name"), phone: s(f, "phone"), nationality: s(f, "nationality") },
      co_tenants: co,
      move_in_readings: { electric: m.read_electric, water: m.read_water },
      ...(m.deposit_paid ? { deposit_received: { amount: m.deposit_paid, method: s(f, "deposit_method") || "transfer", received_on: s(f, "deposit_on") || s(f, "start_date") } } : {}),
    },
  });
  if (error) redirect(`/monthly/new?room=${s(f, "room_id")}&error=${encodeURIComponent(error.message)}`);
  // head count drives per-person water; the lease is saved even if this step fails, so report it on the lease page
  const occ = Number(s(f, "occupants"));
  let extra = "ok=1";
  if (Number.isInteger(occ) && occ >= 1 && occ <= 20) {
    const { error: e2 } = await supabase.rpc("update_lease_rules", { p_lease: data, p: { occupants: String(occ) } });
    if (e2) extra = `error=${encodeURIComponent(e2.message)}`;
  }
  revalidatePath("/monthly");
  redirect(`/monthly/lease/${data}?${extra}`);
}

export async function renewLeaseAction(f: FormData) {
  const back = backTo(f);
  const rent = money(s(f, "monthly_rent"));
  if (rent === "bad") done(back, "money_invalid");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("renew_lease", {
    p_lease: id(f, "lease"), p_end: s(f, "end_date") || null, p_rent: rent || null, p_note: s(f, "note"),
  });
  done(back, error?.message);
}

export async function noticeAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("give_notice", { p_lease: id(f, "lease"), p_move_out: s(f, "move_out_date") });
  done(back, error?.message);
}

export async function moveOutAction(f: FormData) {
  const back = backTo(f);
  const e = money(s(f, "read_electric")), w = money(s(f, "read_water"));
  if (e === "bad" || w === "bad") done(back, "money_invalid");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("move_out", {
    p_lease: id(f, "lease"),
    p: { move_out_date: s(f, "move_out_date"), readings: { electric: e, water: w }, inspection_note: s(f, "inspection_note"), reason: s(f, "reason") },
  });
  done(back, error?.message);
}

export async function saveReadingsAction(f: FormData) {
  const month = s(f, "month");
  const back = /^\d{4}-\d{2}$/.test(month) ? `/monthly/meters?month=${month}` : "/monthly/meters";
  const rows: { room_id: string; kind: string; reading: string; reason: string }[] = [];
  for (const [k, v] of f.entries()) {
    const m = /^r_(electric|water)_([0-9a-f-]{36})$/.exec(k);
    if (!m || String(v).trim() === "") continue;
    const val = parseMoney(String(v));
    if (val === null) done(back, "money_invalid");
    rows.push({ room_id: m[2], kind: m[1], reading: val, reason: s(f, `why_${m[1]}_${m[2]}`) });
  }
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("record_meter_readings", { p_property: properties[0].property_id, p_month: `${month}-01`, p: rows });
  done(back, error?.message);
}

export async function generateBillsAction(f: FormData) {
  const month = s(f, "month");
  const back = `/monthly/bills?month=${/^\d{4}-\d{2}$/.test(month) ? month : ""}`;
  const { supabase, properties } = await requireUser();
  const { data, error } = await supabase.rpc("generate_bills", { p_property: properties[0].property_id, p_month: `${month}-01` });
  done(back, error?.message, data ? `&made=${data.created}&skip=${data.skipped}&review=${data.needs_review}` : "");
}

export async function issueBillAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("issue_invoice", { p_invoice: id(f, "invoice"), p_issue_date: s(f, "issue_date") || null, p_reason: s(f, "reason") || null });
  done(back, error?.message);
}

/** Issue every draft bill of the month that has no warning, all with the date the owner picked (today if none). */
export async function issueAllAction(f: FormData) {
  const month = s(f, "month");
  const back = `/monthly/bills?month=${/^\d{4}-\d{2}$/.test(month) ? month : ""}`;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(s(f, "issue_date")) ? s(f, "issue_date") : null;
  const reason = s(f, "reason") || null;
  const { supabase, properties } = await requireUser();
  const { data: drafts } = await supabase.from("invoices").select("id").eq("property_id", properties[0].property_id)
    .eq("status", "draft").eq("kind", "monthly").eq("source", "hostflow").eq("period_month", `${month}-01`).is("needs_review", null);
  for (const d of drafts ?? []) {
    const { error } = await supabase.rpc("issue_invoice", { p_invoice: d.id, p_issue_date: date, p_reason: reason });
    if (error) done(back, error.message);
  }
  done(back);
}

export async function refreshBillAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("refresh_bill", { p_invoice: id(f, "invoice") });
  done(back, error?.message);
}

export async function addLineAction(f: FormData) {
  const back = backTo(f);
  const amt = parseMoney(s(f, "amount"));
  if (!amt) done(back, "money_invalid");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("add_bill_line", { p_invoice: id(f, "invoice"), p_kind: s(f, "kind"), p_description: s(f, "description"), p_amount: amt });
  done(back, error?.message);
}

export async function removeLineAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("remove_bill_line", { p_line: id(f, "line") });
  done(back, error?.message);
}

export async function voidBillAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("void_invoice", { p_invoice: id(f, "invoice"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

export async function reissueBillAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("reissue_invoice", { p_invoice: id(f, "invoice") });
  if (error) done(back, error.message);
  revalidatePath("/monthly");
  redirect(`/monthly/bill/${data}?ok=1`);
}

export async function leasePaymentAction(f: FormData) {
  const back = backTo(f);
  const amt = parseMoney(s(f, "amount"));
  if (!amt) done(back, "money_invalid");
  const inv = f.getAll("invoice_ids").map(String).filter((x) => UUID.test(x));
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("record_lease_payment", {
    p_lease: id(f, "lease"),
    p: { amount: amt, method: s(f, "method"), received_on: s(f, "received_on"), reference: s(f, "reference"), note: s(f, "note"),
         idempotency_key: s(f, "idem"), ...(inv.length ? { invoice_ids: inv } : {}) },
  });
  done(back, error?.message);
}

export async function voidLeasePaymentAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("void_payment", { p_payment: id(f, "payment"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

export async function receiptAction(f: FormData) {
  const back = backTo(f);
  const lang = s(f, "lang") === "en" ? "en" : "th";
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("issue_receipt_on", {
    p_payment: id(f, "payment"), p_lang: lang, p_issued_on: s(f, "issued_on") || null, p_reason: s(f, "reason") || null,
  });
  if (error || !UUID.test(String(data))) done(back, error?.message ?? "not found");
  redirect(`/receipt/${data}?lang=${lang}`);
}

export async function depositAction(f: FormData) {
  const back = backTo(f);
  const amt = parseMoney(s(f, "amount"));
  if (!amt) done(back, "money_invalid");
  const op = s(f, "op");
  // "charge" = cleaning / damage taken from the deposit without a bill (kept as other income)
  const fn = { receive: "deposit_receive", deduct: "deposit_deduct", refund: "deposit_refund", forfeit: "deposit_forfeit", charge: "deposit_forfeit" }[op];
  if (!fn) done(back, "not found");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc(fn, {
    p_lease: id(f, "lease"),
    p: { amount: amt, kind: s(f, "kind") || "security", method: s(f, "method"), received_on: s(f, "date"), entry_date: s(f, "date"),
         invoice_id: s(f, "invoice_id") || null, note: s(f, "note"), idempotency_key: s(f, "idem"), charge: op === "charge" },
  });
  done(back, error?.message);
}

export async function depositReverseAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("deposit_reverse", { p_entry: id(f, "entry"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

export async function billLinkAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("create_bill_link", { p_lease: id(f, "lease"), p_days: Number(s(f, "days")) || 120 });
  if (error) done(back, error.message);
  // The raw token is shown once (fragment is never sent to the server or logged).
  done(back, undefined, `#newlink=bill.${data.token}`);
}

export async function revokeBillLinkAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("revoke_bill_link", { p_link: id(f, "link") });
  done(back, error?.message);
}

export async function checkinLinkAction(f: FormData) {
  const back = s(f, "back").startsWith("/bookings/") && /^\/bookings\/[0-9a-f-]{36}$/.test(s(f, "back")) ? s(f, "back") : backTo(f);
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("create_checkin_link", {
    p_kind: s(f, "kind") === "monthly" ? "monthly" : "daily", p_stay: id(f, "stay"), p_guests: Number(s(f, "guests")) || 1, p_days: Number(s(f, "days")) || 7,
  });
  if (error) done(back, error.message);
  done(back, undefined, `#newlink=checkin.${data.token}`);
}

export async function revokeCheckinLinkAction(f: FormData) {
  const back = s(f, "back").startsWith("/bookings/") && /^\/bookings\/[0-9a-f-]{36}$/.test(s(f, "back")) ? s(f, "back") : backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("revoke_checkin_link", { p_link: id(f, "link") });
  done(back, error?.message);
}

export async function slipReviewAction(f: FormData) {
  const back = backTo(f);
  const amt = s(f, "amount") ? parseMoney(s(f, "amount")) : null;
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("slip_review", {
    p_slip: id(f, "slip"), p_approve: s(f, "decision") === "approve", p_reason: s(f, "reason") || null, p_amount: amt,
  });
  done(back, error?.message);
}

export async function saveBillingSettingsAction(f: FormData) {
  const back = "/monthly/settings";
  const vals: Record<string, string | null> = {};
  for (const k of ["electric_unit_price", "water_unit_price", "water_flat_fee", "common_fee"]) {
    const v = money(s(f, k));
    if (v === "bad") done(back, "money_invalid");
    vals[k] = v || null;
  }
  const pay_to = [0, 1, 2].map((i) => ({ bank: s(f, `bank_${i}`), account_name: s(f, `acc_name_${i}`), account_no: s(f, `acc_no_${i}`) }))
    .filter((x) => x.bank || x.account_no);
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.from("properties").update({
    ...vals, bill_due_day: Math.min(28, Math.max(1, Number(s(f, "bill_due_day")) || 5)), bill_note: s(f, "bill_note") || null,
    invoice_prefix: (s(f, "invoice_prefix").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 8)) || "INV",
    pay_to,
  }).eq("id", properties[0].property_id);
  done(back, error?.message);
}

/** House rules and guest guide for the check-in link (Settings → กฎและคู่มือที่พัก). */
export async function saveGuestGuideAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.from("properties").update({
    house_rules_th: s(f, "house_rules_th") || null, house_rules_en: s(f, "house_rules_en") || null,
    guest_guide_th: s(f, "guest_guide_th").slice(0, 4000) || null, guest_guide_en: s(f, "guest_guide_en").slice(0, 4000) || null,
  }).eq("id", properties[0].property_id);
  done("/settings/guide", error?.message);
}

export async function setRoomModeAction(f: FormData) {
  const back = "/monthly/settings/rooms";
  const rent = money(s(f, "monthly_rent"));
  if (rent === "bad") done(back, "money_invalid");
  const { supabase } = await requireUser();
  const sw = s(f, "switches") === "1" ? { meter_enabled: s(f, "meter_enabled") === "on", billing_enabled: s(f, "billing_enabled") === "on" } : {};
  const { error } = await supabase.from("rooms").update({ rental_mode: s(f, "mode"), monthly_rent: rent || null, ...sw }).eq("id", id(f, "room"));
  done(back, error?.message);
}

/** Daily stay: make (or open) the booking's invoice, then go to it. */
export async function bookingInvoiceAction(f: FormData) {
  const res = id(f, "res");
  const back = `/bookings/${res}`;
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("create_booking_invoice", { p_reservation: res });
  if (error) done(back, error.message);
  redirect(`/monthly/bill/${data}`);
}

"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { parseMoney } from "@/lib/money";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Only return to pages inside the app (never an outside address). */
function backTo(f: FormData) {
  const b = s(f, "back");
  return b === "/money" || /^\/money\?month=\d{4}-\d{2}$/.test(b) || /^\/bookings\/[0-9a-f-]{36}$/.test(b) ? b : "/money";
}
function done(back: string, error?: string, extra = ""): never {
  revalidatePath(back.split("?")[0]);
  const sep = back.includes("?") ? "&" : "?";
  redirect(`${back}${sep}${error ? `error=${encodeURIComponent(error)}` : "ok=1"}${extra}`);
}

export async function recordPaymentAction(f: FormData) {
  const back = backTo(f);
  const amount = parseMoney(s(f, "amount"));
  if (!amount) done(back, "money_invalid");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("record_payment", {
    p_reservation: s(f, "reservation"),
    p: {
      kind: s(f, "kind"), method: s(f, "method"), amount, received_on: s(f, "received_on"),
      reference: s(f, "reference"), note: s(f, "note"), idempotency_key: s(f, "idem"),
      allow_duplicate: f.get("allow_duplicate") === "on",
    },
  });
  done(back, error?.message, error?.message === "possible duplicate payment" ? "#pay" : "");
}

export async function voidPaymentAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("void_payment", { p_payment: s(f, "payment"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

export async function issueReceiptAction(f: FormData) {
  const back = backTo(f);
  const lang = s(f, "lang") === "en" ? "en" : "th";
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("issue_receipt", { p_payment: s(f, "payment"), p_lang: lang });
  if (error || !UUID.test(String(data))) done(back, error?.message ?? "not found");
  revalidatePath(back);
  redirect(`/receipt/${data}?lang=${lang}`);
}

export async function voidReceiptAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("void_receipt", { p_receipt: s(f, "receipt"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

export async function recordExpenseAction(f: FormData) {
  const amount = parseMoney(s(f, "amount"));
  const date = s(f, "occurred_on");
  const back = /^\d{4}-\d{2}/.test(date) ? `/money?month=${date.slice(0, 7)}` : "/money";
  if (!amount) redirect(`/money/expense?error=money_invalid`);
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("record_expense", {
    p_property: properties[0].property_id,
    p: { category: s(f, "category"), amount, occurred_on: date, note: s(f, "note"), idempotency_key: s(f, "idem"), room_id: s(f, "room_id") },
  });
  if (error) redirect(`/money/expense?error=${encodeURIComponent(error.message)}`);
  done(back);
}

/** Several expenses of one day in one go (e.g. electricity, water, internet at month end). Each row is its own expense. */
export async function recordExpensesAction(f: FormData) {
  const date = s(f, "occurred_on");
  const back = /^\d{4}-\d{2}/.test(date) ? `/money?month=${date.slice(0, 7)}` : "/money";
  const rows: { category: string; amount: string; note: string }[] = [];
  for (const [k, v] of f.entries()) {
    const m = /^amt_([a-z_]+)$/.exec(k);
    if (!m || String(v).trim() === "") continue;
    const amount = parseMoney(String(v));
    if (!amount) redirect(`/money/expense?error=money_invalid`);
    rows.push({ category: m[1], amount, note: s(f, `note_${m[1]}`) });
  }
  if (rows.length === 0) redirect(`/money/expense?error=money_invalid`);
  const { supabase, properties } = await requireUser();
  let saved = 0;
  for (const r of rows) {
    const { error } = await supabase.rpc("record_expense", {
      p_property: properties[0].property_id,
      p: { ...r, occurred_on: date, idempotency_key: s(f, `idem_${r.category}`), room_id: "" },
    });
    if (error) redirect(`/money/expense?error=${encodeURIComponent(error.message)}&saved=${saved}`);
    saved++;
  }
  done(back);
}

export async function voidExpenseAction(f: FormData) {
  const back = backTo(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("void_expense", { p_txn: s(f, "txn"), p_reason: s(f, "reason") });
  done(back, error?.message);
}

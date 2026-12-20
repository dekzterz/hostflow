"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { parseMoney } from "@/lib/money";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
function back(month: string, error?: string): never {
  revalidatePath("/report/electric");
  const m = /^\d{4}-\d{2}$/.test(month) ? month : "";
  redirect(`/report/electric?month=${m}&${error ? `error=${encodeURIComponent(error)}` : "ok=1"}`);
}

/** Utility (PEA) bill of a month: main-meter units + amount = actual electricity cost. Replacing one needs a reason. */
export async function saveUtilityBillAction(f: FormData) {
  const month = s(f, "month");
  if (!/^\d{4}-\d{2}$/.test(month)) back(month, "invalid date");
  const amount = parseMoney(s(f, "amount"));
  const units = s(f, "units") ? parseMoney(s(f, "units")) : "";
  const main = s(f, "main_reading") ? parseMoney(s(f, "main_reading")) : "";
  if (amount === null || units === null || main === null) back(month, "money_invalid");
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("save_utility_bill", {
    p_property: properties[0].property_id,
    p: { month: `${month}-01`, amount, units, main_reading: main, period_from: s(f, "period_from"), period_to: s(f, "period_to"),
         note: s(f, "note").slice(0, 300), reason: s(f, "reason").slice(0, 300) },
  });
  back(month, error?.message);
}

export async function voidUtilityBillAction(f: FormData) {
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("void_utility_bill", { p_bill: s(f, "bill"), p_reason: s(f, "reason") });
  back(s(f, "month"), error?.message);
}

/** Estimate cost per unit (used only when the month has no utility bill with units). */
export async function saveCostRateAction(f: FormData) {
  const month = s(f, "month");
  const v = s(f, "electric_cost_rate");
  const rate = v === "" ? null : parseMoney(v);
  if (v !== "" && rate === null) back(month, "money_invalid");
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.from("properties").update({ electric_cost_rate: rate }).eq("id", properties[0].property_id);
  back(month, error?.message);
}

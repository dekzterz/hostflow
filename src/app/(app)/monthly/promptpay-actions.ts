"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";

const back = "/monthly/settings";
const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
function done(error?: string): never {
  revalidatePath(back);
  redirect(`${back}?${error ? `error=${encodeURIComponent(error)}` : "ok=1"}#promptpay`);
}

/** Save (or clear) the PromptPay number and receiver name. Saving a new number removes the confirmation. */
export async function setPromptPayAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const clear = s(f, "op") === "clear";
  const { error } = await supabase.rpc("set_promptpay", {
    p_property: properties[0].property_id,
    p_id: clear ? "" : s(f, "promptpay_id"),
    p_name: clear ? "" : s(f, "promptpay_name"),
  });
  done(error?.message);
}

/** Owner confirms after scanning the 1-baht test QR with their own bank app. */
export async function confirmPromptPayAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("confirm_promptpay", { p_property: properties[0].property_id, p_id: s(f, "promptpay_id") });
  done(error?.message);
}

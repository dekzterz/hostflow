"use server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";

const KEY = /^[a-z0-9][a-z0-9:_-]{0,79}$/;
const TABS = new Set(["todo", "unread", "done", "all"]);

/** Mark alerts read / unread or done / not done. Back to the same tab afterwards. */
export async function setAlertStateAction(formData: FormData) {
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  const tab = String(formData.get("tab") ?? "todo");
  const back = `/notifications?tab=${TABS.has(tab) ? tab : "todo"}`;
  const keys = formData.getAll("key").map(String).filter((k) => KEY.test(k)).slice(0, 50);
  const flag = (v: FormDataEntryValue | null) => (v === "1" ? true : v === "0" ? false : null);
  const read = flag(formData.get("read"));
  const done = flag(formData.get("done"));
  if (!prop || !keys.length || (read === null && done === null)) redirect(`${back}&error=invalid`);
  const { error } = await supabase.rpc("set_notification_state", { p_property: prop.property_id, p_keys: keys, p_read: read, p_done: done });
  if (error) redirect(`${back}&error=save_failed`);
  redirect(back);
}

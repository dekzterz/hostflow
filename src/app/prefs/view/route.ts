import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** Remember card or table view on the room board (cookie for this device, and the account when signed in). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const v = url.searchParams.get("v") === "table" ? "table" : "cards";
  const next = url.searchParams.get("next") ?? "/monthly";
  const safe = next.startsWith("/") && !next.startsWith("//") ? next : "/monthly";
  const res = NextResponse.redirect(new URL(safe, url.origin));
  res.cookies.set("hf-view", v, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    if (data.user) await supabase.rpc("set_my_ui_prefs", { p: { view: v } });
  } catch { /* the cookie alone still works */ }
  return res;
}

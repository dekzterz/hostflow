"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

const YEAR = 60 * 60 * 24 * 365;
const ACCENTS = ["blue", "emerald", "champagne", "sky", "amber", "violet", "rose"] as const;
const FS = ["sm", "md", "lg", "xl", "xxl"] as const;

/** Display settings live in cookies (so the page draws right away) and, when signed in, on the account
 *  (profiles.ui_prefs) so they follow the person to another phone or computer. No personal data. */
async function remember(p: Record<string, string>) {
  try {
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    if (data.user) await supabase.rpc("set_my_ui_prefs", { p });
  } catch { /* cookies alone still work */ }
}

export async function setLang(formData: FormData) {
  const v = formData.get("lang") === "en" ? "en" : "th";
  (await cookies()).set("hf-lang", v, { path: "/", maxAge: YEAR, sameSite: "lax" });
  revalidatePath("/", "layout");
}

export async function setTheme(formData: FormData) {
  const v = String(formData.get("theme"));
  const store = await cookies();
  if (v === "light" || v === "dark") store.set("hf-theme", v, { path: "/", maxAge: YEAR, sameSite: "lax" });
  else store.delete("hf-theme");
  await remember({ theme: v === "light" || v === "dark" ? v : "auto" });
  revalidatePath("/", "layout");
}

export async function setAccent(formData: FormData) {
  const v = String(formData.get("accent"));
  const store = await cookies();
  if ((ACCENTS as readonly string[]).includes(v) && v !== "blue") store.set("hf-accent", v, { path: "/", maxAge: YEAR, sameSite: "lax" });
  else store.delete("hf-accent");
  await remember({ accent: (ACCENTS as readonly string[]).includes(v) ? v : "blue" });
  revalidatePath("/", "layout");
}

async function saveFs(v: string) {
  const store = await cookies();
  if (v !== "md" && (FS as readonly string[]).includes(v)) store.set("hf-fs", v, { path: "/", maxAge: YEAR, sameSite: "lax" });
  else store.delete("hf-fs");
  await remember({ fs: (FS as readonly string[]).includes(v) ? v : "md" });
  revalidatePath("/", "layout");
}

/** Text size: sm 13 / md 15 (default) / lg 17 / xl 19 / xxl 22 px. */
export async function setFontSize(formData: FormData) {
  await saveFs(String(formData.get("fs")));
}

/** ก− / ก+ / reset buttons in the top bar. */
export async function stepFontSize(formData: FormData) {
  const dir = String(formData.get("dir"));
  const cur = (await cookies()).get("hf-fs")?.value ?? "md";
  const i = Math.max(0, (FS as readonly string[]).indexOf(cur));
  const next = dir === "reset" ? "md" : FS[Math.min(FS.length - 1, Math.max(0, i + (dir === "up" ? 1 : -1)))];
  await saveFs(next);
}

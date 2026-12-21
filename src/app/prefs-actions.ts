"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";

const YEAR = 60 * 60 * 24 * 365;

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
  revalidatePath("/", "layout");
}

/** Text size: "md" (15px, default), "lg" (17px), "xl" (19px). Stored per device in a cookie, no personal data. */
export async function setFontSize(formData: FormData) {
  const v = String(formData.get("fs"));
  const store = await cookies();
  if (v === "lg" || v === "xl") store.set("hf-fs", v, { path: "/", maxAge: YEAR, sameSite: "lax" });
  else store.delete("hf-fs");
  revalidatePath("/", "layout");
}

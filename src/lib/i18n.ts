import "server-only";
import { cookies } from "next/headers";

export type Lang = "th" | "en";

export async function getLang(): Promise<Lang> {
  const v = (await cookies()).get("hf-lang")?.value;
  return v === "en" ? "en" : "th";
}

/** Tiny helper: pick the Thai or English string. */
export async function getT() {
  const lang = await getLang();
  return { lang, t: (th: string, en: string) => (lang === "en" ? en : th) };
}

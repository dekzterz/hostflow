import { errorText } from "@/lib/errors";

export function Notice({ sp, lang }: { sp: Record<string, string | string[] | undefined>; lang: "th" | "en" }) {
  if (sp.ok) return <p role="status" className="rounded-xl bg-sage2 px-3 py-2 text-sm">{lang === "en" ? "Saved" : "บันทึกแล้ว"}</p>;
  const e = typeof sp.error === "string" ? sp.error : "";
  if (!e) return null;
  return <p role="alert" className="err">{errorText(e, lang)}</p>;
}

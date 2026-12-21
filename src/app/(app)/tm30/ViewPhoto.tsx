"use client";
import { useState } from "react";
import { viewPhotoAction } from "./actions";
import { errorText } from "@/lib/errors";

/** Loads a check-in photo only when the owner taps it, and hides it again after 2 minutes. */
export function ViewPhoto({ file, lang, label }: { file: string; lang: "th" | "en"; label?: [string, string] }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function load() {
    const r = await viewPhotoAction(file);
    if (r.error) return setErr(r.error);
    setUrl(r.url ?? null);
    setTimeout(() => setUrl(null), 120000);
  }
  if (url) return url.startsWith("data:application/pdf")
    ? <a href={url} download="document.pdf" className="text-sage underline">{t("ดาวน์โหลด PDF", "Download PDF")}</a>
    // eslint-disable-next-line @next/next/no-img-element
    : <img src={url} alt={t("รูปเอกสาร", "Document photo")} className="mt-1 max-h-72 rounded-xl border border-line" />;
  return (
    <span>
      <button type="button" className="text-sage underline" onClick={load}>{label ? t(label[0], label[1]) : t("ดูรูปเอกสาร", "View document photo")}</button>
      {err && <span className="ml-2 text-bad">{errorText(err, lang)}</span>}
    </span>
  );
}

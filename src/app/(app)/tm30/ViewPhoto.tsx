"use client";
import { useState } from "react";
import { openDocAction, viewPhotoAction } from "./actions";
import { errorText } from "@/lib/errors";

/** Loads a check-in photo only when the owner taps it, and hides it again after 2 minutes. */
export function ViewPhoto({ file, doc, lang, label }: { file?: string; doc?: string; lang: "th" | "en"; label?: [string, string] }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function load() {
    const o = doc ? await openDocAction(doc, "view") : null;
    const r: { url?: string; error?: string } = o ? (o.error ? { error: o.error } : { url: `data:${o.mime};base64,${o.data}` }) : await viewPhotoAction(file ?? "");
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

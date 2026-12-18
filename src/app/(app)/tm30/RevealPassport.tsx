"use client";
import { useState } from "react";
import { revealPassportAction } from "./actions";
import { errorText } from "@/lib/errors";

/** Shows the full passport number for 60 seconds, so it can be copied into the official form. */
export function RevealPassport({ guest, last4, lang }: { guest: string; last4: string | null; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [v, setV] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!last4) return <span className="text-mute">-</span>;
  async function show() {
    const r = await revealPassportAction(guest);
    if (r.error) return setErr(r.error);
    setV(r.value ?? "");
    setTimeout(() => setV(null), 60000);
  }
  return (
    <span className="inline-flex items-center gap-2">
      {v !== null ? <span className="select-all font-mono" aria-label={t("เลขหนังสือเดินทาง", "Passport number")}>{v}</span>
        : <><span className="font-mono">•••••{last4}</span><button type="button" className="text-sage underline" onClick={show}>{t("แสดง", "Show")}</button></>}
      {err && <span className="text-bad">{errorText(err, lang)}</span>}
    </span>
  );
}

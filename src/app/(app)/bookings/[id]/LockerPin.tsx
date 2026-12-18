"use client";
import { useState } from "react";
import { revealPinAction } from "../../work/actions";
import { errorText } from "@/lib/errors";

/** Shows the locker code for 30 seconds, on request only. */
export function RevealPin({ assignment, lang }: { assignment: string; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [pin, setPin] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  async function show() {
    const r = await revealPinAction(assignment);
    if (r.error) return setErr(r.error);
    setPin(r.pin ?? "");
    setTimeout(() => setPin(null), 30000);
  }
  return (
    <div className="flex items-center gap-3">
      {pin !== null ? <span className="font-mono text-2xl tracking-widest" aria-label={t("รหัส Locker", "Locker code")}>{pin || "-"}</span>
        : <button type="button" className="btn" onClick={show}>{t("ดูรหัส", "Show code")}</button>}
      {err && <span className="text-sm text-bad">{errorText(err, lang)}</span>}
    </div>
  );
}

export function PinInput({ lang }: { lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [v, setV] = useState("");
  const random = () => {
    const a = new Uint32Array(1); crypto.getRandomValues(a);
    setV(String(a[0] % 10000).padStart(4, "0"));
  };
  return (
    <div className="flex gap-2">
      <input name="pin" inputMode="numeric" pattern="[0-9]{3,8}" required className="field font-mono" placeholder={t("รหัสใหม่ 3–8 หลัก", "New code, 3–8 digits")}
        aria-label={t("รหัส Locker ใหม่", "New locker code")} value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ""))} autoComplete="off" />
      <button type="button" className="btn shrink-0" onClick={random}>{t("สุ่ม", "Random")}</button>
    </div>
  );
}

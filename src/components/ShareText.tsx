"use client";
import { useEffect, useState } from "react";

/** Copy a ready text, or open LINE's own share screen (the owner picks the chat or group and presses send). Nothing is sent by HostFlow. */
export function ShareText({ text, lang }: { text: string; lang: string }) {
  const t = (a: string, b: string) => (lang === "en" ? b : a);
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the browser
    setCanShare(typeof navigator !== "undefined" && "share" in navigator);
  }, []);
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className="btn min-h-9 text-xs" data-copy onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); }}>
        {copied ? t("คัดลอกแล้ว ✓", "Copied ✓") : t("คัดลอกข้อความ", "Copy text")}
      </button>
      <a className="btn min-h-9 text-xs" href={`https://line.me/R/share?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">{t("ส่งเข้ากลุ่ม LINE", "Share to a LINE group")}</a>
      {canShare && <button type="button" className="btn min-h-9 text-xs" onClick={() => navigator.share({ text }).catch(() => {})}>{t("แชร์…", "Share…")}</button>}
    </div>
  );
}

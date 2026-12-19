"use client";
import { useEffect, useState } from "react";

/**
 * Shows a just-created guest / tenant link once. The token arrives in the URL fragment
 * (#newlink=checkin.<token>), which browsers never send to the server, and is removed
 * from the address bar right away.
 */
export function NewLink({ lang }: { lang: "th" | "en" }) {
  const [url, setUrl] = useState<string | null>(null);
  const [kind, setKind] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const m = /newlink=(checkin|bill)\.([A-Za-z0-9_-]{20,})/.exec(window.location.hash);
    if (!m) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the address bar
    setKind(m[1]);
    setUrl(`${window.location.origin}/${m[1]}/${m[2]}`);
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }, []);
  if (!url) return null;
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  return (
    <div role="status" className="space-y-2 rounded-2xl border-2 border-sage bg-sage2 p-3 text-sm">
      <b>{kind === "bill" ? t("ลิงก์บิลสำหรับผู้เช่า", "Tenant bill link") : t("ลิงก์เช็กอินออนไลน์", "Online check-in link")}</b>
      <p className="break-all rounded-lg bg-panel p-2 font-mono text-xs" data-testid="new-link">{url}</p>
      <div className="flex gap-2">
        <button type="button" className="btn-primary min-h-9" onClick={async () => { await navigator.clipboard.writeText(url); setCopied(true); }}>
          {copied ? t("คัดลอกแล้ว ✓", "Copied ✓") : t("คัดลอกลิงก์", "Copy link")}
        </button>
        {"share" in navigator && (
          <button type="button" className="btn min-h-9" onClick={() => navigator.share({ url }).catch(() => {})}>{t("แชร์", "Share")}</button>
        )}
      </div>
      <p className="text-xs text-mute">{t("ลิงก์นี้แสดงครั้งเดียว ระบบเก็บไว้เฉพาะรหัสที่ย้อนกลับไม่ได้ ถ้าทำหายให้สร้างลิงก์ใหม่ (ลิงก์เก่าจะยังใช้ได้จนหมดอายุหรือถูกยกเลิก)", "Shown once. Only a one-way code is stored. If you lose it, create a new link.")}</p>
    </div>
  );
}

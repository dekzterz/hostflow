"use client";
import { useEffect, useState } from "react";

/**
 * LINE level 1: HostFlow never sends anything by itself. It prepares the text; the owner copies it,
 * opens LINE's share screen (picks the chat and presses send there), or uses the phone's share sheet.
 * A bill link is included only right after "create bill link" (its token arrives once in the URL fragment).
 */
export type TenantMsg = { room: string; monthTh: string; monthEn: string; balance: string; dueTh: string; dueEn: string; overdue: boolean };

export function buildTenantMessage(m: TenantMsg, lang: "th" | "en", link: string | null): string {
  if (lang === "en") {
    return [
      m.overdue ? `Reminder: room ${m.room} bill for ${m.monthEn} is past due` : `Room ${m.room} bill for ${m.monthEn}`,
      `Amount to pay: ${m.balance} baht`,
      `Due: ${m.dueEn}`,
      link ? `See the bill, scan the PromptPay QR and send your slip: ${link}` : null,
      "Please send the slip after paying. Thank you.",
    ].filter(Boolean).join("\n");
  }
  return [
    m.overdue ? `แจ้งเตือน: บิลห้อง ${m.room} เดือน${m.monthTh} เลยกำหนดชำระแล้ว` : `แจ้งบิลห้อง ${m.room} เดือน${m.monthTh}`,
    `ยอดที่ต้องชำระ ${m.balance} บาท`,
    `ครบกำหนด ${m.dueTh}`,
    link ? `ดูบิล สแกน QR พร้อมเพย์ และแนบสลิปได้ที่ ${link}` : null,
    "โอนแล้วรบกวนส่งสลิปด้วย ขอบคุณ",
  ].filter(Boolean).join("\n");
}

export function SendToTenant({ msg, uiLang }: { msg: TenantMsg; uiLang: "th" | "en" }) {
  const t = (th: string, en: string) => (uiLang === "en" ? en : th);
  const [lang, setLang] = useState<"th" | "en">("th");
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    const m = /newlink=bill\.([A-Za-z0-9_-]{20,})/.exec(window.location.hash);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the browser
    setCanShare(typeof navigator !== "undefined" && "share" in navigator);
    if (!m) return;
    setLink(`${window.location.origin}/bill/${m[1]}`);
    history.replaceState(null, "", window.location.pathname + window.location.search);
  }, []);
  const text = buildTenantMessage(msg, lang, link);
  return (
    <div className="space-y-2">
      <div className="flex gap-2" role="group" aria-label={t("ภาษาของข้อความ", "Message language")}>
        <button type="button" className="btn min-h-9 px-3 text-xs" aria-pressed={lang === "th"} onClick={() => { setLang("th"); setCopied(false); }}>ไทย</button>
        <button type="button" className="btn min-h-9 px-3 text-xs" aria-pressed={lang === "en"} onClick={() => { setLang("en"); setCopied(false); }}>English</button>
      </div>
      <pre data-testid="tenant-message" className="whitespace-pre-wrap break-words rounded-xl bg-soft p-3 font-sans text-sm">{text}</pre>
      {link && <p role="status" className="text-xs text-ok">{t("ใส่ลิงก์บิลใหม่ในข้อความแล้ว (แสดงครั้งเดียว ถ้ารีเฟรชหน้าจะหายไป)", "The new bill link is in the message (shown once; it is gone after a refresh)")}</p>}
      <div className="grid gap-2 sm:grid-cols-3">
        <button type="button" className="btn-primary" onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); }}>
          {copied ? t("คัดลอกแล้ว ✓", "Copied ✓") : t("คัดลอกข้อความ", "Copy text")}</button>
        <a className="btn" href={`https://line.me/R/share?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">{t("เปิด LINE เลือกแชต", "Open LINE, pick a chat")}</a>
        {canShare && <button type="button" className="btn" onClick={() => navigator.share({ text }).catch(() => {})}>{t("แชร์…", "Share…")}</button>}
      </div>
      <p className="text-xs text-mute">{t("ระบบไม่ส่งข้อความเอง คุณเป็นคนเลือกแชตและกดส่งใน LINE เท่านั้น", "HostFlow never sends by itself: you pick the chat and press send in LINE.")}</p>
    </div>
  );
}

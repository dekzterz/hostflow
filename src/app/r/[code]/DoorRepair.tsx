"use client";
import { useState } from "react";
import { errorText } from "@/lib/errors";
import { doorRepair } from "./actions";

export function DoorRepair({ code, property, room, initialLang }: { code: string; property: string; room: string; initialLang: "th" | "en" }) {
  const [lang, setLang] = useState(initialLang);
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setErr("");
    const r = await doorRepair(code, { title: String(f.get("title") ?? ""), detail: String(f.get("detail") ?? "") }).catch(() => ({ ok: false, error: "network" }));
    setBusy(false);
    if (r.ok) setDone(true); else setErr(r.error === "network" ? t("ส่งไม่สำเร็จ กรุณาลองใหม่", "Could not send, try again") : errorText(r.error ?? "", lang));
  }
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm text-mute">{property}</p>
          <h1 className="text-2xl font-semibold">{t("ห้อง", "Room")} {room}</h1>
        </div>
        <button type="button" className="btn min-h-9 text-sm" onClick={() => setLang(lang === "en" ? "th" : "en")}>{lang === "en" ? "ภาษาไทย" : "English"}</button>
      </div>
      {done ? (
        <div className="card space-y-2 text-center" role="status">
          <div className="text-4xl">✓</div>
          <p className="font-semibold">{t("ส่งเรื่องแจ้งซ่อมแล้ว ขอบคุณค่ะ", "Your repair report was sent. Thank you")}</p>
        </div>
      ) : (
        <form onSubmit={submit} className="card space-y-3">
          <h2 className="font-semibold">{t("แจ้งซ่อม", "Report a repair")}</h2>
          <label className="label" htmlFor="title">{t("เสียอะไร", "What is wrong")}</label>
          <input id="title" name="title" required maxLength={120} className="field" placeholder={t("เช่น ไฟห้องน้ำไม่ติด", "e.g. Bathroom light not working")} />
          <label className="label" htmlFor="detail">{t("รายละเอียด (ไม่บังคับ)", "Details (optional)")}</label>
          <textarea id="detail" name="detail" maxLength={1000} rows={3} className="field" />
          <p className="text-xs text-mute">{t("ไม่ต้องใส่ชื่อ เบอร์โทร หรือรหัสใด ๆ", "Please do not type names, phone numbers or any codes")}</p>
          {err && <p className="err" role="alert">{err}</p>}
          <button className="btn-primary w-full" disabled={busy}>{busy ? t("กำลังส่ง…", "Sending…") : t("ส่งเรื่อง", "Send")}</button>
        </form>
      )}
      <p className="rounded-xl bg-soft p-3 text-sm">{t("ผู้เช่า: ดูบิล สัญญา พัสดุ และประกาศ ได้จากลิงก์ส่วนตัวที่เจ้าของหอส่งให้ทาง LINE เท่านั้น หน้านี้ไม่แสดงข้อมูลส่วนตัว",
        "Tenants: bills, contract, parcels and announcements open only from the private link the owner sent you on LINE. This page shows no personal data.")}</p>
    </div>
  );
}

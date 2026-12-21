"use client";
import { useState, useTransition } from "react";
import { lineCode } from "./actions";

/** Tenant links their LINE to get bills there: one-time code, opened in the property's LINE OA chat. */
export function LineLink({ token, linked, lang }: { token: string; linked: boolean; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [res, setRes] = useState<{ code?: string; url?: string; error?: string } | null>(null);
  const [busy, start] = useTransition();
  return (
    <section className="card mt-4 space-y-2 text-sm" aria-label={t("รับบิลทาง LINE", "Get bills on LINE")}>
      <h2 className="font-semibold">{t("รับบิลทาง LINE", "Get bills on LINE")}</h2>
      {linked && <p className="rounded-lg bg-sage2 px-3 py-2" role="status">{t("ห้องนี้ผูก LINE แล้ว บิลและการแจ้งเตือนจะส่งไปที่ LINE", "This room is linked to LINE. Bills and reminders go there.")}</p>}
      {!res?.code ? (
        <>
          <p className="text-mute">{t("กดขอรหัส แล้วกดเปิด LINE ระบบจะพิมพ์รหัสให้ กดส่งได้เลย (รหัสใช้ได้ 30 นาที ครั้งเดียว)",
            "Get a code, open LINE: the code is typed for you, just send it (valid 30 minutes, once).")}</p>
          <button type="button" className="btn w-full" disabled={busy}
            onClick={() => start(async () => setRes(await lineCode(token)))}>{linked ? t("ผูก LINE ใหม่", "Link another LINE") : t("ขอรหัสผูก LINE", "Get a LINE code")}</button>
          {res?.error && <p className="err" role="alert">{res.error.includes("too many") ? t("ขอรหัสบ่อยเกินไป ลองใหม่ภายหลัง", "Too many codes, try later") : t("ขอรหัสไม่สำเร็จ", "Could not get a code")}</p>}
        </>
      ) : (
        <div className="space-y-2" role="status">
          <p>{t("รหัสของคุณ", "Your code")}: <b className="font-mono text-lg tracking-wider" data-line-code>{res.code}</b></p>
          <a href={res.url} className="btn-primary flex w-full justify-center" rel="noopener">{t("เปิด LINE และส่งรหัส", "Open LINE and send the code")}</a>
          <p className="text-xs text-mute">{t("ถ้ายังไม่ได้เป็นเพื่อนกับ LINE ของหอ ระบบจะให้เพิ่มเพื่อนก่อน แล้วส่งรหัสนี้ในแชท", "If you haven't added the property's LINE yet, add it first, then send this code in the chat.")}</p>
        </div>
      )}
    </section>
  );
}

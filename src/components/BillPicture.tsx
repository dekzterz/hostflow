"use client";
import { useEffect, useState, useTransition } from "react";
import { drawBill } from "@/lib/bill-image";
import { billPicAction } from "@/app/(app)/monthly/bill-image-actions";

/**
 * The bill as a picture, for tenants who have not added the building's LINE account.
 * The owner makes the picture, checks it, then shares it into the tenant's chat in their own LINE (or saves it).
 * HostFlow never sends it by itself.
 */
export function BillPicture({ invoiceId, room, uiLang, compact = false }: { invoiceId: string; room: string; uiLang: "th" | "en"; compact?: boolean }) {
  const t = (th: string, en: string) => (uiLang === "en" ? en : th);
  const [lang, setLang] = useState<"th" | "en">("th");
  const [url, setUrl] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");
  const [busy, start] = useTransition();
  const [canShareFile, setCanShareFile] = useState(false);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  const make = (l: "th" | "en") => {
    setErr(""); setDone(""); setLang(l);
    start(async () => {
      const r = await billPicAction(invoiceId, l);
      if (!r.pic) { setErr(r.error ?? "error"); return; }
      try {
        const blob = await drawBill(r.pic);
        const f = new File([blob], `bill-${room}-${r.pic.number}.png`, { type: "image/png" });
        setFile(f);
        setUrl((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(blob); });
        setCanShareFile(typeof navigator !== "undefined" && !!navigator.canShare && navigator.canShare({ files: [f] }));
      } catch {
        setErr("image");
      }
    });
  };

  const share = async () => {
    if (!file) return;
    try { await navigator.share({ files: [file] }); setDone("shared"); } catch { /* the owner closed the share sheet */ }
  };

  return (
    <div className="space-y-2" data-bill-picture={room}>
      {!url && (
        <button type="button" className={compact ? "btn min-h-9 w-full text-sm" : "btn w-full"} disabled={busy} onClick={() => make(lang)} data-make-picture>
          {busy ? t("กำลังสร้างรูป…", "Making the picture…") : t("🖼️ สร้างรูปบิล", "🖼️ Make bill picture")}
        </button>
      )}
      {err && <p className="err" role="alert">{err === "not issued" ? t("ต้องออกบิลก่อนจึงทำรูปได้", "Issue the bill first") : t("ทำรูปไม่สำเร็จ ลองใหม่อีกครั้ง", "Could not make the picture. Try again.")}</p>}
      {url && (
        <>
          <div className="flex gap-2" role="group" aria-label={t("ภาษาของรูป", "Picture language")}>
            <button type="button" className="btn min-h-9 px-3 text-xs" aria-pressed={lang === "th"} disabled={busy} onClick={() => make("th")}>ไทย</button>
            <button type="button" className="btn min-h-9 px-3 text-xs" aria-pressed={lang === "en"} disabled={busy} onClick={() => make("en")}>English</button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element -- a local picture made in the browser */}
          <img src={url} alt={t(`รูปบิลห้อง ${room}`, `Bill picture, room ${room}`)} className="mx-auto max-h-[70vh] w-auto rounded-xl border border-line shadow-sm" data-picture-preview />
          <div className="grid grid-cols-2 gap-2">
            {canShareFile && <button type="button" className="btn-primary" onClick={share} data-share-picture>{t("แชร์รูปเข้า LINE", "Share to LINE")}</button>}
            <a className={canShareFile ? "btn" : "btn-primary col-span-2"} href={url} download={file?.name} onClick={() => setDone("saved")} data-save-picture>{t("บันทึกรูป", "Save picture")}</a>
          </div>
          {done && <p role="status" className="text-xs text-ok">{done === "shared" ? t("ส่งต่อแล้ว ✓", "Shared ✓") : t("บันทึกรูปแล้ว ✓ เปิด LINE แล้วส่งรูปนี้ให้ผู้เช่า", "Saved ✓ Open LINE and send it to the tenant")}</p>}
          <p className="text-xs text-mute">{canShareFile
            ? t("กด แชร์รูปเข้า LINE แล้วเลือกแชตของผู้เช่า ระบบไม่ส่งเอง", "Press Share to LINE and pick the tenant's chat. HostFlow never sends by itself.")
            : t("กด บันทึกรูป แล้วลากหรือแนบรูปในแชต LINE ของผู้เช่า", "Press Save picture, then attach it in the tenant's LINE chat.")}</p>
        </>
      )}
    </div>
  );
}

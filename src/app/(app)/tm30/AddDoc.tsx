"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { errorText } from "@/lib/errors";
import { fileToPayload } from "@/lib/shrink";
import { addDocAction } from "./actions";

/** Adds a passport photo (or another needed document) for one person in one stay: choose the file and it is saved. */
export function AddDoc({ stay, guest, kind, has, lang }: { stay: string; guest: string; kind: "passport" | "other"; has?: boolean; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState(false);
  const [label, setLabel] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const id = `add-${kind}`;
  async function send(file: File | undefined) {
    if (!file) return;
    setBusy(true); setErr(""); setOk(false);
    try {
      const p = await fileToPayload(file, 2000);
      const r = await addDocAction(stay, guest, kind, p.mime, p.b64, label);
      if (r.error) setErr(errorText(r.error, lang));
      else { setOk(true); setLabel(""); router.refresh(); }
    } catch (e) { setErr(errorText((e as Error).message === "file is too large" ? "file is too large" : "invalid file", lang)); }
    if (input.current) input.current.value = "";
    setBusy(false);
  }
  return (
    <div className="space-y-1">
      {kind === "other" && <><label className="label" htmlFor="doc-label">{t("ชื่อเอกสาร (จำเป็น)", "Document name (required)")}</label>
        <input id="doc-label" className="field" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("เช่น หน้าตราประทับเข้าเมือง", "e.g. entry stamp page")} /></>}
      <label className="label" htmlFor={id}>{kind === "other" ? t("ไฟล์รูปหรือ PDF", "Picture or PDF") : has ? t("เปลี่ยนรูปพาสปอร์ต (รูปเดิมของรอบนี้จะถูกลบ)", "Replace the passport photo (this stay's old one is deleted)") : t("เพิ่มรูปหน้าพาสปอร์ต", "Add the passport photo page")}</label>
      <input ref={input} id={id} type="file" accept="image/*,application/pdf" className="field py-2 text-sm" disabled={busy || (kind === "other" && !label.trim())} onChange={(e) => send(e.target.files?.[0])} />
      {busy && <p className="text-xs text-mute">{t("กำลังบันทึก…", "Saving…")}</p>}
      {ok && <p role="status" className="text-xs text-sage">✓ {t("บันทึกแล้ว", "Saved")}</p>}
      {err && <p role="alert" className="err">{err}</p>}
    </div>
  );
}

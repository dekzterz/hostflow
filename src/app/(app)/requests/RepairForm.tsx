"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { fileToPayload } from "@/lib/shrink";
import { errorText } from "@/lib/errors";
import { repairCreateAction } from "./actions";

/** Staff reports a repair, with an optional photo (shrunk on the phone, kept encrypted). */
export function RepairForm({ rooms, lang }: { rooms: { id: string; code: string }[]; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [photo, setPhoto] = useState<{ b64: string; mime: string } | null>(null);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setErr("");
    const r = await repairCreateAction({ room_id: String(f.get("room_id") ?? ""), title: String(f.get("title") ?? ""), detail: String(f.get("detail") ?? ""),
      ...(photo ? { photo_b64: photo.b64, photo_mime: photo.mime } : {}) });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r.error ?? "", lang));
    (e.target as HTMLFormElement).reset(); setPhoto(null);
    router.push("/requests?tab=repairs&ok=1");
  }
  return (
    <form onSubmit={submit} className="card space-y-2 text-sm">
      <h2 className="font-semibold">{t("แจ้งซ่อมใหม่", "New repair")}</h2>
      <div className="grid grid-cols-3 gap-2">
        <select name="room_id" className="field" aria-label={t("ห้อง", "Room")} defaultValue="">
          <option value="">{t("ส่วนกลาง", "Common area")}</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
        </select>
        <input name="title" required maxLength={120} className="field col-span-2" placeholder={t("เช่น ก๊อกน้ำรั่ว", "e.g. Leaking tap")} aria-label={t("เสียอะไร", "What is wrong")} />
      </div>
      <textarea name="detail" maxLength={1000} rows={2} className="field" placeholder={t("รายละเอียด (ไม่บังคับ)", "Details (optional)")} aria-label={t("รายละเอียด", "Details")} />
      <label className="block text-xs text-mute" htmlFor="repair-photo">{t("รูป (ไม่บังคับ ไม่ถ่ายหน้าคนหรือเอกสาร)", "Photo (optional, no faces or documents)")}</label>
      <input id="repair-photo" type="file" accept="image/*" className="field py-2 text-sm"
        onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return setPhoto(null); try { setPhoto(await fileToPayload(f)); } catch { setErr(t("อ่านรูปไม่ได้", "Could not read the photo")); } }} />
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? t("กำลังบันทึก…", "Saving…") : t("บันทึกงานซ่อม", "Save repair")}</button>
    </form>
  );
}

"use client";
import { useState } from "react";
import { useFormStatus } from "react-dom";

type Props = {
  lang: "th" | "en"; slot: "logo" | "logo_en" | "cover" | "room"; room?: string; label: string; current: string | null;
  canEdit: boolean; save: (f: FormData) => Promise<void>; remove: (f: FormData) => Promise<void>;
};

/** Shrink on the phone before sending: photos to 1600 px JPEG, logos to 1000 px PNG (keeps their shape and a clear background). */
async function shrink(file: File, logo: boolean): Promise<{ b64: string; url: string; mime: string }> {
  const bmp = await createImageBitmap(file);
  const max = logo ? 1000 : 1600;
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  const mime = logo ? "image/png" : "image/jpeg";
  const url = c.toDataURL(mime, 0.82);
  return { b64: url.split(",")[1] ?? "", url, mime };
}

function SaveButton({ ready, t }: { ready: boolean; t: (a: string, b: string) => string }) {
  const { pending } = useFormStatus();
  return <button className="btn-primary" disabled={!ready || pending}>{pending ? t("กำลังบันทึก…", "Saving…") : t("บันทึกรูปนี้", "Save this picture")}</button>;
}

export function ImagePicker(p: Props) {
  const t = (th: string, en: string) => (p.lang === "en" ? en : th);
  const [pic, setPic] = useState<{ b64: string; url: string; mime: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const shown = pic?.url ?? p.current;
  const isLogo = p.slot === "logo" || p.slot === "logo_en";
  const aspect = isLogo ? "h-24 w-auto max-w-full bg-white object-contain p-2" : "aspect-video w-full object-cover";
  const empty = isLogo ? "h-24 w-full" : "aspect-video w-full";

  return (
    <div className="space-y-2">
      <div className="font-medium">{p.label}</div>
      {shown ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={shown} alt={p.label} className={`${aspect} rounded-xl border border-line`} />
      ) : (
        <div className={`${empty} grid place-items-center rounded-xl border border-dashed border-line bg-soft text-sm text-mute`}>{t("ยังไม่มีรูป", "No picture yet")}</div>
      )}
      {p.canEdit && (
        <>
          <form action={p.save} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="slot" value={p.slot} />
            {p.room && <input type="hidden" name="room" value={p.room} />}
            <input type="hidden" name="b64" value={pic?.b64 ?? ""} />
            <input type="hidden" name="mime" value={pic?.mime ?? ""} />
            <label className="btn cursor-pointer">
              {shown ? t("เลือกรูปใหม่", "Choose another") : t("เลือกรูป", "Choose picture")}
              <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" onChange={async (e) => {
                const f = e.currentTarget.files?.[0];
                if (!f) return;
                setBusy(true); setErr(null);
                try { setPic(await shrink(f, isLogo)); }
                catch { setErr(t("เปิดรูปนี้ไม่ได้ ลองรูป JPG หรือ PNG", "Could not open this picture. Try a JPG or PNG")); }
                finally { setBusy(false); }
              }} />
            </label>
            {pic && <SaveButton ready={!busy && !!pic} t={t} />}
            {pic && <button type="button" className="btn" onClick={() => setPic(null)}>{t("ยกเลิก", "Cancel")}</button>}
          </form>
          {busy && <p className="text-xs text-mute">{t("กำลังย่อรูป…", "Preparing picture…")}</p>}
          {err && <p className="err">{err}</p>}
          {p.current && !pic && (
            <form action={p.remove}>
              <input type="hidden" name="slot" value={p.slot} />
              {p.room && <input type="hidden" name="room" value={p.room} />}
              <button className="text-sm text-bad underline">{t("ลบรูปนี้", "Remove picture")}</button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

"use client";
import { startTransition, useActionState, useMemo, useState } from "react";
import { Icon } from "@/components/Icon";
import { saveMeterAction } from "./actions";
import { errorText } from "@/lib/errors";
import { FLAG_TEXT, meterFlag, photoStats, photoWarning, unitsUsed, type Limits } from "@/lib/meter";

type Props = {
  lang: "th" | "en"; month: string; roomId: string; code: string; required: boolean;
  prev: number | null; avg3: number | null; price: number | null; current: number | null;
  replaced: { old_final: number; new_start: number } | null; limits: Limits; hasNext: boolean;
};

/** Shrink to 1280 px JPEG and measure brightness / sharpness on a small grey copy. Nothing leaves the phone here. */
async function readPhoto(file: File): Promise<{ b64: string; url: string; warn: "dark" | "blurry" | null }> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  const url = c.toDataURL("image/jpeg", 0.75);
  const w = 200, h = Math.max(1, Math.round((200 * bmp.height) / bmp.width));
  const sm = document.createElement("canvas"); sm.width = w; sm.height = h;
  const ctx = sm.getContext("2d")!; ctx.drawImage(bmp, 0, 0, w, h);
  // judge the middle of the picture, where the numbers usually are
  const px = ctx.getImageData(0, 0, w, h).data;
  const grey = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) grey[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  const st = photoStats(grey, w, h);
  return { b64: url.split(",")[1] ?? "", url, warn: photoWarning(st.lum, st.sharp) };
}

export function MeterForm(p: Props) {
  const t = (th: string, en: string) => (p.lang === "en" ? en : th);
  const [state, action, pending] = useActionState(saveMeterAction, undefined);
  const [reading, setReading] = useState(p.current !== null ? String(p.current) : "");
  const [photo, setPhoto] = useState<{ b64: string; url: string; warn: "dark" | "blurry" | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [replace, setReplace] = useState(!!p.replaced);
  const [oldFinal, setOldFinal] = useState(p.replaced ? String(p.replaced.old_final) : "");
  const [newStart, setNewStart] = useState(p.replaced ? String(p.replaced.new_start) : "0");
  const [reason, setReason] = useState("");

  const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(/,/g, "")));
  const r = num(reading);
  const rep = replace && num(oldFinal) !== null ? { old_final: num(oldFinal)!, new_start: num(newStart) ?? 0 } : null;
  const units = useMemo(() => unitsUsed(p.prev, r, rep), [p.prev, r, rep?.old_final, rep?.new_start]); // eslint-disable-line react-hooks/exhaustive-deps
  const flag = meterFlag(units, p.avg3, p.required, p.limits);
  const changed = p.current !== null && (r !== p.current || replace !== !!p.replaced);
  const needReason = changed || (!replace && units !== null && units < 0);

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setBusy(true);
    try { setPhoto(await readPhoto(f)); } catch { setPhoto(null); }
    setBusy(false);
  }

  function submit(e: React.FormEvent<HTMLFormElement>, stay = false) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    if (photo) fd.set("photo_b64", photo.b64);
    if (stay) fd.set("stay", "1");
    startTransition(() => action(fd));
  }

  const saveLabel = pending ? t("กำลังบันทึก…", "Saving…")
    : p.current !== null ? t("บันทึกการแก้ไข", "Save change")
    : p.hasNext ? t("บันทึก แล้วไปห้องถัดไป", "Save, next room")
    : t("บันทึก (ห้องสุดท้าย)", "Save (last room)");

  return (
    <form onSubmit={(e) => submit(e, p.current !== null)} className="space-y-3">
      <input type="hidden" name="month" value={p.month} />
      <input type="hidden" name="room" value={p.roomId} />
      {state?.error && <p role="alert" className="err">{errorText(state.error, p.lang)}</p>}

      {/* 1. The number first: it is the one thing every room needs. */}
      <section className="card space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-soft p-3"><div className="text-xs text-mute">{t("เลขเดือนก่อน", "Last month")}</div>
            <div className="text-xl font-semibold tabular-nums">{p.prev ?? "–"}</div></div>
          <div className="rounded-lg bg-soft p-3"><div className="text-xs text-mute">{t("ใช้เฉลี่ย 3 เดือน", "3-month average")}</div>
            <div className="text-xl font-semibold tabular-nums">{p.avg3 ?? "–"} <span className="text-sm font-normal text-mute">{t("หน่วย", "units")}</span></div></div>
        </div>
        <div>
          <label htmlFor="reading" className="label font-medium text-ink">{t("เลขมิเตอร์เดือนนี้", "This month's reading")}</label>
          <input id="reading" name="reading" inputMode="decimal" autoComplete="off" required value={reading} onChange={(e) => setReading(e.target.value)}
            enterKeyHint="done" placeholder={p.prev !== null ? t(`เช่น ${p.prev}`, `e.g. ${p.prev}`) : "0"}
            className="field min-h-16 text-center text-3xl font-semibold tabular-nums tracking-wide" />
        </div>

        <dl className="grid grid-cols-2 gap-2 text-sm" aria-live="polite">
          <div className="rounded-lg border border-line p-3"><dt className="text-xs text-mute">{t("หน่วยที่ใช้", "Units used")}</dt><dd className="text-lg font-semibold tabular-nums">{p.prev === null && !replace ? <span className="text-sm">{t("เลขตั้งต้น", "Opening")}</span> : units ?? "–"}</dd></div>
          <div className="rounded-lg border border-line p-3"><dt className="text-xs text-mute">{t("ค่าไฟ", "Electricity")}{p.price !== null ? ` (${p.price} ${t("บาท/หน่วย", "฿/unit")})` : ""}</dt>
            <dd className="text-lg font-semibold tabular-nums">{p.price !== null && units !== null && units >= 0 ? `฿${(Math.round(units * p.price * 100) / 100).toLocaleString()}` : "–"}</dd></div>
        </dl>

        {flag && (
          <p role="alert" className={`flex items-start gap-2 rounded-lg border-[1.5px] p-3 text-sm ${flag === "lower" ? "border-bad bg-bad-bg text-bad" : "border-warn/40 bg-warn-bg text-warn"}`}>
            <span aria-hidden>⚠</span><span>{t(...FLAG_TEXT[flag])}</span>
          </p>
        )}

        {(replace || (units !== null && units < 0) || p.replaced) && (
          <div className="space-y-2 rounded-lg border border-line p-3">
            <label className="flex items-center gap-2 text-sm font-semibold">
              <input type="checkbox" name="replaced" checked={replace} onChange={(e) => setReplace(e.target.checked)} className="size-5" />
              {t("เปลี่ยนมิเตอร์เดือนนี้", "Meter replaced this month")}
            </label>
            {replace && (
              <div className="grid grid-cols-2 gap-2">
                <div><label className="label" htmlFor="old_final">{t("เลขสุดท้ายมิเตอร์เก่า", "Old meter last number")}</label>
                  <input id="old_final" name="old_final" inputMode="decimal" className="field" value={oldFinal} onChange={(e) => setOldFinal(e.target.value)} required /></div>
                <div><label className="label" htmlFor="new_start">{t("เลขเริ่มมิเตอร์ใหม่", "New meter start")}</label>
                  <input id="new_start" name="new_start" inputMode="decimal" className="field" value={newStart} onChange={(e) => setNewStart(e.target.value)} /></div>
              </div>
            )}
          </div>
        )}

        {needReason && (
          <div><label className="label" htmlFor="reason">{changed ? t("เหตุผลที่แก้เลข", "Why the number changed") : t("เหตุผล (เลขน้อยกว่าเดือนก่อน)", "Reason (lower than last month)")}</label>
            <input id="reason" name="reason" className="field" value={reason} onChange={(e) => setReason(e.target.value)} required={!replace} maxLength={300} /></div>
        )}
      </section>

      {/* 2. Photo: optional evidence. */}
      <section className="card space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t("รูปมิเตอร์ (ไม่บังคับ)", "Meter photo (optional)")}</h2>
          <label className="cursor-pointer text-sm text-sage underline">
            {t("เลือกจากอัลบั้ม", "From album")}
            <input type="file" accept="image/*" className="sr-only" onChange={pick} disabled={busy || pending} />
          </label>
        </div>
        {photo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={photo.url} alt={t(`รูปมิเตอร์ห้อง ${p.code}`, `Meter photo, room ${p.code}`)} className="max-h-72 w-full rounded-lg bg-soft object-contain" />
        ) : (
          <p className="text-sm text-mute">{t("กดปุ่มกล้องด้านล่างเพื่อถ่าย รูปช่วยเป็นหลักฐานเวลามีคำถามเรื่องบิล", "Use the camera button below. A photo helps if a bill is questioned.")}</p>
        )}
        {photo?.warn && (
          <p role="alert" className="rounded-lg bg-warn-bg p-2 text-sm text-warn">
            ⚠ {photo.warn === "dark" ? t("รูปมืดเกินไป อาจอ่านเลขไม่ชัด ลองเปิดไฟฉายแล้วถ่ายใหม่", "Photo is too dark. Try the torch and take it again")
                                     : t("รูปเบลอ อาจอ่านเลขไม่ชัด ลองถ่ายใหม่ให้นิ่งและใกล้ขึ้น", "Photo looks blurry. Hold still, move closer and try again")}
          </p>
        )}
        {busy && <p className="text-xs text-mute">{t("กำลังย่อรูป…", "Preparing photo…")}</p>}
      </section>

      {/* 3. Thumb-zone action bar: stays above the phone's bottom menu. */}
      <div className="sticky bottom-[calc(5rem+env(safe-area-inset-bottom))] z-10 -mx-1 flex gap-2 rounded-xl border border-line bg-panel/95 p-2 shadow-lg backdrop-blur lg:bottom-4">
        <label className="btn size-14 shrink-0 cursor-pointer p-0" aria-label={photo ? t("ถ่ายรูปใหม่", "Retake photo") : t("ถ่ายรูปมิเตอร์", "Take meter photo")}>
          <Icon name="camera" className="size-6" />
          <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={pick} disabled={busy || pending} />
        </label>
        <button className="btn-primary min-h-14 flex-1 text-base" disabled={pending || busy}>
          {saveLabel}{!pending && p.current === null && p.hasNext && <span aria-hidden> ›</span>}
        </button>
      </div>
    </form>
  );
}

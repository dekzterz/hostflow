"use client";
import { useState } from "react";
import { findMrzLines, parseMrz, splitGiven, type MrzResult } from "@/lib/mrz";

export type ScanFill = {
  first_name: string; middle_name: string; last_name: string; nationality: string; gender: string; birth_date: string; id_no: string; issuing_country: string;
};

/** Load the photo into a canvas, keep the bottom part (where the MRZ is), grey + strong contrast, about 1600 px wide. */
async function mrzCanvas(file: File, part: number): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, 1600 / bmp.width);
  const w = Math.round(bmp.width * scale), fullH = Math.round(bmp.height * scale);
  const h = Math.round(fullH * part);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, bmp.height * (1 - part), bmp.width, bmp.height * part, 0, 0, w, h);
  bmp.close();
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const v = Math.max(0, Math.min(255, (g - 128) * 1.6 + 128));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Reads the passport's machine-readable lines on this phone only (no AI, no upload), then lets the guest check before use. */
export function PassportScan({ file, lang, onApply }: { file: File | null; lang: "th" | "en"; onApply: (f: ScanFill) => void }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [state, setState] = useState<"idle" | "reading" | "fail">("idle");
  const [res, setRes] = useState<MrzResult | null>(null);

  async function read() {
    if (!file) return;
    setState("reading"); setRes(null);
    try {
      const { createWorker, PSM } = await import("tesseract.js");
      const worker = await createWorker("eng", 1, {
        workerPath: "/ocr/worker.min.js", corePath: "/ocr/core", langPath: "/ocr/lang", gzip: true, workerBlobURL: false,
      });
      await worker.setParameters({ tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<", tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
      let found: MrzResult | null = null;
      for (const part of [0.32, 0.5, 1]) {
        const { data } = await worker.recognize(await mrzCanvas(file, part));
        const lines = findMrzLines(data.text);
        found = lines ? parseMrz(lines[0], lines[1]) : null;
        if (found?.all_ok) break;
      }
      await worker.terminate();
      if (!found) { setState("fail"); return; }
      setRes(found); setState("idle");
    } catch {
      setState("fail");
    }
  }

  const row = (label: string, value: string, ok: boolean | null) => (
    <div className="flex justify-between gap-2 border-b border-line py-1 last:border-0">
      <span className="text-mute">{label}</span>
      <span className={ok === false ? "font-medium text-warn" : "font-medium"}>{value || "-"} {ok === false ? `⚠ ${t("โปรดตรวจ", "check")}` : ok ? "✓" : ""}</span>
    </div>
  );

  if (!file) return null;
  return (
    <div className="mt-2 space-y-2 rounded-xl bg-soft p-3 text-sm" data-testid="passport-scan">
      {!res && (
        <button type="button" className="btn w-full" onClick={read} disabled={state === "reading"}>
          {state === "reading" ? t("กำลังอ่านบนเครื่องนี้…", "Reading on this phone…") : t("อ่านข้อมูลจากรูปพาสปอร์ต", "Read details from the passport photo")}
        </button>
      )}
      {state === "idle" && !res && <p className="text-xs text-mute">{t("อ่านบนมือถือเครื่องนี้เท่านั้น ไม่ส่งรูปไปที่อื่น และไม่ใช้ AI", "Read on this phone only. The photo is not sent anywhere for reading and no AI is used.")}</p>}
      {state === "fail" && <p className="text-xs text-warn" role="alert">{t("อ่านไม่ได้ ลองถ่ายใหม่ให้เห็นแถบตัวอักษร 2 บรรทัดล่างสุดชัด ๆ หรือพิมพ์เอง", "Could not read it. Retake the photo so the two lines at the bottom are sharp, or type the details.")}</p>}
      {res && (
        <div className="space-y-2" role="group" aria-label={t("ข้อมูลที่อ่านได้", "Details read")}>
          <p className="font-medium">{t("ตรวจข้อมูลก่อนใช้", "Check before using")}</p>
          <div>
            {row(t("นามสกุล", "Last name"), res.surname, null)}
            {row(t("ชื่อ", "Given names"), res.given, null)}
            {row(t("เลขพาสปอร์ต", "Passport no."), res.passport_no.value, res.passport_no.ok)}
            {row(t("สัญชาติ", "Nationality"), res.nationality.value, res.nationality.ok)}
            {row(t("ประเทศที่ออก", "Issuing country"), res.issuing_country.value, res.issuing_country.ok)}
            {row(t("วันเกิด", "Date of birth"), res.birth_date.value, res.birth_date.ok)}
            {row(t("เพศ", "Gender"), res.gender.value, res.gender.ok)}
            {row(t("หมดอายุ", "Expires"), res.expiry_date.value, res.expiry_date.ok)}
          </div>
          {!res.all_ok && <p className="text-xs text-warn">{t("บางช่องอาจอ่านผิด กรุณาเทียบกับพาสปอร์ตจริงหลังกดใช้", "Some details may be wrong. Compare with the passport after using them.")}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn-primary" onClick={() => {
              const g = splitGiven(res.given);
              onApply({ first_name: g.first, middle_name: g.middle, last_name: res.surname, nationality: res.nationality.value,
                gender: res.gender.value, birth_date: res.birth_date.ok ? res.birth_date.value : "", id_no: res.passport_no.value,
                issuing_country: res.issuing_country.ok ? res.issuing_country.value : "" });
              setRes(null);
            }}>{t("ใช้ข้อมูลนี้ (แก้ได้)", "Use these (editable)")}</button>
            <button type="button" className="btn" onClick={() => setRes(null)}>{t("ไม่ใช้", "Discard")}</button>
          </div>
        </div>
      )}
    </div>
  );
}

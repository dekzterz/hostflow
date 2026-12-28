"use client";
import { useEffect, useRef, useState } from "react";
import { errorText } from "@/lib/errors";
import { bytesOf, combine, cover, toPages, type Area } from "@/lib/doc-pages";
import { logPdfAction, openDocAction } from "./actions";

type Doc = { id: string; mask: Area[]; shared: boolean };
type Props = { stay: string; guest: string; passport: Doc | null; result: Doc | null; caption: string; fileName: string; lang: "th" | "en" };
const HIDE_AFTER = 180000;

/** Passport and TM.30 result side by side, and the combined PDF. Files are fetched only on a tap and leave the screen after 3 minutes. */
export function DocPair({ stay, guest, passport, result, caption, fileName, lang }: Props) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [busy, setBusy] = useState<"" | "view" | "pdf">("");
  const [err, setErr] = useState("");
  const [seen, setSeen] = useState<{ passport: string[]; result: string[] } | null>(null);
  const [pdf, setPdf] = useState<{ url: string; sheets: string[] } | null>(null);
  const [big, setBig] = useState<string | null>(null);
  const urls = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clear = () => { urls.current.forEach((u) => URL.revokeObjectURL(u)); urls.current = []; setSeen(null); setPdf(null); setBig(null); };
  useEffect(() => () => { clearTimeout(timer.current); urls.current.forEach((u) => URL.revokeObjectURL(u)); }, []);
  const hold = (b: Blob) => { const u = URL.createObjectURL(b); urls.current.push(u); return u; };
  const show = (c: HTMLCanvasElement) => new Promise<string>((ok, no) => c.toBlob((b) => (b ? ok(hold(b)) : no(new Error("invalid file"))), "image/jpeg", 0.85));

  async function load(d: Doc | null, why: "view" | "pdf") {
    if (!d) return [];
    const r = await openDocAction(d.id, why);
    if (r.error || !r.data || !r.mime) throw new Error(r.error ?? "invalid file");
    return cover(await toPages(bytesOf(r.data), r.mime), d.mask);
  }
  async function run(what: "view" | "pdf") {
    setBusy(what); setErr("");
    clear(); clearTimeout(timer.current);
    try {
      const [a, b] = await Promise.all([load(passport, what), load(result, what)]);
      if (what === "view") setSeen({ passport: await Promise.all(a.map(show)), result: await Promise.all(b.map(show)) });
      else {
        const made = await combine([{ title: t("รูปหน้าพาสปอร์ต", "Passport"), pages: a }, { title: t("หลักฐานการแจ้ง ตม.30", "TM.30 result"), pages: b }], caption);
        setPdf({ url: hold(made.pdf), sheets: await Promise.all(made.sheets.map(show)) });
      }
      timer.current = setTimeout(clear, HIDE_AFTER);
    } catch (e) {
      const m = (e as Error).message;
      setErr(["not found", "the file was already deleted", "forbidden"].includes(m) ? errorText(m, lang) : t("เปิดไฟล์ไม่สำเร็จ ลองใหม่อีกครั้ง", "Could not open the file, please try again"));
    }
    setBusy("");
  }
  function print() {
    if (!pdf) return;
    void logPdfAction(stay, guest, "print");
    const apple = /iPhone|iPad/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));
    if (apple) { window.open(pdf.url, "_blank"); return; } // iPhone and iPad print from the opened PDF (Share > Print)
    document.getElementById("doc-print")?.remove();
    const f = document.createElement("iframe");
    f.id = "doc-print"; f.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0"; f.src = pdf.url;
    f.onload = () => { f.contentWindow?.focus(); f.contentWindow?.print(); };
    document.body.append(f);
  }
  const both = !!passport && !!result;
  const pane = (title: string, pics: string[], key: string, none: string) => (
    <figure className="min-w-0 space-y-1" data-pane={key}>
      <figcaption className="text-xs font-medium">{title}</figcaption>
      {pics.length === 0 && <p className="rounded-xl bg-soft p-3 text-xs text-mute">{none}</p>}
      {pics.map((u, i) => (
        <button key={u} type="button" className="block w-full" onClick={() => setBig(u)} aria-label={t("ขยายรูป", "Enlarge")}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={u} alt={`${title} ${i + 1}`} className="w-full rounded-xl border border-line" />
        </button>
      ))}
    </figure>
  );

  return (
    <div className="space-y-3" data-doc-pair>
      <div className="grid gap-2 sm:grid-cols-2">
        <button type="button" className="btn w-full" disabled={busy !== "" || (!passport && !result)} onClick={() => run("view")}>
          {busy === "view" ? t("กำลังเปิด…", "Opening…") : t("เปิดดูเอกสารคู่กัน", "View side by side")}</button>
        <button type="button" className="btn-primary w-full" disabled={busy !== "" || !both} onClick={() => run("pdf")}>
          {busy === "pdf" ? t("กำลังรวม…", "Combining…") : t("รวมเอกสาร Passport + TM.30", "Combine passport + TM.30")}</button>
      </div>
      {!both && <p className="text-xs text-mute">{t("รวม PDF ได้เมื่อมีทั้งรูปพาสปอร์ตและหลักฐาน ตม.30", "The PDF needs both the passport photo and the TM.30 result")}</p>}
      {err && <p role="alert" className="err">{err}</p>}
      {seen && (
        <div className="grid grid-cols-2 gap-2">
          {pane(t("พาสปอร์ต", "Passport"), seen.passport, "passport", t("ไม่มีรูป", "No photo"))}
          {pane(t("หลักฐาน ตม.30", "TM.30 result"), seen.result, "result", t("ยังไม่มีหลักฐาน", "No result yet"))}
        </div>
      )}
      {seen && result?.shared && <p className="text-xs text-mute">{t("แถบดำคือข้อมูลของคนอื่นในใบเดียวกัน", "The black boxes hide other people on the same file")}</p>}
      {pdf && (
        <div className="space-y-2 rounded-xl border border-line p-3" data-pdf-ready>
          <p className="text-sm font-medium">✓ {t("รวมเป็น PDF แล้ว ตรวจดูก่อนใช้", "PDF ready. Check it before you use it")}</p>
          <div className="grid grid-cols-2 gap-2">
            {pdf.sheets.map((u, i) => (
              <button key={u} type="button" onClick={() => setBig(u)} aria-label={t(`ขยายหน้า ${i + 1}`, `Enlarge page ${i + 1}`)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={u} alt={t(`หน้า ${i + 1}`, `Page ${i + 1}`)} className="w-full border border-line" />
              </button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-2">
            <a className="btn" href={pdf.url} target="_blank" rel="noopener" onClick={() => void logPdfAction(stay, guest, "open")}>{t("เปิดดู", "Open")}</a>
            <button type="button" className="btn" onClick={print}>{t("พิมพ์", "Print")}</button>
            <a className="btn" href={pdf.url} download={fileName} data-pdf-download onClick={() => void logPdfAction(stay, guest, "download")}>{t("ดาวน์โหลด", "Download")}</a>
          </div>
          <p className="text-xs text-mute">{t("ระบบไม่เก็บ PDF นี้ซ้ำ สร้างใหม่ได้ทุกครั้งตราบที่ไฟล์ต้นฉบับยังอยู่", "This PDF is not stored. You can make it again while the original files are kept.")}</p>
        </div>
      )}
      {big && (
        <button type="button" className="fixed inset-0 z-50 overflow-auto bg-black/80 p-3" onClick={() => setBig(null)} aria-label={t("ปิดรูป", "Close")}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={big} alt="" className="mx-auto max-w-full bg-white" />
        </button>
      )}
    </div>
  );
}

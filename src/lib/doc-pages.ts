// Browser only. Turns a guest document (photo or PDF) into page pictures, blacks out other people, and builds the combined PDF.
// Pages are always redrawn as pictures: text under a black box is really gone, not just hidden.
import { jpegPdf } from "./pdf-write";

export type Area = { p: number; x: number; y: number; w: number; h: number }; // page + fractions 0..1
type PdfJs = typeof import("pdfjs-dist");
let pdfjs: Promise<PdfJs> | null = null;

function reader(): Promise<PdfJs> {
  pdfjs ??= (import(/* webpackIgnore: true */ /* turbopackIgnore: true */ `${location.origin}/pdfjs/pdf.min.mjs`) as Promise<PdfJs>)
    .then((lib) => { lib.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs"; return lib; })
    .catch((e) => { pdfjs = null; throw e; });
  return pdfjs;
}
export function bytesOf(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  return { c, g };
}

/** Every page as a canvas, at most `side` pixels on the long side. */
export async function toPages(data: Uint8Array<ArrayBuffer>, mime: string, side = 2200): Promise<HTMLCanvasElement[]> {
  if (mime !== "application/pdf") {
    const bmp = await createImageBitmap(new Blob([data], { type: mime }));
    const s = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const { c, g } = canvas(bmp.width * s, bmp.height * s);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return [c];
  }
  const lib = await reader();
  const task = lib.getDocument({ data: data.slice(), cMapUrl: "/pdfjs/cmaps/", cMapPacked: true, standardFontDataUrl: "/pdfjs/standard_fonts/", wasmUrl: "/pdfjs/wasm/" });
  const doc = await task.promise;
  const out: HTMLCanvasElement[] = [];
  for (let i = 1; i <= Math.min(doc.numPages, 20); i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: side / Math.max(base.width, base.height) });
    const { c, g } = canvas(viewport.width, viewport.height);
    await page.render({ canvas: c, canvasContext: g, viewport }).promise;
    out.push(c);
  }
  await task.destroy();
  return out;
}

/** Copies of the pages with the given areas painted black. */
export function cover(pages: HTMLCanvasElement[], mask: Area[]): HTMLCanvasElement[] {
  return pages.map((src, p) => {
    const { c, g } = canvas(src.width, src.height);
    g.drawImage(src, 0, 0);
    g.fillStyle = "#000";
    // 2 px more on every side, so no edge of a letter is left
    for (const a of mask.filter((m) => m.p === p)) g.fillRect(a.x * c.width - 2, a.y * c.height - 2, a.w * c.width + 4, a.h * c.height + 4);
    return c;
  });
}

const jpeg = (c: HTMLCanvasElement, q: number) => new Promise<Uint8Array<ArrayBuffer>>((ok, no) =>
  c.toBlob(async (b) => (b ? ok(new Uint8Array(await b.arrayBuffer())) : no(new Error("invalid file"))), "image/jpeg", q));

/** One A4 sheet: a caption line, then the document as large as it fits. */
function sheet(src: HTMLCanvasElement, title: string, sub: string) {
  const W = 1654, H = 2339, M = 90, top = 230;
  const { c, g } = canvas(W, H);
  g.fillStyle = "#2f3432"; g.textBaseline = "top";
  g.font = "600 42px system-ui, 'Noto Sans Thai', Thonburi, Tahoma, sans-serif"; g.fillText(title, M, M, W - 2 * M);
  g.font = "30px system-ui, 'Noto Sans Thai', Thonburi, Tahoma, sans-serif"; g.fillText(sub, M, M + 62, W - 2 * M);
  const s = Math.min((W - 2 * M) / src.width, (H - top - M) / src.height);
  g.imageSmoothingQuality = "high";
  g.drawImage(src, (W - src.width * s) / 2, top, src.width * s, src.height * s);
  return c;
}

/** Page 1 = passport, then the TM.30 result. */
export async function combine(parts: { title: string; pages: HTMLCanvasElement[] }[], sub: string) {
  const sheets = parts.flatMap((x) => x.pages.map((p, i) => sheet(p, x.pages.length > 1 ? `${x.title} (${i + 1}/${x.pages.length})` : x.title, sub)));
  const pages = [];
  for (const c of sheets) pages.push({ jpeg: await jpeg(c, 0.88), width: c.width, height: c.height });
  return { pdf: new Blob([jpegPdf(pages)], { type: "application/pdf" }), sheets };
}

const MAX = 3 * 1024 * 1024;
/** The result file as it is (the original is kept). Only a picture that is too large or of another type is made smaller. */
export async function resultPayload(file: File): Promise<{ data: Uint8Array<ArrayBuffer>; mime: string }> {
  const data = new Uint8Array(await file.arrayBuffer());
  if (file.type === "application/pdf") {
    if (file.size > MAX) throw new Error("file is too large");
    return { data, mime: file.type };
  }
  if (["image/jpeg", "image/png", "image/webp"].includes(file.type) && file.size <= MAX) return { data, mime: file.type };
  for (const [side, q] of [[2600, 0.88], [2000, 0.8]]) {
    const [c] = await toPages(data, file.type || "image/jpeg", side);
    const small = await jpeg(c, q);
    if (small.length <= MAX) return { data: small, mime: "image/jpeg" };
  }
  throw new Error("file is too large");
}
export function b64Of(data: Uint8Array): string {
  let s = "";
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(s);
}

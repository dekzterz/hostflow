// Minimal, dependency-free .xlsx reader (values only). An .xlsx file is a ZIP of XML files:
// we read the ZIP directory, inflate the parts we need with Node's zlib, and take each cell's
// saved value (Excel stores the last calculated result of a formula, so formulas need no engine).
import { inflateRawSync } from "node:zlib";

export type Cell = string | number | boolean | null;
export type Sheet = { name: string; hidden: boolean; rows: Cell[][] };

const MAX_ENTRY = 20 * 1024 * 1024;

function unzip(buf: Buffer): Map<string, Buffer> {
  // end of central directory: last 22..65557 bytes
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not an xlsx file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("broken xlsx file");
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + elen + clen;
    if (usize > MAX_ENTRY) throw new Error("xlsx part too large");
    const lnlen = buf.readUInt16LE(local + 26), lelen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lnlen + lelen;
    const data = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, inflateRawSync(data, { maxOutputLength: MAX_ENTRY }));
  }
  return out;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function unescapeXml(s: string) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()]);
}
const attr = (tag: string, a: string) => {
  const m = new RegExp(`\\s${a}="([^"]*)"`).exec(tag);
  return m ? unescapeXml(m[1]) : null;
};
/** text of all <t> nodes inside a fragment (rich text runs joined) */
const texts = (frag: string) => {
  let s = "";
  for (const m of frag.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += unescapeXml(m[1]);
  return s;
};

function colIndex(ref: string) {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

export function readXlsx(buf: Buffer): Sheet[] {
  const z = unzip(buf);
  const get = (n: string) => z.get(n)?.toString("utf8") ?? "";
  const shared: string[] = [];
  for (const m of get("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(texts(m[1]));
  const rels = new Map<string, string>();
  for (const m of get("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id"), target = attr(m[0], "Target");
    if (id && target) rels.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  const sheets: Sheet[] = [];
  for (const m of get("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const name = attr(m[0], "name") ?? "";
    const rid = attr(m[0], "r:id");
    const path = rid ? rels.get(rid) : undefined;
    const xml = path ? get(path) : "";
    const rows: Cell[][] = [];
    for (const r of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const rn = Number(attr(`<row${r[1]}>`, "r") ?? rows.length + 1) - 1;
      const row: Cell[] = [];
      for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const head = `<c${c[1]}>`;
        const ref = attr(head, "r") ?? "";
        const t = attr(head, "t");
        const body = c[2] ?? "";
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        const v = raw === "" ? undefined : raw;
        let val: Cell = null;
        if (t === "s" && v !== undefined) val = shared[Number(v)] ?? null;
        else if (t === "inlineStr") val = texts(body);
        else if (t === "str" || t === "e") val = v !== undefined ? unescapeXml(v) : null;
        else if (t === "b") val = v === "1";
        else if (v !== undefined) val = Number(v);
        row[ref ? colIndex(ref) : row.length] = val;
      }
      rows[rn] = Array.from(row, (x) => (x === undefined ? null : x));
    }
    sheets.push({ name, hidden: /\sstate="(hidden|veryHidden)"/.test(m[0]), rows: Array.from(rows, (x) => x ?? []) });
  }
  return sheets;
}

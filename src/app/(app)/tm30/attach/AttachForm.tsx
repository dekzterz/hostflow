"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { errorText } from "@/lib/errors";
import { b64Of, resultPayload, toPages, type Area } from "@/lib/doc-pages";
import { attachResultAction } from "../actions";

export type Person = { stay: string; guest: string; name: string; sub: string; status: string; tone: string };
const key = (p: { stay: string; guest: string }) => `${p.stay}/${p.guest}`;
const OTHERS = "others";
const COLORS = ["#4f7a5a", "#b06a1f", "#3b6ea5", "#8a4a8f", "#a33a3a", "#2f8a8a"];

/** After reporting on the Immigration site: choose the person, attach the result, tick two boxes, save. */
export function AttachForm({ people, chosen, nowLocal, lang }: { people: Person[]; chosen: string[]; nowLocal: string; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const router = useRouter();
  const [pick, setPick] = useState<string[]>(chosen);
  const [q, setQ] = useState("");
  const [file, setFile] = useState<{ data: Uint8Array<ArrayBuffer>; mime: string } | null>(null);
  const [pages, setPages] = useState<{ url: string; w: number; h: number }[]>([]);
  const [strangers, setStrangers] = useState(false);
  const [areas, setAreas] = useState<Record<string, Area[]>>({});
  const [active, setActive] = useState("");
  const [page, setPage] = useState(0);
  const [drag, setDrag] = useState<Area | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [at, setAt] = useState(nowLocal);
  const [ref, setRef] = useState("");
  const [isResult, setIsResult] = useState(false);
  const [isTheirs, setIsTheirs] = useState(false);
  const [busy, setBusy] = useState<"" | "read" | "save">("");
  const [err, setErr] = useState("");
  const urls = useRef<string[]>([]);
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  const chosenPeople = pick.map((k) => people.find((p) => key(p) === k)).filter((p): p is Person => !!p);
  const several = chosenPeople.length > 1 || strangers;
  const targets = [...chosenPeople.map((p) => ({ k: key(p), name: p.name })), ...(strangers ? [{ k: OTHERS, name: t("คนอื่นที่ไม่ได้เลือก", "People not chosen") }] : [])];
  const now = targets.find((x) => x.k === active) ?? targets.find((x) => !areas[x.k]?.length) ?? targets[0];
  const missing = several ? targets.filter((x) => !areas[x.k]?.length) : [];
  const color = (k: string) => (k === OTHERS ? "#222" : COLORS[Math.max(0, pick.indexOf(k)) % COLORS.length]);
  const list = people.filter((p) => pick.includes(key(p)) || `${p.name} ${p.sub}`.toLowerCase().includes(q.trim().toLowerCase()));

  async function read(f: File | undefined) {
    setErr(""); setFile(null); setPages([]); setAreas({}); setPage(0); setIsResult(false); setIsTheirs(false);
    urls.current.forEach((u) => URL.revokeObjectURL(u)); urls.current = [];
    if (!f) return;
    setBusy("read");
    try {
      const p = await resultPayload(f);
      const cs = await toPages(p.data, p.mime, 1800);
      setPages(await Promise.all(cs.map((c) => new Promise<{ url: string; w: number; h: number }>((ok, no) => c.toBlob((b) => {
        if (!b) return no(new Error("invalid file"));
        const url = URL.createObjectURL(b); urls.current.push(url); ok({ url, w: c.width, h: c.height });
      }, "image/jpeg", 0.85)))));
      setFile(p);
    } catch (e) { setErr(errorText((e as Error).message === "file is too large" ? "file is too large" : "invalid file", lang)); }
    setBusy("");
  }
  const point = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const c = (v: number) => Math.min(1, Math.max(0, v));
    return { x: c((e.clientX - r.left) / r.width), y: c((e.clientY - r.top) / r.height) };
  };
  const box = (a: { x: number; y: number }, b: { x: number; y: number }): Area => ({ p: page, x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
  function drop(e: React.PointerEvent<HTMLDivElement>) {
    if (!start.current || !now) return;
    const a = box(start.current, point(e));
    start.current = null; setDrag(null);
    if (a.w < 0.02 || a.h < 0.008) return; // a tap, not a box
    setAreas((m) => ({ ...m, [now.k]: [...(m[now.k] ?? []), a] }));
    setActive("");
  }
  async function save() {
    if (!file) return;
    setBusy("save"); setErr("");
    const r = await attachResultAction({
      people: chosenPeople.map((p) => ({ stay: p.stay, guest: p.guest, areas: several ? areas[key(p)] ?? [] : [] })),
      other_areas: strangers ? areas[OTHERS] ?? [] : [], reported_at: at, reference: ref.trim(), mime: file.mime, b64: b64Of(file.data), is_result: isResult, is_theirs: isTheirs,
    }).catch(() => ({ error: "network" }));
    if (!r.error) return router.push(chosenPeople.length === 1 ? `/tm30/${key(chosenPeople[0])}?ok=1` : "/tm30/documents?ok=1");
    setErr(r.error === "network" ? t("บันทึกไม่สำเร็จ ยังไม่มีอะไรถูกบันทึก ลองใหม่อีกครั้ง", "Not saved. Nothing was stored, please try again") : errorText(r.error, lang));
    setBusy("");
  }
  const ready = !!file && chosenPeople.length > 0 && missing.length === 0 && isResult && isTheirs && !!at && busy === "";
  const names = chosenPeople.map((p) => p.name).join(", ");

  return (
    <div className="space-y-4">
      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("1. เลือกผู้เข้าพัก", "1. Choose the guest")}</h2>
        {people.length > 6 && <input className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("พิมพ์ชื่อหรือห้อง", "Type a name or room")} aria-label={t("ค้นหาผู้เข้าพัก", "Find a guest")} />}
        <ul className="max-h-80 divide-y divide-line overflow-y-auto">
          {list.map((p) => (
            <li key={key(p)}><label className="flex min-h-12 items-center gap-3 py-2">
              <input type="checkbox" className="size-6 shrink-0 accent-[var(--sage)]" checked={pick.includes(key(p))}
                onChange={(e) => { setPick((x) => (e.target.checked ? [...x, key(p)] : x.filter((k) => k !== key(p)))); setAreas({}); setIsTheirs(false); }} />
              <span className="min-w-0 flex-1"><b className="block">{p.name}</b><span className="text-xs text-mute">{p.sub}</span></span>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${p.tone}`}>{p.status}</span>
            </label></li>
          ))}
        </ul>
        {list.length === 0 && <p className="text-mute">{t("ไม่พบชื่อนี้", "No match")}</p>}
        <p className="text-xs text-mute">{t("ถ้าผลการแจ้งใบเดียวมีหลายคน ให้เลือกทุกคนพร้อมกัน", "If one result covers several people, choose all of them")}</p>
      </section>

      <section className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("2. แนบผลการแจ้งที่สำเร็จ", "2. Attach the official result")}</h2>
        <label className="label" htmlFor="result-file">{t("ภาพหน้าจอหรือ PDF", "Screenshot or PDF")}</label>
        <input id="result-file" type="file" accept="image/*,application/pdf" className="field py-2" disabled={busy !== ""} onChange={(e) => read(e.target.files?.[0])} />
        {busy === "read" && <p className="text-mute">{t("กำลังอ่านไฟล์…", "Reading the file…")}</p>}
        {file && pages[page] && (
          <>
            <label className="flex items-start gap-3 py-1"><input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[var(--sage)]" checked={strangers} onChange={(e) => { setStrangers(e.target.checked); setAreas((m) => ({ ...m, [OTHERS]: [] })); }} />
              <span>{t("ในไฟล์มีชื่อคนอื่นที่ไม่ได้เลือกด้วย", "The file also names people I did not choose")}</span></label>
            {several && (
              <div className="space-y-2 rounded-xl bg-soft p-3" data-mark>
                <p className="font-medium">{t("ลากกรอบครอบข้อมูลของแต่ละคน", "Drag a box around each person's details")}</p>
                <p className="text-xs text-mute">{t("เวลาสร้างเอกสารของคนหนึ่ง ระบบจะปิดกรอบของคนอื่นให้เป็นสีดำ", "In one person's document, everyone else's box is blacked out")}</p>
                <div className="flex flex-wrap gap-2">
                  {targets.map((x) => (
                    <button key={x.k} type="button" onClick={() => setActive(x.k)} aria-pressed={now?.k === x.k} data-target={x.name}
                      className={`btn min-h-10 px-3 text-xs ${now?.k === x.k ? "bg-sage2 font-semibold" : ""}`} style={{ borderColor: color(x.k) }}>
                      {areas[x.k]?.length ? "✓ " : ""}{x.name}</button>
                  ))}
                  {Object.values(areas).some((a) => a.length > 0) && <button type="button" className="btn min-h-10 px-3 text-xs" onClick={() => { setAreas({}); setActive(""); }}>{t("ลากใหม่ทั้งหมด", "Start again")}</button>}
                </div>
                {now && <p className="text-xs">{t("กำลังลากกรอบของ", "Now marking")}: <b>{now.name}</b></p>}
              </div>
            )}
            <div className="relative select-none" data-result-page style={several ? { touchAction: "none", cursor: "crosshair" } : undefined}
              onPointerDown={several ? (e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = point(e); } : undefined}
              onPointerMove={several ? (e) => { if (start.current) setDrag(box(start.current, point(e))); } : undefined}
              onPointerUp={several ? drop : undefined} onPointerCancel={() => { start.current = null; setDrag(null); }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={pages[page].url} alt={t("ผลการแจ้ง", "Result")} draggable={false} className="w-full rounded-xl border border-line" />
              {several && targets.flatMap((x) => (areas[x.k] ?? []).filter((a) => a.p === page).map((a, i) => <Box key={x.k + i} a={a} c={color(x.k)} name={x.name} />))}
              {drag && now && <Box a={drag} c={color(now.k)} name="" />}
            </div>
            {pages.length > 1 && (
              <div className="flex items-center justify-between gap-2">
                <button type="button" className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button>
                <span>{t("หน้า", "Page")} {page + 1}/{pages.length}</span>
                <button type="button" className="btn" disabled={page === pages.length - 1} onClick={() => setPage(page + 1)}>›</button>
              </div>
            )}
          </>
        )}
      </section>

      <section className="card space-y-3 text-sm">
        <h2 className="font-semibold">{t("3. ตรวจและบันทึก", "3. Check and save")}</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          <div><label className="label" htmlFor="reported_at">{t("วันเวลาที่แจ้งสำเร็จ", "Reported at")}</label>
            <input id="reported_at" type="datetime-local" className="field" value={at} max={nowLocal} onChange={(e) => setAt(e.target.value)} /></div>
          <div><label className="label" htmlFor="reference">{t("เลขอ้างอิง (ถ้ามี)", "Reference number (if any)")}</label>
            <input id="reference" className="field" maxLength={100} autoComplete="off" value={ref} onChange={(e) => setRef(e.target.value)} /></div>
        </div>
        <label className="flex items-start gap-3"><input id="is_result" type="checkbox" className="mt-0.5 size-6 shrink-0 accent-[var(--sage)]" disabled={!file} checked={isResult} onChange={(e) => setIsResult(e.target.checked)} />
          <span>{t("ไฟล์นี้เป็นหน้าที่ ตม. รับแจ้งสำเร็จแล้ว ไม่ใช่หน้ากรอกข้อมูลที่ยังไม่ได้ส่ง", "This file is the accepted result from Immigration, not the form before sending")}</span></label>
        <label className="flex items-start gap-3"><input id="is_theirs" type="checkbox" className="mt-0.5 size-6 shrink-0 accent-[var(--sage)]" disabled={!file || chosenPeople.length === 0} checked={isTheirs} onChange={(e) => setIsTheirs(e.target.checked)} />
          <span>{names ? t(`ดูชื่อหรือเลขพาสปอร์ตในไฟล์แล้ว เป็นของ ${names}`, `I checked the name or passport number in the file: it is for ${names}`) : t("ดูชื่อหรือเลขพาสปอร์ตในไฟล์แล้ว ตรงกับคนที่เลือก", "I checked the name or passport number in the file: it matches")}</span></label>
        {file && missing.length > 0 && <p className="text-warn">{t("ยังไม่ได้ลากกรอบของ", "Not marked yet")}: {missing.map((x) => x.name).join(", ")}</p>}
        {err && <p role="alert" className="err">{err}</p>}
        <button type="button" className="btn-primary w-full" disabled={!ready} onClick={save}>{busy === "save" ? t("กำลังบันทึก…", "Saving…") : t("บันทึก แจ้งสำเร็จแล้ว", "Save as reported")}</button>
      </section>
    </div>
  );
}

function Box({ a, c, name }: { a: Area; c: string; name: string }) {
  return (
    <span className="pointer-events-none absolute overflow-hidden rounded border-2 text-[10px] leading-none" data-box={name}
      style={{ left: `${a.x * 100}%`, top: `${a.y * 100}%`, width: `${a.w * 100}%`, height: `${a.h * 100}%`, borderColor: c, background: `${c}33` }}>
      {name && <span className="px-1 text-white" style={{ background: c }}>{name}</span>}
    </span>
  );
}

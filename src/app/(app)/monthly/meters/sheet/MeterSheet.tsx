"use client";
import { Icon } from "@/components/Icon";

import Link from "next/link";
import { useActionState, useRef, useState, useTransition } from "react";
import { FLAG_TEXT, GROUPS, groupOf, meterFlag, unitsUsed, type Limits, type RoomState } from "@/lib/meter";
import { parseMoney } from "@/lib/money";
import { fileToPayload } from "@/lib/shrink";
import type { PhotoResult } from "@/lib/meter-photo";
import { saveMeterSheetAction, type SheetResult } from "../round/actions";
import { readSheetPhotoAction } from "./actions";

type Row = {
  room_id: string; code: string; mode: string; required: boolean; state: RoomState; prev: number | null; avg3: number | null; reading: number | null; replaced: boolean;
  type?: string | null; tenant?: string | null; billable?: boolean; price?: number | null;
};
const MODE: Record<string, [string, string]> = {
  monthly: ["รายเดือน", "Monthly"], flex: ["รายเดือน", "Monthly"], daily: ["รายวัน", "Daily"], storage: ["ห้องเก็บของ", "Storage"],
};
const baht = (n: number) => n.toLocaleString("th-TH", { maximumFractionDigits: 2 });

const ERR: Record<string, [string, string]> = {
  "reading is lower than last month": ["เลขน้อยกว่าเดือนก่อน ถ้าเปลี่ยนมิเตอร์ให้บันทึกในหน้าจดทีละห้อง", "Lower than last month. For a new meter, use the room-by-room screen."],
  "invalid file": ["รูปใช้ไม่ได้ ลองถ่ายใหม่", "This photo cannot be used"],
  "please give a reason": ["แก้เลขที่บันทึกแล้ว ต้องใส่เหตุผล", "Changing a saved number needs a reason"],
  "this reading is on an issued bill; void the bill first": ["เลขนี้อยู่ในบิลที่ออกแล้ว ต้องยกเลิกบิลก่อน", "This number is on an issued bill; void the bill first"],
  money_invalid: ["ตัวเลขไม่ถูกต้อง", "Not a valid number"],
};
const AI_ERR: Record<string, [string, string]> = {
  off: ["ยังไม่ได้เปิดใช้ AI อ่านรูป", "Photo reading is not turned on"],
  file: ["ไฟล์รูปใช้ไม่ได้ ลองถ่ายใหม่", "This photo cannot be used. Try another one."],
  forbidden: ["เฉพาะเจ้าของหรือแอดมินเท่านั้น", "Owner or admin only"],
  unreadable: ["AI อ่านเลขจากรูปนี้ไม่ได้ ลองถ่ายให้ชัดและตรงขึ้น หรือพิมพ์เอง", "Could not read numbers from this photo. Try a clearer, straighter photo, or type them."],
  ai: ["ติดต่อ AI ไม่สำเร็จ ลองใหม่อีกครั้ง หรือพิมพ์เอง", "Could not reach the AI. Try again, or type the numbers."],
};

export function MeterSheet({ rooms, month, lang, limits, aiOn = false }: { rooms: Row[]; month: string; lang: string; limits: Limits; aiOn?: boolean }) {
  const en = lang === "en";
  const tx = (p: [string, string]) => (en ? p[1] : p[0]);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [state, action, pending] = useActionState<SheetResult | undefined, FormData>(saveMeterSheetAction, undefined);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  // Numbers suggested by the AI from a photo: shown highlighted, never saved until a person ticks "checked" and saves.
  const [aiRooms, setAiRooms] = useState<Set<string>>(new Set());
  const [aiResult, setAiResult] = useState<PhotoResult | null>(null);
  const [aiError, setAiError] = useState("");
  const [aiChecked, setAiChecked] = useState(false);
  const [reading, startReading] = useTransition();
  const [filter, setFilter] = useState<"all" | "todo" | "done">("all");
  // One photo per row, shrunk on the device; sent only together with a new or changed number.
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [photoErr, setPhotoErr] = useState("");
  const addPhoto = async (id: string, file: File | undefined) => {
    if (!file) return;
    setPhotoErr("");
    try {
      const { b64, mime } = await fileToPayload(file, 1280);
      if (mime !== "image/jpeg") throw new Error("type");
      setPhotos((p) => ({ ...p, [id]: b64 }));
    } catch { setPhotoErr("file"); }
  };
  const readPhoto = (file: File | undefined) => {
    if (!file) return;
    setAiError(""); setAiResult(null);
    startReading(async () => {
      try {
        const { b64, mime } = await fileToPayload(file, 2000);
        const res = await readSheetPhotoAction(month, b64, mime);
        if (res.error || !res.result) { setAiError(res.error ?? "ai"); return; }
        const r = res.result;
        setVals((v) => { const n = { ...v }; for (const f of r.filled) n[f.room_id] = f.value; return n; });
        setAiRooms(new Set(r.filled.map((f) => f.room_id)));
        setAiChecked(false);
        setAiResult(r);
      } catch {
        setAiError("file");
      }
    });
  };
  // Enter goes down the table in the order it is shown (grouped), skipping rows that cannot be typed in.
  const editable = GROUPS.flatMap((g) => rooms.filter((r) => groupOf(r.mode) === g.key && !r.replaced));
  const order = new Map(editable.map((r, i) => [r.room_id, i]));

  const rowInfo = (r: Row) => {
    const raw = vals[r.room_id];
    const typed = raw !== undefined && raw.trim() !== "";
    const parsed = typed ? parseMoney(raw) : null;
    const num = parsed === null ? null : Number(parsed);
    const shown = typed ? num : r.reading;
    const changed = typed && num !== null && r.reading !== null && num !== r.reading;
    const isNew = typed && num !== null && r.reading === null;
    const units = r.state === "needs_opening" && r.reading === null ? null : unitsUsed(r.prev, shown, null);
    const flag = meterFlag(units, r.avg3, r.required, limits);
    return { typed, bad: typed && parsed === null, changed, isNew, units, flag };
  };
  const pendingRows = rooms.filter((r) => { const i = rowInfo(r); return i.changed || i.isNew; });
  const aiPending = pendingRows.filter((r) => aiRooms.has(r.room_id)).length;
  const isDone = (r: Row) => r.reading !== null || r.replaced;
  const shownRooms = rooms.filter((r) => filter === "all" || (filter === "done" ? isDone(r) : !isDone(r)));
  const doneCount = rooms.filter(isDone).length;
  const blockers = rooms.filter((r) => { const i = rowInfo(r); return i.bad || ((i.changed || i.isNew) && i.flag === "lower"); });

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, id: string) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const i = order.get(id) ?? 0;
    inputs.current[i + 1]?.focus();
  };

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="month" value={month} />
      {state?.done !== undefined && (
        <p role="status" className={`rounded-xl p-3 text-sm ${state.errors?.length ? "bg-warn-bg text-warn" : "bg-sage2 text-sage"}`}>
          {en ? `Saved ${state.done} room(s).` : `บันทึกแล้ว ${state.done} ห้อง`}
          {!!state.errors?.length && (en ? ` ${state.errors.length} not saved, see below.` : ` ยังไม่บันทึก ${state.errors.length} ห้อง ดูด้านล่าง`)}
        </p>
      )}
      {!!state?.errors?.length && (
        <ul className="space-y-1 rounded-xl border-[1.5px] border-bad bg-bad-bg p-3 text-sm text-bad" role="alert">
          {state.errors.map((e) => <li key={e.room}><b>{e.code}</b>: {ERR[e.error] ? tx(ERR[e.error]) : e.error}</li>)}
        </ul>
      )}
      {state?.error && <p className="err">{state.error}</p>}
      {state?.made !== undefined && state.made > 0 && (
        <p role="status" className="rounded-xl bg-sage2 p-3 text-sm text-sage" data-made>
          {en ? `All billable rooms are read. ${state.made} draft bill(s) were made. Check them before issuing.` : `จดครบทุกห้องที่ต้องออกบิลแล้ว ระบบสร้างบิลร่าง ${state.made} ใบ กรุณาตรวจก่อนออกบิล`}{" "}
          <Link href={`/monthly/bills?month=${month}`} className="font-semibold underline">{en ? "Check draft bills ›" : "ตรวจบิลร่าง ›"}</Link>
        </p>
      )}
      {photoErr && <p className="err" role="alert">{tx(AI_ERR.file)}</p>}

      <div className="flex flex-wrap items-center gap-2 print:hidden" data-sheet-tools>
        <div className="flex gap-1 rounded-xl bg-soft p-1" role="group" aria-label={en ? "Show" : "แสดง"}>
          {([["all", en ? `All ${rooms.length}` : `ทั้งหมด ${rooms.length}`], ["todo", en ? `Not read ${rooms.length - doneCount}` : `ยังไม่จด ${rooms.length - doneCount}`], ["done", en ? `Read ${doneCount}` : `จดแล้ว ${doneCount}`]] as const).map(([k, label]) => (
            <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k} data-filter={k}
              className={`min-h-10 rounded-lg px-3 text-sm ${filter === k ? "bg-panel font-semibold text-sage shadow-sm" : "text-mute"}`}>{label}</button>
          ))}
        </div>
        <button type="button" className="btn ml-auto" onClick={() => window.print()} data-print-sheet>
          <span aria-hidden>🖨️</span> {en ? "Print meter sheet" : "พิมพ์ใบจดมิเตอร์"}</button>
      </div>

      {aiOn && (
        <section className="card space-y-2 p-3 print:hidden" data-meter-photo>
          <div className="flex flex-wrap items-center gap-3">
            <label className={`btn cursor-pointer ${reading ? "pointer-events-none opacity-50" : ""}`}>
              <Icon name="camera" className="size-5" /> {reading ? (en ? "Reading the photo…" : "AI กำลังอ่านรูป…") : en ? "Fill from a photo of the paper sheet" : "กรอกจากรูปใบจดมิเตอร์"}
              <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={reading}
                onChange={(e) => { readPhoto(e.target.files?.[0]); e.target.value = ""; }} data-meter-photo-input />
            </label>
            <span className="text-xs text-mute">{en
              ? "AI suggests numbers for rooms not saved yet. Only the photo and room numbers are sent. Check every number before saving."
              : "AI จะเติมเลขให้เฉพาะห้องที่ยังไม่บันทึก ส่งไปแค่รูปและเลขห้อง ต้องตรวจทุกตัวก่อนบันทึก"}</span>
          </div>
          {aiError && <p className="err" role="alert">{AI_ERR[aiError] ? tx(AI_ERR[aiError]) : aiError}</p>}
          {aiResult && (
            <div role="status" className="rounded-xl bg-warn-bg p-3 text-sm text-warn" data-meter-photo-result>
              <b>{en ? `AI filled ${aiResult.filled.length} room(s) (yellow). Nothing is saved yet.` : `AI เติมเลขให้ ${aiResult.filled.length} ห้อง (แถบสีเหลือง) ยังไม่ได้บันทึก`}</b>
              {aiResult.unread.length > 0 && <span className="block">{en ? "Not read, please type: " : "อ่านไม่ได้ กรุณาพิมพ์เอง: "}{aiResult.unread.join(", ")}</span>}
              {aiResult.skipped.length > 0 && <span className="block">{en ? "Already saved, not changed: " : "บันทึกไว้แล้ว ไม่ได้เปลี่ยน: "}{aiResult.skipped.join(", ")}</span>}
              {aiResult.unknown.length > 0 && <span className="block">{en ? "Not rooms here, ignored: " : "ไม่ใช่ห้องในระบบ ข้ามไป: "}{aiResult.unknown.join(", ")}</span>}
            </div>
          )}
        </section>
      )}

      {GROUPS.map((g) => {
        const list = shownRooms.filter((r) => groupOf(r.mode) === g.key);
        if (!list.length) return null;
        return (
          <section key={g.key} className="card relative overflow-x-auto p-0">
            <h2 className="border-b border-line bg-soft px-3 py-2 text-sm font-semibold">{en ? g.en : g.th} · {list.length}
              {g.key !== "monthly" && <span className="ml-2 font-normal text-mute">{en ? "No monthly bill. Electricity is an internal cost." : "ไม่ออกบิลรายเดือน ค่าไฟเป็นต้นทุนของที่พัก"}</span>}</h2>
            <table className="w-full min-w-[1040px] table-fixed text-sm print:min-w-0">
              <colgroup><col className="w-20" /><col className="w-28" /><col className="w-40" /><col className="w-24" /><col className="w-36" /><col className="w-20" /><col className="w-28" /><col className="w-24 print:w-0" /><col /></colgroup>
              <thead className="text-left text-xs text-mute">
                <tr>
                  <th className="px-3 py-2">{en ? "Room" : "เลขห้อง"}</th>
                  <th className="px-3 py-2">{en ? "Type" : "ประเภทห้อง"}</th>
                  <th className="px-3 py-2">{en ? "Tenant" : "ผู้เช่า"}</th>
                  <th className="px-3 py-2 text-right">{en ? "Previous" : "เลขก่อนหน้า"}</th>
                  <th className="px-3 py-2">{en ? "Latest" : "เลขล่าสุด"}</th>
                  <th className="px-3 py-2 text-right">{en ? "Units" : "หน่วย"}</th>
                  <th className="px-3 py-2 text-right">{en ? "Electricity" : "ค่าไฟ"}</th>
                  <th className="px-3 py-2 print:hidden">{en ? "Photo" : "รูป"}</th>
                  <th className="px-3 py-2">{en ? "Status" : "สถานะ"}</th>
                </tr>
              </thead>
              <tbody>
                {list.map((r) => {
                  const i = rowInfo(r);
                  const idx = order.get(r.room_id);
                  const err = state?.errors?.find((e) => e.room === r.room_id);
                  return (
                    <tr key={r.room_id} data-ai={aiRooms.has(r.room_id) || undefined} className={`border-t border-line align-middle ${err || i.flag === "lower" || i.bad ? "bg-bad-bg" : i.flag || aiRooms.has(r.room_id) ? "bg-warn-bg" : ""}`}>
                      <th className="px-3 py-1.5 text-left">
                        {r.code}
                        {aiRooms.has(r.room_id) && <span className="block text-xs font-normal text-warn">{en ? "From photo: check" : "จากรูป: ตรวจสอบ"}</span>}
                        {r.state === "needs_opening" && <span className="block text-xs font-normal text-warn">{en ? "Opening number" : "เลขตั้งต้น"}</span>}
                      </th>
                      <td className="px-3 py-1.5 text-xs">{r.type ?? tx(MODE[r.mode] ?? MODE.monthly)}
                        {r.type && <span className="block text-mute">{tx(MODE[r.mode] ?? MODE.monthly)}</span>}</td>
                      <td className="truncate px-3 py-1.5 text-xs" title={r.tenant ?? undefined}>{r.tenant ?? <span className="text-mute">{r.mode === "daily" ? (en ? "Guests (Airbnb)" : "แขกรายวัน") : r.mode === "storage" ? "–" : en ? "Vacant" : "ว่าง"}</span>}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-mute">{r.prev ?? "–"}</td>
                      <td className="px-3 py-1.5">
                        {r.replaced ? (
                          <Link href={`/monthly/meters/round/${r.room_id}?month=${month}`} className="text-xs text-sage">{en ? "New meter: edit room by room ›" : "เปลี่ยนมิเตอร์: แก้ในหน้าทีละห้อง ›"}</Link>
                        ) : (
                          <>
                            <input type="hidden" name={`c_${r.room_id}`} value={r.code} />
                            <input ref={(el) => { if (idx !== undefined) inputs.current[idx] = el; }}
                              name={i.changed || i.isNew ? `v_${r.room_id}` : undefined} inputMode="decimal" autoComplete="off"
                              value={vals[r.room_id] ?? (r.reading ?? "").toString()} onChange={(e) => { const val = e.target.value; setVals((v) => ({ ...v, [r.room_id]: val })); if (aiRooms.has(r.room_id)) setAiRooms((s) => { const n = new Set(s); n.delete(r.room_id); return n; }); }}
                              onKeyDown={(e) => onKey(e, r.room_id)} aria-label={`${en ? "Room" : "ห้อง"} ${r.code}`} aria-invalid={i.bad || i.flag === "lower" || undefined}
                              className={`field min-h-10 w-32 tabular-nums ${i.changed || i.isNew ? "border-sage" : ""}`} />
                          </>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{i.units ?? "–"}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums" data-electric>
                        {r.price != null && i.units != null && i.units >= 0 ? <>{baht(Math.round(i.units * r.price * 100) / 100)}{!r.billable && <span className="block text-xs text-mute">{en ? "cost" : "ต้นทุน"}</span>}</> : <span className="text-mute">–</span>}
                      </td>
                      <td className="px-3 py-1.5 print:hidden">
                        {!r.replaced && (
                          <label className={`inline-flex min-h-10 cursor-pointer items-center gap-1 rounded-lg border px-2 text-xs ${photos[r.room_id] ? "border-sage text-sage" : "border-line text-mute"}`} title={en ? "Take or choose a photo" : "ถ่ายรูปหรือเลือกจากอัลบั้ม"}>
                            <Icon name="camera" className="size-4" />{photos[r.room_id] ? (en ? "Added" : "แนบแล้ว") : (en ? "Photo" : "รูป")}
                            <input type="file" accept="image/*" className="sr-only" data-row-photo={r.code} aria-label={`${en ? "Photo" : "รูป"} ${r.code}`}
                              onChange={(e) => { void addPhoto(r.room_id, e.target.files?.[0]); e.target.value = ""; }} />
                          </label>
                        )}
                        {photos[r.room_id] && (i.changed || i.isNew) && <input type="hidden" name={`p_${r.room_id}`} value={photos[r.room_id]} />}
                        {photos[r.room_id] && !(i.changed || i.isNew) && <span className="block text-[11px] text-warn">{en ? "Type the number to save it" : "พิมพ์เลขเพื่อบันทึกพร้อมรูป"}</span>}
                      </td>
                      <td className="px-3 py-1.5">
                        {r.avg3 != null && <span className="block text-[11px] text-mute">{en ? "3-month avg" : "เฉลี่ย 3 เดือน"} {r.avg3}</span>}
                        {i.bad && <span className="text-xs text-bad">{tx(ERR.money_invalid)}</span>}
                        {!i.bad && i.flag && <span className={`block text-xs ${i.flag === "lower" ? "text-bad" : "text-warn"}`}>{tx(FLAG_TEXT[i.flag])}</span>}
                        {i.changed && (
                          <input name={`why_${r.room_id}`} required maxLength={300} className="field mt-1 min-h-9 w-full text-xs"
                            placeholder={en ? "Why the number changed (required)" : "เหตุผลที่แก้เลข (จำเป็น)"} aria-label={`${en ? "Reason" : "เหตุผล"} ${r.code}`} />
                        )}
                        {!i.typed && r.reading !== null && <span className="text-xs text-ok">{en ? "Saved" : "บันทึกแล้ว"}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        );
      })}

      <div className="sticky bottom-20 z-10 lg:bottom-2 print:hidden flex flex-wrap items-center gap-3 rounded-xl border border-line bg-panel p-3 shadow-lg">
        <span className="text-sm text-mute">
          {en ? `${pendingRows.length} room(s) to save` : `รอบันทึก ${pendingRows.length} ห้อง`}
          {blockers.length > 0 && <b className="ml-2 text-bad">{en ? `Fix ${blockers.length} red row(s) first` : `แก้แถวสีแดง ${blockers.length} แถวก่อน`}</b>}
        </span>
        {aiPending > 0 ? (
          <label className="flex items-center gap-2 text-sm font-semibold text-warn">
            <input type="checkbox" checked={aiChecked} onChange={(e) => setAiChecked(e.target.checked)} className="size-5" data-ai-checked />
            {en ? `I checked all ${aiPending} number(s) from the photo` : `ตรวจเลขจากรูปครบ ${aiPending} ห้องแล้ว`}
          </label>
        ) : (
          <span className="text-xs text-mute">{en ? "Each row can have a photo of its meter." : "แนบรูปมิเตอร์ได้ทุกแถว"}</span>
        )}
        <button className="btn-primary ml-auto disabled:cursor-not-allowed disabled:opacity-50" disabled={pending || pendingRows.length === 0 || blockers.length > 0 || (aiPending > 0 && !aiChecked)}>
          {pending ? (en ? "Saving…" : "กำลังบันทึก…") : en ? "Save all" : "บันทึกทั้งหมด"}
        </button>
      </div>
    </form>
  );
}

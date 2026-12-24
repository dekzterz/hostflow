"use client";
import { useMemo, useRef, useState } from "react";

export type GridRow = {
  id: string; code: string;
  electric: Side;
  water: Side;
  price: number | null;           // baht per electric unit, null when hidden or not set
  noBill?: boolean;               // read for tracking only (office / storage); left out of the bill totals
};
/** prev = last saved reading before this month; cur = saved reading for this month; newStart = a replaced meter's first number. */
type Side = { prev: number | null; cur: number | null; has: boolean; newStart?: number | null };
type Kind = "electric" | "water";
const fmt = (n: number | null | undefined) => (n === null || n === undefined ? "–" : n.toLocaleString("en-US"));
const KINDS: Kind[] = ["electric", "water"];

/** Spreadsheet-style meter entry: Tab or Enter moves on, units and an electric estimate update as you type. Saves through the same form. */
export function MeterGrid({ rows, lang }: { rows: GridRow[]; lang: string }) {
  const th = lang !== "en";
  const t = (a: string, b: string) => (th ? a : b);
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.flatMap((r) => KINDS.map((k) => [`${k}_${r.id}`, r[k].cur === null ? "" : String(r[k].cur)]))));
  const [show, setShow] = useState<"all" | "todo" | "done">("all");
  // Saved numbers stay locked until "แก้ไข" is pressed, so nothing is changed by accident.
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const refs = useRef<Record<string, HTMLInputElement | null>>({});

  const num = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? null : Number(s));
  const units = (r: GridRow, k: Kind) => {
    const v = num(vals[`${k}_${r.id}`] ?? "");
    const base = r[k].newStart ?? r[k].prev;
    return v === null || base === null || base === undefined ? null : Math.round((v - base) * 100) / 100;
  };
  // Done when electric is read; water counts only for rooms that already have a water reading (many rooms pay water per person).
  const done = (r: GridRow) => num(vals[`electric_${r.id}`] ?? "") !== null && (r.water.prev === null || num(vals[`water_${r.id}`] ?? "") !== null);
  const visible = rows.filter((r) => show === "all" || (show === "done") === done(r));
  const doneCount = rows.filter(done).length;
  const totals = useMemo(() => {
    let e = 0, w = 0, baht = 0;
    for (const r of rows) {
      if (r.noBill) continue;
      const ue = units(r, "electric"), uw = units(r, "water");
      if (ue !== null && ue > 0) { e += ue; if (r.price !== null) baht += ue * r.price; }
      if (uw !== null && uw > 0) w += uw;
    }
    return { e: Math.round(e * 100) / 100, w: Math.round(w * 100) / 100, baht: Math.round(baht) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vals, rows]);
  const anyPrice = rows.some((r) => r.price !== null);
  const changes = rows.flatMap((r) => KINDS.filter((k) => r[k].cur !== null && num(vals[`${k}_${r.id}`] ?? "") !== r[k].cur)
    .map((k) => ({ r, k, from: r[k].cur, to: vals[`${k}_${r.id}`] ?? "" })));
  const cancel = (name: string, cur: number | null) => { setVals((v) => ({ ...v, [name]: cur === null ? "" : String(cur) })); setEditing((e) => ({ ...e, [name]: false })); };
  // Water is charged per person, so its columns only appear once a room already has a water meter reading.
  const showWater = rows.some((r) => r.water.prev !== null);
  const kinds: Kind[] = showWater ? KINDS : ["electric"];

  /** Enter jumps to the same column in the next visible room (Tab already moves across). */
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>, idx: number, k: Kind) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    for (let i = idx + 1; i < visible.length; i++) {
      const el = refs.current[`${k}_${visible[i].id}`];
      if (el) { el.focus(); el.select(); return; }
    }
    const other = k === "electric" ? "water" : "electric";
    const first = visible.find((r) => refs.current[`${other}_${r.id}`]);
    if (k === "electric" && first) refs.current[`${other}_${first.id}`]?.focus();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label={t("แสดง", "Show")}>
        {([["all", t("ทั้งหมด", "All"), rows.length], ["todo", t("ยังไม่จด", "To read"), rows.length - doneCount], ["done", t("จดแล้ว", "Done"), doneCount]] as const).map(([k, label, n]) => (
          <button key={k} type="button" onClick={() => setShow(k)} data-show={k} aria-pressed={show === k}
            className={`rounded-full border px-3 py-1.5 ${show === k ? "border-ink bg-ink text-bg" : "border-line bg-panel"}`}>{label} <span className="opacity-70">{n}</span></button>
        ))}
        <span className="ml-auto text-xs text-mute">{t("กด Tab หรือ Enter เพื่อไปช่องถัดไป", "Press Tab or Enter to move on")}</span>
      </div>
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-soft text-left text-xs text-mute">
            <tr>
              <th className="p-2">{t("ห้อง", "Room")}</th>
              <th className="p-2 text-right">{t("ค่าไฟ (1) ครั้งก่อน", "Elec (1) prev")}</th><th className="p-2">{t("ค่าไฟ (2) ครั้งนี้", "Elec (2) now")}</th><th className="p-2 text-right">{t("ใช้", "Used")}</th>
              {showWater && <><th className="p-2 text-right">{t("น้ำก่อน", "Water prev")}</th><th className="p-2">{t("น้ำเดือนนี้", "Water now")}</th><th className="p-2 text-right">{t("ใช้", "Used")}</th></>}
              {anyPrice && <th className="p-2 text-right">{t("ค่าไฟประมาณ", "Elec est.")}</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map((r, idx) => (
              <tr key={r.id} className="border-t border-line" data-meter-room={r.code} data-done={done(r) ? "1" : "0"}>
                <th className="p-2 text-left">{r.code}{r.noBill && <span className="block text-xs font-normal text-mute" data-nobill>{t("ไม่ออกบิล", "not billed")}</span>}</th>
                {kinds.map((k) => {
                  const u = units(r, k);
                  const name = `${k}_${r.id}`;
                  const changed = r[k].cur !== null && num(vals[name] ?? "") !== r[k].cur;
                  return [
                    <td key={`${k}p`} className="p-2 text-right tabular-nums text-mute" data-prev={k}>
                      {r[k].has ? (r[k].newStart != null
                        ? <><span className="line-through opacity-60">{fmt(r[k].prev)}</span><br /><span className="text-xs">{t("มิเตอร์ใหม่เริ่ม", "New meter from")} {fmt(r[k].newStart)}</span></>
                        : fmt(r[k].prev)) : ""}
                    </td>,
                    <td key={`${k}i`} className="p-2">
                      {r[k].has ? (
                        r[k].cur !== null && !editing[name] ? (
                          <div className="flex items-center gap-2" data-locked={k}>
                            <input type="hidden" name={`r_${name}`} value={vals[name] ?? ""} />
                            <span className="min-w-20 rounded-lg bg-soft px-3 py-2 text-base font-semibold tabular-nums">{fmt(r[k].cur)}</span>
                            <button type="button" className="whitespace-nowrap rounded-lg border border-line px-2.5 py-1.5 text-xs hover:bg-soft" data-edit={k}
                              onClick={() => { setEditing((e) => ({ ...e, [name]: true })); setTimeout(() => { refs.current[name]?.focus(); refs.current[name]?.select(); }, 0); }}
                              aria-label={`${t("แก้ไข", "Edit")} ${r.code}`}><span aria-hidden>✎</span><span className="hidden sm:inline"> {t("แก้ไข", "Edit")}</span></button>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {r[k].cur !== null && (
                              <p className="text-xs" data-old={k}>{t("เลขเดิมที่บันทึกไว้", "Saved number")}: <b className="tabular-nums">{fmt(r[k].cur)}</b></p>
                            )}
                            <div className="flex items-center gap-2">
                              <input ref={(el) => { refs.current[name] = el; }} name={`r_${name}`} inputMode="decimal" value={vals[name] ?? ""}
                                placeholder={t("ใส่เลขใหม่", "New number")}
                                onChange={(e) => setVals((v) => ({ ...v, [name]: e.target.value }))} onKeyDown={(e) => onKey(e, idx, k)}
                                className={`field min-h-10 w-32 text-base tabular-nums placeholder:text-sm ${u !== null && u < 0 ? "border-bad" : changed ? "border-warn" : ""}`} aria-label={`${r.code} ${k === "electric" ? t("ไฟ", "electric") : t("น้ำ", "water")}`} />
                              {r[k].cur !== null && (
                                <button type="button" className="text-xs text-mute underline" data-cancel={k} onClick={() => cancel(name, r[k].cur)}>{t("ยกเลิก", "Cancel")}</button>
                              )}
                            </div>
                            {(changed || (u !== null && u < 0)) && (
                              <input name={`why_${name}`} required className="field min-h-8 w-48 text-xs" placeholder={t("เหตุผล เช่น จดผิด / เปลี่ยนมิเตอร์", "Reason, e.g. typo / new meter")} aria-label={t("เหตุผล", "Reason")} />
                            )}
                          </div>
                        )
                      ) : <span className="text-xs text-mute">{t("ไม่มีมิเตอร์", "No meter")}</span>}
                    </td>,
                    <td key={`${k}u`} className={`p-2 text-right font-semibold ${u !== null && u < 0 ? "text-bad" : ""}`} data-units={k}>{u === null ? "" : `${u}u`}</td>,
                  ];
                })}
                {anyPrice && <td className="p-2 text-right" data-est>{(() => { const u = units(r, "electric"); return u !== null && u >= 0 && r.price !== null ? `฿${Math.round(u * r.price).toLocaleString()}` : ""; })()}</td>}
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t-2 border-line bg-soft text-sm font-semibold">
            <tr>
              <td className="p-2">{t("รวม", "Total")}</td>
              <td /><td /><td className="p-2 text-right" data-total="electric">{totals.e}u</td>
              {showWater && <><td /><td /><td className="p-2 text-right" data-total="water">{totals.w}u</td></>}
              {anyPrice && <td className="p-2 text-right">฿{totals.baht.toLocaleString()}</td>}
            </tr>
          </tfoot>
        </table>
      </div>
      {changes.length > 0 && (
        <div className="rounded-xl border border-warn bg-warn-bg p-3 text-sm" data-change-summary>
          <p className="font-semibold">{t(`กำลังแก้เลขที่บันทึกไว้ ${changes.length} ช่อง ตรวจก่อนกดบันทึก`, `Changing ${changes.length} saved number(s). Check before saving`)}</p>
          <ul className="mt-1 space-y-0.5">
            {changes.map(({ r, k, from, to }) => (
              <li key={`${r.id}${k}`} className="tabular-nums">{t("ห้อง", "Room")} {r.code} {k === "electric" ? t("ไฟ", "elec") : t("น้ำ", "water")}: {fmt(from)} → <b>{to.trim() === "" ? t("(ว่าง ไม่เปลี่ยน)", "(blank, unchanged)") : to}</b></li>
            ))}
          </ul>
        </div>
      )}
      {rows.some((r) => kinds.some((k) => { const u = units(r, k); return u !== null && u < 0; })) && (
        <p className="err">{t("มีเลขน้อยกว่าเดือนก่อน (ช่องสีแดง) ถ้าเปลี่ยนมิเตอร์ใหม่ ให้ใส่เหตุผลในช่องใต้ตัวเลข", "Some numbers are lower than last month (red). If the meter was replaced, give a reason under the number.")}</p>
      )}
    </div>
  );
}

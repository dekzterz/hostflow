"use client";
import { useMemo, useRef, useState } from "react";

export type GridRow = {
  id: string; code: string;
  electric: { prev: number | null; cur: number | null; has: boolean };
  water: { prev: number | null; cur: number | null; has: boolean };
  price: number | null;           // baht per electric unit, null when hidden or not set
};
type Kind = "electric" | "water";
const KINDS: Kind[] = ["electric", "water"];

/** Spreadsheet-style meter entry: Tab or Enter moves on, units and an electric estimate update as you type. Saves through the same form. */
export function MeterGrid({ rows, lang }: { rows: GridRow[]; lang: string }) {
  const th = lang !== "en";
  const t = (a: string, b: string) => (th ? a : b);
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.flatMap((r) => KINDS.map((k) => [`${k}_${r.id}`, r[k].cur === null ? "" : String(r[k].cur)]))));
  const [show, setShow] = useState<"all" | "todo" | "done">("all");
  const refs = useRef<Record<string, HTMLInputElement | null>>({});

  const num = (s: string) => (s.trim() === "" || isNaN(Number(s)) ? null : Number(s));
  const units = (r: GridRow, k: Kind) => {
    const v = num(vals[`${k}_${r.id}`] ?? "");
    return v === null || r[k].prev === null ? null : Math.round((v - r[k].prev!) * 100) / 100;
  };
  // Done when electric is read; water counts only for rooms that already have a water reading (many rooms pay water per person).
  const done = (r: GridRow) => num(vals[`electric_${r.id}`] ?? "") !== null && (r.water.prev === null || num(vals[`water_${r.id}`] ?? "") !== null);
  const visible = rows.filter((r) => show === "all" || (show === "done") === done(r));
  const doneCount = rows.filter(done).length;
  const totals = useMemo(() => {
    let e = 0, w = 0, baht = 0;
    for (const r of rows) {
      const ue = units(r, "electric"), uw = units(r, "water");
      if (ue !== null && ue > 0) { e += ue; if (r.price !== null) baht += ue * r.price; }
      if (uw !== null && uw > 0) w += uw;
    }
    return { e: Math.round(e * 100) / 100, w: Math.round(w * 100) / 100, baht: Math.round(baht) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vals, rows]);
  const anyPrice = rows.some((r) => r.price !== null);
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
                <th className="p-2 text-left">{r.code}</th>
                {kinds.map((k) => {
                  const u = units(r, k);
                  const name = `${k}_${r.id}`;
                  const changed = r[k].cur !== null && vals[name] !== String(r[k].cur);
                  return [
                    <td key={`${k}p`} className="p-2 text-right text-xs text-mute">{r[k].has ? r[k].prev ?? "–" : ""}</td>,
                    <td key={`${k}i`} className="p-2">
                      {r[k].has ? (
                        <>
                          <input ref={(el) => { refs.current[name] = el; }} name={`r_${name}`} inputMode="decimal" value={vals[name] ?? ""}
                            onChange={(e) => setVals((v) => ({ ...v, [name]: e.target.value }))} onKeyDown={(e) => onKey(e, idx, k)}
                            className={`field min-h-10 w-24 ${u !== null && u < 0 ? "border-bad" : ""}`} aria-label={`${r.code} ${k === "electric" ? t("ไฟ", "electric") : t("น้ำ", "water")}`} />
                          {(changed || (u !== null && u < 0)) && (
                            <input name={`why_${name}`} className="field mt-1 min-h-8 w-40 text-xs" placeholder={t("เหตุผล (แก้เลข/เปลี่ยนมิเตอร์)", "Reason (fix / new meter)")} aria-label={t("เหตุผล", "Reason")} />
                          )}
                        </>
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
      {rows.some((r) => kinds.some((k) => { const u = units(r, k); return u !== null && u < 0; })) && (
        <p className="err">{t("มีเลขน้อยกว่าเดือนก่อน (ช่องสีแดง) ถ้าเปลี่ยนมิเตอร์ใหม่ ให้ใส่เหตุผลในช่องใต้ตัวเลข", "Some numbers are lower than last month (red). If the meter was replaced, give a reason under the number.")}</p>
      )}
    </div>
  );
}

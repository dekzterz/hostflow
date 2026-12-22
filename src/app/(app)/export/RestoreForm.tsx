"use client";
import { useActionState } from "react";
import { restoreAction, type RestoreState } from "./actions";

const NAMES: Record<string, string> = {
  room_types: "ประเภทห้อง", rooms: "ห้องพัก", meters: "มิเตอร์", guests: "ผู้เช่า/แขก", leases: "สัญญาเช่า",
  lease_occupants: "ผู้พักในสัญญา", meter_readings: "เลขมิเตอร์", invoices: "บิล", payments: "รับเงิน",
};

export function RestoreForm() {
  const [state, action, pending] = useActionState<RestoreState, FormData>(restoreAction, {});
  const r = state.result;
  const missing = r ? Object.values(r).filter((x) => x.restorable).reduce((a, x) => a + x.missing, 0) : 0;
  const moneyMissing = r ? (r.invoices?.missing ?? 0) + (r.payments?.missing ?? 0) : 0;
  return (
    <form action={action} className="space-y-3" data-restore>
      <input type="file" name="file" accept="application/json,.json" required className="field" data-restore-file />
      <div className="flex flex-wrap gap-2">
        <button name="mode" value="check" className="btn" disabled={pending} data-restore-check>1. ตรวจไฟล์</button>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="confirm" className="size-5" data-restore-confirm />ยืนยัน เพิ่มเฉพาะข้อมูลที่หายไป</label>
        <button name="mode" value="apply" className="btn-primary" disabled={pending} data-restore-apply>2. กู้ข้อมูลที่หายไป</button>
      </div>
      {pending && <p className="text-sm text-mute">กำลังทำ...</p>}
      {state.error && <p className="err" role="alert" data-restore-error>{state.error}</p>}
      {r && (
        <div className="space-y-2" data-restore-result={state.applied ? "applied" : "checked"}>
          <p className="ok rounded-lg p-2 text-sm">
            {state.applied ? "กู้ข้อมูลเสร็จแล้ว" : "ไฟล์ถูกต้อง เป็นของที่พักนี้"} · ไฟล์สำรองเมื่อ {state.madeAt ? new Date(state.madeAt).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" }) : "-"}
          </p>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-mute"><th>ข้อมูล</th><th className="text-right">ในไฟล์</th><th className="text-right">หายไปตอนนี้</th><th className="text-right">กู้แล้ว</th></tr></thead>
            <tbody>{Object.entries(r).map(([k, v]) => (
              <tr key={k} className="border-t border-line" data-restore-row={k}><td className="py-1">{NAMES[k] ?? k}{!v.restorable && <span className="text-xs text-mute"> (ตรวจอย่างเดียว)</span>}</td>
                <td className="text-right">{v.in_file}</td><td className="text-right">{v.missing}</td><td className="text-right">{v.added}</td></tr>
            ))}</tbody>
          </table>
          {!state.applied && <p className="text-sm">{missing === 0 ? "ไม่มีข้อมูลหาย ไม่ต้องกู้" : `มีข้อมูลหาย ${missing} รายการ กดยืนยันแล้วกด "กู้ข้อมูลที่หายไป" ได้`}</p>}
          {moneyMissing > 0 && <p className="err text-sm">มีบิลหรือรายการรับเงินหาย {moneyMissing} รายการ ส่วนนี้ระบบไม่กู้เองเพื่อไม่ให้ยอดเงินผิด กรุณาแจ้งทีมพัฒนาให้กู้จากไฟล์สำรองเต็ม</p>}
        </div>
      )}
    </form>
  );
}

import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { Icon } from "@/components/Icon";
import { roomDocumentAddAction, roomDocumentSetAction } from "@/app/(app)/monthly/actions2b";

export type RoomDoc = {
  id: string; room_code: string; category: string; restricted: boolean; title: string; tenant_name: string | null;
  period_from: string | null; period_to: string | null; monthly_rent: number | null; deposit_amount: number | null;
  original_file_id: string; original_name: string | null; pdf_file_id: string | null; note: string | null; removed_at: string | null;
};
export const DOC_COLS = "id,room_code,category,restricted,title,tenant_name,period_from,period_to,monthly_rent,deposit_amount,original_file_id,original_name,pdf_file_id,note,removed_at";

/** Group label for one document: current tenant, current but the end date has passed, previous tenant, or to review. */
export function docGroup(d: RoomDoc, today: string): "current" | "expired" | "previous" | "review" {
  if (d.category === "review") return "review";
  if (d.category === "previous") return "previous";
  return d.period_to && d.period_to < today ? "expired" : "current";
}
const GROUP: Record<string, [string, string, string]> = {
  current: ["ผู้เช่าปัจจุบัน", "Current tenant", "bg-sage2 text-ink"],
  expired: ["ผู้เช่าปัจจุบัน · สัญญาหมดอายุ", "Current tenant · contract ended", "bg-warn-bg text-warn"],
  previous: ["ผู้เช่าเก่า", "Previous tenant", "bg-soft text-mute"],
  review: ["รอตรวจสอบ", "To check", "bg-warn-bg text-warn"],
};
const ORDER = ["current", "expired", "previous", "review"];

/** Every contract of one room: open the PDF on the web, download the original. Nothing is re-typed or re-created. */
export async function RoomDocuments({ room, docs, back, leaseId, compact = false }:
  { room: string; docs: RoomDoc[]; back: string; leaseId?: string; compact?: boolean }) {
  const { properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const owner = prop.role === "owner";
  const today = todayInBangkok();
  const list = docs.filter((d) => !d.removed_at).sort((a, b) =>
    ORDER.indexOf(docGroup(a, today)) - ORDER.indexOf(docGroup(b, today)) || (b.period_from ?? "").localeCompare(a.period_from ?? ""));
  const hasCurrent = list.some((d) => d.category === "current");
  const name = (d: RoomDoc) => `ห้อง ${d.room_code} ${d.title}`;

  return (
    <div className="space-y-2" data-room-docs={room}>
      {!hasCurrent && (
        <p className="rounded-xl bg-soft p-3 text-sm" data-no-contract>{t("ยังไม่มีเอกสารสัญญาเช่า", "No rental contract yet")}</p>
      )}
      {list.length > 0 && (
        <ul className="divide-y divide-line">
          {list.map((d) => {
            const g = docGroup(d, today);
            return (
              <li key={d.id} className="space-y-1 py-2 text-sm" data-doc={d.id} data-group={g}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-2 text-xs ${GROUP[g][2]}`}>{t(GROUP[g][0], GROUP[g][1])}</span>
                  {d.restricted && <span className="rounded-full bg-soft px-2 text-xs">{t("เปิดได้เฉพาะเจ้าของ", "Owner only")}</span>}
                </div>
                <b className="block">{d.title}{d.tenant_name ? ` · ${d.tenant_name}` : ""}</b>
                <p className="text-xs text-mute">
                  {d.period_from ? fmtDate(d.period_from, lang, { dateStyle: "medium" }) : "?"} – {d.period_to ? fmtDate(d.period_to, lang, { dateStyle: "medium" }) : "?"}
                  {d.monthly_rent != null ? ` · ${t("ค่าเช่า", "Rent")} ฿${fmtMoney(d.monthly_rent)}` : ""}
                  {d.deposit_amount != null ? ` · ${t("เงินประกันตามสัญญา", "Agreed deposit")} ฿${fmtMoney(d.deposit_amount)}` : ""}
                </p>
                {d.note && <p className="text-xs text-mute">{d.note}</p>}
                <div className="flex flex-wrap gap-2">
                  {d.pdf_file_id && (
                    <a className="btn min-h-10 gap-1 text-sm" href={`/api/file/${d.pdf_file_id}`} target="_blank" rel="noopener" data-open-pdf>
                      <Icon name="bill" className="size-4" />{t("เปิดดู", "Open")}</a>
                  )}
                  <a className="btn min-h-10 gap-1 text-sm" href={`/api/file/${d.original_file_id}?dl=${encodeURIComponent(d.original_name ?? name(d))}`} data-download>
                    <Icon name="download" className="size-4" />{t("ดาวน์โหลดไฟล์ต้นฉบับ", "Download original")}</a>
                </div>
                {owner && !compact && (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-sage">{t("ย้ายกลุ่ม / ซ่อน", "Move / hide")}</summary>
                    <form action={roomDocumentSetAction} className="mt-1 flex flex-wrap items-center gap-1">
                      <input type="hidden" name="back" value={back} /><input type="hidden" name="doc" value={d.id} />
                      <select name="category" className="field min-h-9 w-auto" defaultValue={d.category} aria-label={t("กลุ่ม", "Group")}>
                        <option value="current">{t("ผู้เช่าปัจจุบัน", "Current tenant")}</option>
                        <option value="previous">{t("ผู้เช่าเก่า", "Previous tenant")}</option>
                        <option value="review">{t("รอตรวจสอบ", "To check")}</option>
                        <option value="hidden">{t("ซ่อน (ต้องใส่เหตุผล)", "Hide (reason needed)")}</option>
                      </select>
                      <input name="reason" className="field min-h-9 w-40" placeholder={t("เหตุผล (ถ้าซ่อน)", "Reason (if hiding)")} aria-label={t("เหตุผล", "Reason")} />
                      <button className="btn min-h-9">OK</button>
                    </form>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {can(prop, "contracts") && !compact && (
        <details className="rounded-xl border border-line p-3 text-sm">
          <summary className="cursor-pointer font-semibold text-sage">+ {t("เพิ่มเอกสารสัญญา", "Add a contract file")}</summary>
          <form action={roomDocumentAddAction} className="mt-2 grid grid-cols-2 gap-2">
            <input type="hidden" name="back" value={back} /><input type="hidden" name="room" value={room} />
            {leaseId && <input type="hidden" name="lease" value={leaseId} />}
            <label className="col-span-2"><span className="label">{t("ไฟล์สัญญา (PDF, Word หรือรูป ไม่เกิน 10 MB)", "Contract file (PDF, Word or image, up to 10 MB)")}</span>
              <input type="file" name="file" required accept="application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png,image/webp" className="field" /></label>
            <label className="col-span-2"><span className="label">{t("ไฟล์ PDF สำหรับเปิดดู (ถ้าไฟล์แรกเป็น Word)", "PDF to view (if the first file is Word)")}</span>
              <input type="file" name="pdf" accept="application/pdf" className="field" /></label>
            <label className="col-span-2"><span className="label">{t("ชื่อเอกสาร", "Title")}</span>
              <input name="title" className="field" maxLength={200} defaultValue="สัญญาเช่า" /></label>
            <label><span className="label">{t("เริ่ม", "From")}</span><input type="date" name="period_from" className="field" /></label>
            <label><span className="label">{t("สิ้นสุด", "To")}</span><input type="date" name="period_to" className="field" /></label>
            <label><span className="label">{t("ค่าเช่า", "Rent")}</span><input name="monthly_rent" inputMode="decimal" className="field" /></label>
            <label><span className="label">{t("เงินประกันตามสัญญา", "Agreed deposit")}</span><input name="deposit_amount" inputMode="decimal" className="field" /></label>
            <label className="col-span-2"><span className="label">{t("กลุ่ม", "Group")}</span>
              <select name="category" className="field" defaultValue="current">
                <option value="current">{t("ผู้เช่าปัจจุบัน", "Current tenant")}</option>
                <option value="previous">{t("ผู้เช่าเก่า", "Previous tenant")}</option>
                {owner && <option value="review">{t("รอตรวจสอบ (เปิดได้เฉพาะเจ้าของ)", "To check (owner only)")}</option>}
              </select></label>
            <button className="btn-primary col-span-2">{t("บันทึกเอกสาร", "Save document")}</button>
          </form>
        </details>
      )}
    </div>
  );
}

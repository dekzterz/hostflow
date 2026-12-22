import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { Icon } from "@/components/Icon";
import { roomDocumentAddAction, roomDocumentReplaceAction, roomDocumentTrashAction, roomDocumentUpdateAction } from "@/app/(app)/monthly/actions2b";

export type RoomDoc = {
  id: string; room_code: string; category: string; restricted: boolean; title: string; tenant_name: string | null;
  period_from: string | null; period_to: string | null; monthly_rent: number | null; deposit_amount: number | null;
  original_file_id: string; original_name: string | null; pdf_file_id: string | null; note: string | null; removed_at: string | null;
};
export const DOC_COLS = "id,room_code,category,restricted,title,tenant_name,period_from,period_to,monthly_rent,deposit_amount,original_file_id,original_name,pdf_file_id,note,removed_at";

export type DocGroup = "current" | "expired" | "ended" | "previous" | "review" | "duplicate";
/** Group label: current contract (its end date may have passed), previous tenant, ended, to check, or duplicate. */
export function docGroup(d: RoomDoc, today: string): DocGroup {
  if (d.category === "review" || d.category === "previous" || d.category === "ended" || d.category === "duplicate") return d.category;
  return d.period_to && d.period_to < today ? "expired" : "current";
}
export const GROUP: Record<DocGroup, [string, string, string]> = {
  current: ["สัญญาปัจจุบัน", "Current contract", "bg-sage2 text-ink"],
  expired: ["สัญญาปัจจุบัน · เลยวันสิ้นสุดแล้ว", "Current · end date passed", "bg-warn-bg text-warn"],
  previous: ["สัญญาผู้เช่าเดิม", "Previous tenant", "bg-soft text-mute"],
  ended: ["สัญญาสิ้นสุดแล้ว", "Ended", "bg-soft text-mute"],
  review: ["เอกสารรอตรวจสอบ", "To check", "bg-warn-bg text-warn"],
  duplicate: ["เอกสารซ้ำ", "Duplicate", "bg-soft text-mute"],
};
const ORDER: DocGroup[] = ["current", "expired", "previous", "ended", "review", "duplicate"];
const CATS: [string, string, string, boolean][] = [
  ["current", "สัญญาปัจจุบัน", "Current contract", false], ["previous", "สัญญาผู้เช่าเดิม", "Previous tenant", false],
  ["ended", "สัญญาสิ้นสุดแล้ว", "Ended", false], ["review", "เอกสารรอตรวจสอบ (เฉพาะเจ้าของ)", "To check (owner only)", true],
  ["duplicate", "เอกสารซ้ำ (เฉพาะเจ้าของ)", "Duplicate (owner only)", true],
];
const ACCEPT = "application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png,image/webp";

/** Every contract of one room: open the PDF on the web, download the original. Nothing is re-typed or re-created. */
export async function RoomDocuments({ room, docs, back, leaseId, compact = false, rooms }:
  { room: string; docs: RoomDoc[]; back: string; leaseId?: string; compact?: boolean; rooms?: string[] }) {
  const { properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const owner = prop.role === "owner";
  const today = todayInBangkok();
  const list = docs.filter((d) => !d.removed_at).sort((a, b) =>
    ORDER.indexOf(docGroup(a, today)) - ORDER.indexOf(docGroup(b, today)) || (b.period_from ?? "").localeCompare(a.period_from ?? ""));
  const hasCurrent = list.some((d) => d.category === "current");
  const editor = can(prop, "contracts");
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
                {editor && !compact && (!(d.restricted || d.category === "review" || d.category === "duplicate") || owner) && (
                  <details className="rounded-xl border border-line p-2 text-sm" data-doc-edit>
                    <summary className="cursor-pointer font-medium text-sage">{t("แก้ไข / ย้าย / แทนไฟล์ / ลบ", "Edit / move / replace / delete")}</summary>
                    <form action={roomDocumentUpdateAction} className="mt-2 grid grid-cols-2 gap-2">
                      <input type="hidden" name="back" value={back} /><input type="hidden" name="doc" value={d.id} />
                      <label className="col-span-2"><span className="label">{t("ชื่อเอกสาร", "Title")}</span>
                        <input name="title" className="field" maxLength={200} required defaultValue={d.title} /></label>
                      <label className="col-span-2"><span className="label">{t("ชื่อผู้เช่าในเอกสาร", "Tenant name in the document")}</span>
                        <input name="tenant_name" className="field" maxLength={200} defaultValue={d.tenant_name ?? ""} /></label>
                      <label><span className="label">{t("เริ่มสัญญา", "From")}</span><input type="date" name="period_from" className="field" defaultValue={d.period_from ?? ""} /></label>
                      <label><span className="label">{t("สิ้นสุด", "To")}</span><input type="date" name="period_to" className="field" defaultValue={d.period_to ?? ""} /></label>
                      <label><span className="label">{t("ค่าเช่า", "Rent")}</span><input name="monthly_rent" inputMode="decimal" className="field" defaultValue={d.monthly_rent ?? ""} /></label>
                      <label><span className="label">{t("เงินประกัน", "Deposit")}</span><input name="deposit_amount" inputMode="decimal" className="field" defaultValue={d.deposit_amount ?? ""} /></label>
                      <label><span className="label">{t("สถานะ", "Status")}</span>
                        <select name="category" className="field" defaultValue={d.category}>
                          {CATS.filter((c) => owner || !c[3]).map((c) => <option key={c[0]} value={c[0]}>{t(c[1], c[2])}</option>)}
                        </select></label>
                      {rooms && rooms.length > 0 ? (
                        <label><span className="label">{t("ห้อง", "Room")}</span>
                          <select name="room" className="field" defaultValue={d.room_code}>{rooms.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
                      ) : <span />}
                      <label className="col-span-2"><span className="label">{t("หมายเหตุ", "Note")}</span>
                        <input name="note" className="field" maxLength={1000} defaultValue={d.note ?? ""} /></label>
                      {owner && (
                        <label className="col-span-2 flex items-center gap-2">
                          <input type="hidden" name="restricted_set" value="1" />
                          <input type="checkbox" name="restricted" value="1" defaultChecked={d.restricted} className="size-5" />
                          {t("เปิดได้เฉพาะเจ้าของ (มีข้อมูลส่วนตัว)", "Owner only (has personal data)")}</label>
                      )}
                      <button className="btn-primary col-span-2">{t("บันทึกการแก้ไข", "Save changes")}</button>
                    </form>
                    <form action={roomDocumentReplaceAction} className="mt-3 grid gap-2 border-t border-line pt-3">
                      <input type="hidden" name="back" value={back} /><input type="hidden" name="doc" value={d.id} />
                      <b className="text-sm">{t("อัปโหลดไฟล์ใหม่แทนไฟล์เดิม", "Upload a new file instead")}</b>
                      <input type="file" name="file" required accept={ACCEPT} className="field" aria-label={t("ไฟล์ใหม่", "New file")} />
                      <label><span className="label">{t("PDF สำหรับเปิดดู (ถ้าไฟล์ใหม่เป็น Word)", "PDF to view (if the new file is Word)")}</span>
                        <input type="file" name="pdf" accept="application/pdf" className="field" /></label>
                      <p className="text-xs text-mute">{t("ไฟล์เดิมยังเก็บไว้ในประวัติ ไม่ถูกลบ", "The old file stays in the history.")}</p>
                      <button className="btn">{t("แทนไฟล์", "Replace file")}</button>
                    </form>
                    <form action={roomDocumentTrashAction} className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
                      <input type="hidden" name="back" value={back} /><input type="hidden" name="doc" value={d.id} />
                      <label className="min-w-0 flex-1"><span className="label">{t("ย้ายไปถังขยะ (กู้คืนได้)", "Move to trash (can be restored)")}</span>
                        <input name="reason" required maxLength={300} className="field" placeholder={t("เหตุผล เช่น ไฟล์ซ้ำ", "Reason, e.g. duplicate")} /></label>
                      <button className="btn border-bad text-bad">{t("ลบ", "Delete")}</button>
                    </form>
                    {owner && <a href={`/monthly/documents/history/${d.id}`} className="link mt-2 inline-block text-xs">{t("ดูประวัติการแก้ไข ›", "Change history ›")}</a>}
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
              <input type="file" name="file" required accept={ACCEPT} className="field" /></label>
            <label className="col-span-2"><span className="label">{t("ไฟล์ PDF สำหรับเปิดดู (ถ้าไฟล์แรกเป็น Word)", "PDF to view (if the first file is Word)")}</span>
              <input type="file" name="pdf" accept="application/pdf" className="field" /></label>
            <label className="col-span-2"><span className="label">{t("ชื่อเอกสาร", "Title")}</span>
              <input name="title" className="field" maxLength={200} defaultValue="สัญญาเช่า" /></label>
            <label><span className="label">{t("เริ่ม", "From")}</span><input type="date" name="period_from" className="field" /></label>
            <label><span className="label">{t("สิ้นสุด", "To")}</span><input type="date" name="period_to" className="field" /></label>
            <label><span className="label">{t("ค่าเช่า", "Rent")}</span><input name="monthly_rent" inputMode="decimal" className="field" /></label>
            <label><span className="label">{t("เงินประกันตามสัญญา", "Agreed deposit")}</span><input name="deposit_amount" inputMode="decimal" className="field" /></label>
            <label className="col-span-2"><span className="label">{t("ชื่อผู้เช่าในเอกสาร", "Tenant name in the document")}</span>
              <input name="tenant_name" className="field" maxLength={200} /></label>
            <label className="col-span-2"><span className="label">{t("สถานะ", "Status")}</span>
              <select name="category" className="field" defaultValue="current">
                {CATS.filter((c) => (owner || !c[3]) && c[0] !== "duplicate").map((c) => <option key={c[0]} value={c[0]}>{t(c[1], c[2])}</option>)}
              </select></label>
            <button className="btn-primary col-span-2">{t("บันทึกเอกสาร", "Save document")}</button>
          </form>
        </details>
      )}
    </div>
  );
}

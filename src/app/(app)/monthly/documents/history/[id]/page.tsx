import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";

const ACT: Record<string, [string, string]> = { insert: ["นำเข้า / เพิ่มเอกสาร", "Added"], update: ["แก้ไข", "Edited"], delete: ["ลบถาวร", "Deleted"] };
const FIELD: Record<string, [string, string]> = {
  title: ["ชื่อเอกสาร", "title"], tenant_name: ["ชื่อผู้เช่า", "tenant"], period_from: ["วันเริ่ม", "start"], period_to: ["วันสิ้นสุด", "end"],
  monthly_rent: ["ค่าเช่า", "rent"], deposit_amount: ["เงินประกัน", "deposit"], note: ["หมายเหตุ", "note"], room_code: ["ห้อง", "room"],
  lease_id: ["ผูกกับสัญญาในระบบ", "linked lease"], category: ["สถานะ", "status"], restricted: ["เฉพาะเจ้าของ", "owner only"],
  original_file_id: ["ไฟล์ต้นฉบับ", "original file"], pdf_file_id: ["ไฟล์ PDF", "PDF"], original_name: ["ชื่อไฟล์", "file name"],
  removed_at: ["ถังขยะ / กู้คืน", "trash / restore"], removed_reason: ["เหตุผลที่ลบ", "reason"], replaced_file_ids: ["ไฟล์เก่าที่ถูกแทน", "replaced files"],
};

/** Owner: every change of one document (from the audit log), newest first. */
export default async function DocHistory({ params }: PageProps<"/monthly/documents/history/[id]">) {
  const { id } = await params;
  const { supabase } = await requireUser();
  const { t, lang } = await getT();
  const [{ data: doc }, { data: rows, error }] = await Promise.all([
    supabase.from("room_documents").select("room_code,title").eq("id", id).maybeSingle(),
    supabase.rpc("room_document_history", { p_doc: id }),
  ]);
  if (!doc || error) notFound();
  const list = (rows ?? []) as { at: string; action: string; by: string; changed: string[] }[];
  const when = (v: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Bangkok" }).format(new Date(v));
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4">
      <Link href="/monthly/documents" className="text-sm text-sage">← {t("สัญญาและเอกสาร", "Contracts and documents")}</Link>
      <h1 className="text-2xl font-semibold">{t("ประวัติการแก้ไข", "Change history")}</h1>
      <p className="text-mute">{t("ห้อง", "Room")} {doc.room_code} · {doc.title}</p>
      <ol className="card divide-y divide-line p-0" data-history>
        {list.map((r, i) => (
          <li key={i} className="p-3 text-sm">
            <b>{ACT[r.action] ? t(...ACT[r.action]) : r.action}</b> · {r.by}
            <span className="block text-xs text-mute">{when(r.at)}</span>
            {r.action === "update" && r.changed.length > 0 && (
              <span className="block text-xs">{t("เปลี่ยน", "Changed")}: {r.changed.map((k) => (FIELD[k] ? t(...FIELD[k]) : k)).join(", ")}</span>
            )}
          </li>
        ))}
        {list.length === 0 && <li className="p-3 text-sm text-mute">{t("ยังไม่มีประวัติ", "No history yet")}</li>}
      </ol>
    </div>
  );
}

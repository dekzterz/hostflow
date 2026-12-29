import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";

const ENTITY: Record<string, [string, string]> = {
  invoices: ["บิล", "Bills"], invoice_lines: ["รายการในบิล", "Bill lines"], lease_payments: ["รับเงินผู้เช่า", "Tenant payments"],
  leases: ["สัญญาเช่า", "Leases"], lease_terms: ["เงื่อนไขสัญญา", "Lease terms"], meter_readings: ["เลขมิเตอร์", "Meter readings"],
  room_documents: ["เอกสารสัญญา", "Contract documents"], rooms: ["ห้องพัก", "Rooms"], properties: ["ข้อมูลที่พัก", "Property"],
  reservations: ["การจอง", "Bookings"], payments: ["รับเงินรายวัน", "Daily payments"], expenses: ["ค่าใช้จ่าย", "Expenses"],
  memberships: ["ทีมและสิทธิ์", "Team"], login_accounts: ["บัญชีผู้ใช้", "Logins"], deposits: ["เงินประกัน", "Deposits"],
  guests: ["ข้อมูลแขก/ผู้เช่า", "Guests / tenants"], receipts: ["ใบเสร็จ", "Receipts"],
  stay_documents: ["เอกสารแขกต่างชาติ", "Guest documents"], tm30_reports: ["การแจ้ง ตม.30", "TM.30 reports"],
};
const ACTION: Record<string, [string, string]> = { insert: ["เพิ่ม", "Added"], update: ["แก้ไข", "Changed"], delete: ["ลบ", "Deleted"],
  guest_doc_view: ["เปิดดูเอกสาร", "Opened a document"], guest_doc_pdf: ["รวมเอกสารเป็น PDF", "Combined into a PDF"], guest_pdf_open: ["เปิด PDF", "Opened the PDF"],
  guest_pdf_download: ["ดาวน์โหลด PDF", "Downloaded the PDF"], guest_pdf_print: ["พิมพ์ PDF", "Printed the PDF"],
  confirm_tm30: ["ยืนยันว่าแจ้งแล้ว", "Confirmed as reported"], tm30_mark_reported: ["บันทึกวันเวลาที่แจ้ง", "Recorded the report time"] };
const PAGE = 50;

/** Owner only: who changed what and when. Shows field names only, never the values (they can hold personal data). */
export default async function AuditPage({ searchParams }: PageProps<"/settings/audit">) {
  const sp = await searchParams;
  const { supabase, properties, userId } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card">{t("ดูประวัติการแก้ไขได้เฉพาะเจ้าของที่พัก", "Only the owner can see the change history")}</p>;
  const entity = typeof sp.e === "string" && ENTITY[sp.e] ? sp.e : "";
  const page = Math.max(0, Math.min(200, Number(sp.p) || 0));
  let q = supabase.from("audit_logs").select("id,actor_id,action,entity,entity_id,before,after,created_at")
    .eq("property_id", prop.property_id).order("created_at", { ascending: false }).range(page * PAGE, page * PAGE + PAGE);
  if (entity) q = q.eq("entity", entity);
  const [{ data: rows }, { data: logins }] = await Promise.all([
    q, supabase.from("login_accounts").select("user_id,display_name").eq("property_id", prop.property_id),
  ]);
  const names = new Map((logins ?? []).map((l) => [l.user_id as string, l.display_name as string]));
  const who = (id: string | null) => !id ? t("ระบบ", "System") : id === userId ? t("เจ้าของที่พัก (คุณ)", "Owner (you)") : names.get(id) ?? t("ผู้ใช้อื่น", "Another user");
  const list = (rows ?? []).slice(0, PAGE);
  const more = (rows ?? []).length > PAGE;
  const changed = (b: unknown, a: unknown) => {
    const bb = (b ?? {}) as Record<string, unknown>, aa = (a ?? {}) as Record<string, unknown>;
    return Object.keys({ ...bb, ...aa }).filter((k) => !["updated_at", "created_at", "id", "property_id"].includes(k) && JSON.stringify(bb[k]) !== JSON.stringify(aa[k])).slice(0, 8);
  };
  const fmt = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });
  const href = (e: string, p = 0) => `/settings/audit?${new URLSearchParams({ ...(e ? { e } : {}), ...(p ? { p: String(p) } : {}) })}`;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("ประวัติการแก้ไข", "Change history")}</h1>
      <p className="text-sm text-mute">{t("ใคร แก้อะไร เมื่อไร แสดงเฉพาะชื่อช่องที่เปลี่ยน ไม่แสดงข้อมูลส่วนตัว", "Who changed what and when. Field names only, no personal data.")}</p>
      <nav className="flex flex-wrap gap-2" aria-label={t("เลือกหมวด", "Filter")}>
        <Link href={href("")} className={`btn min-h-9 px-3 text-xs ${!entity ? "border-sage bg-sage2 font-semibold" : ""}`}>{t("ทั้งหมด", "All")}</Link>
        {Object.entries(ENTITY).map(([k, v]) => (
          <Link key={k} href={href(k)} className={`btn min-h-9 px-3 text-xs ${entity === k ? "border-sage bg-sage2 font-semibold" : ""}`}>{lang === "en" ? v[1] : v[0]}</Link>
        ))}
      </nav>
      {list.length === 0 ? <p className="card text-sm text-mute">{t("ยังไม่มีประวัติ", "No history yet")}</p> : (
        <ul className="card divide-y divide-line p-0 text-sm" data-audit>
          {list.map((r) => {
            const keys = changed(r.before, r.after);
            const e = ENTITY[r.entity];
            const a = ACTION[r.action];
            return (
              <li key={r.id} className="px-4 py-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span><b>{a ? (lang === "en" ? a[1] : a[0]) : r.action}</b> · {e ? (lang === "en" ? e[1] : e[0]) : r.entity}</span>
                  <span className="text-xs text-mute">{fmt.format(new Date(r.created_at))}</span>
                </div>
                <div className="text-xs text-mute">{who(r.actor_id)}{keys.length > 0 && r.action === "update" && <> · {t("ช่องที่เปลี่ยน", "Fields")}: {keys.join(", ")}</>}</div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex justify-between">
        {page > 0 ? <Link href={href(entity, page - 1)} className="btn">‹ {t("ใหม่กว่า", "Newer")}</Link> : <span />}
        {more && <Link href={href(entity, page + 1)} className="btn">{t("เก่ากว่า", "Older")} ›</Link>}
      </div>
    </div>
  );
}

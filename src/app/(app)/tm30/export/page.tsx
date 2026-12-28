import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtDate } from "@/lib/booking";
import { missingText } from "../lib";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Row = { guest_id: string; full_name?: string; first_name: string | null; no_last_name?: boolean; missing?: string[]; middle_name: string | null; last_name: string | null; gender: string | null;
  passport_no: string | null; nationality: string | null; birth_date: string | null; stay_until: string | null; phone: string | null };

/** The fields the official TM.30 form asks for, ready to copy. Opening this page is written to the audit log. */
export default async function Tm30Export({ searchParams }: PageProps<"/tm30/export">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "tm30")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30", "You don't have TM.30 permission")}</p>;
  const ids = [sp.g].flat().filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 30);
  if (!ids.length) return <div className="space-y-3"><Link href="/tm30" className="text-sm text-sage">← {t("ตม.30", "TM.30")}</Link><p className="card text-sm">{t("ยังไม่ได้เลือกคน กลับไปติ๊กเลือกที่หน้า ตม.30", "Nobody selected. Tick people on the TM.30 page.")}</p></div>;
  const { data, error } = await supabase.rpc("tm30_export_rows", { p_property: prop.property_id, p_guests: ids });
  if (error) return <p className="err">{error.message}</p>;
  const rows = (data ?? []) as Row[];
  const sex = (g: string | null) => g === "M" ? t("ชาย", "Male") : g === "F" ? t("หญิง", "Female") : g === "X" ? t("ไม่ระบุ", "Unspecified") : "-";

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/tm30" className="text-sm text-sage">← {t("ตม.30", "TM.30")}</Link>
      <h1 className="text-2xl font-semibold">{t("ข้อมูลสำหรับกรอกในระบบ ตม.30", "Details for the TM.30 form")}</h1>
      <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">{t("หน้านี้แสดงเลขพาสปอร์ตเต็ม ระบบบันทึกว่าใครเปิดดู อย่าแคปหน้าจอส่งต่อ เมื่อแจ้งเสร็จให้กลับไปบันทึกเลขอ้างอิงของแต่ละคน",
        "This page shows full passport numbers and is logged. Don't share screenshots. After reporting, record each person's reference number.")}</p>
      {rows.length === 0 && <p className="card text-sm text-mute">{t("คนที่เลือกยังไม่มีข้อมูลพาสปอร์ต", "The selected people have no passport details yet")}</p>}
      {rows.map((r, i) => (
        <section key={r.guest_id} className="card text-sm">
          <h2 className="mb-1 font-semibold">{i + 1}. {[r.first_name, r.middle_name, r.last_name].filter(Boolean).join(" ") || r.full_name}</h2>
          {(r.missing ?? []).length > 0 && <p className="mb-1 rounded-xl bg-warn-bg p-2 text-warn">{t("ยังขาด", "Still missing")}: {missingText(r.missing, lang)}</p>}
          <dl className="divide-y divide-line">
            {[
              [t("ชื่อ", "First name"), r.first_name],
              [t("ชื่อกลาง", "Middle name"), r.middle_name],
              [t("นามสกุล", "Last name"), r.last_name ?? (r.no_last_name ? t("ไม่มีในพาสปอร์ต", "None in passport") : null)],
              [t("เพศ", "Gender"), sex(r.gender)],
              [t("เลขหนังสือเดินทาง", "Passport no."), r.passport_no],
              [t("สัญชาติ", "Nationality"), r.nationality],
              [t("วันเกิด", "Birth date"), r.birth_date ? fmtDate(r.birth_date, lang, { dateStyle: "medium" }) : null],
              [t("พักถึงวันที่", "Staying until"), r.stay_until ? fmtDate(r.stay_until, lang, { dateStyle: "medium" }) : t("ยังไม่กำหนด (รายเดือน)", "Open (monthly)")],
              [t("เบอร์โทร", "Phone"), r.phone],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3 py-1.5"><dt className="text-mute">{k}</dt><dd className="select-all text-right font-mono">{v || "-"}</dd></div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

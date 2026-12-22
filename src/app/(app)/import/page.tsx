import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { IMPORT_COLUMNS, toCsv } from "@/lib/csv";
import { stageAction, stageExcelAction } from "./actions";

const SRC: Record<keyof typeof IMPORT_COLUMNS | "excel_month", [string, string, string, string]> = {
  excel_month: ["Excel รายเดือน (บ้านริมน้ำ)", "Monthly Excel (Ban Rim Nam)", "", ""],
  rooms: ["1. ห้องพัก", "1. Rooms", "เลขห้อง ประเภท (daily/monthly/flex/storage) ค่าเช่า", "Room code, type (daily/monthly/flex/storage), rent"],
  tenants: ["2. ผู้เช่ารายเดือน", "2. Monthly tenants", "สร้างสัญญาเช่า + ยอดเงินประกันยกมา (ต้องมีห้องก่อน)", "Creates leases + deposit brought forward (rooms first)"],
  bookings: ["3. การจองรายวัน / Airbnb", "3. Daily / Airbnb bookings", "ระบบกันวันทับกับผู้เช่าและการจองเดิม", "Overlaps with tenants and bookings are refused"],
  bills: ["4. บิลเก่า", "4. Old bills", "เข้าเป็นบิลร่าง รอตรวจ ยังไม่นับเป็นลูกหนี้", "Become draft bills to review; not counted as owed"],
};

export default async function ImportPage({ searchParams }: PageProps<"/import">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card">{t("เฉพาะเจ้าของที่พักนำเข้าข้อมูลได้", "Only the owner can import data")}</p>;
  const { data: jobs } = await supabase.from("import_jobs").select("id,source,file_name,status,summary,created_at")
    .eq("property_id", prop.property_id).order("created_at", { ascending: false }).limit(20);
  const sample = (k: keyof typeof IMPORT_COLUMNS) => `data:text/csv;charset=utf-8,${encodeURIComponent(toCsv(IMPORT_COLUMNS[k].cols, [IMPORT_COLUMNS[k].example]))}`;
  const st = (v: string) => v === "committed" ? t("นำเข้าแล้ว", "Imported") : v === "discarded" ? t("ยกเลิก", "Discarded") : t("รอตรวจ", "Preview");

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/more" className="text-sm text-sage">← {t("เมนู", "Menu")}</Link>
      <h1 className="text-2xl font-semibold">{t("นำเข้าข้อมูลจากระบบเดิม", "Import from the old system")}</h1>
      <Notice sp={sp} lang={lang} />
      <div className="rounded-xl bg-soft p-3 text-sm">
        {t("อัปโหลดไฟล์ CSV แล้วระบบจะแสดงตัวอย่างและกระทบยอดก่อน ยังไม่บันทึกอะไรจนกว่าคุณจะกดยืนยัน นำเข้าตามลำดับ 1 → 4",
          "Upload a CSV. You get a preview and reconciliation first; nothing is saved until you confirm. Import in order 1 → 4.")}
      </div>
      <form action={stageExcelAction} className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("Excel รายเดือนของบ้านริมน้ำ (ไฟล์ .xlsx)", "Ban Rim Nam monthly Excel (.xlsx)")}</h2>
        <p className="text-xs text-mute">{t("เลือกได้หลายเดือนพร้อมกัน ระบบอ่านแผ่นงาน ฐานข้อมูลผู้เช่า (ไม่อ่านที่อยู่) แล้วเก็บเป็นประวัติบิลที่ยังไม่ยืนยัน ไม่นับเป็นรายได้หรือลูกหนี้ เดือนล่าสุดใช้เทียบข้อมูลรายห้อง",
          "Pick one or many months. Reads the tenant sheet (not the address) and keeps it as unverified bill history: never income or receivables. The newest month feeds the room-by-room check.")}</p>
        <input name="files" type="file" multiple accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required className="field py-2" aria-label={t("ไฟล์ Excel", "Excel files")} />
        <label className="flex items-start gap-2"><input type="checkbox" name="opening_meters" className="mt-1 size-5" />
          <span>{t("ใช้เลขมิเตอร์ไฟเดือนล่าสุดเป็น เลขตั้งต้น และให้ HostFlow เริ่มออกบิลตั้งแต่เดือนถัดไป (ไม่สร้างบิลย้อนหลัง)", "Use the newest month's electricity readings as opening readings, and let HostFlow bill from the next month (no back bills)")}</span></label>
        <div><label className="label" htmlFor="et_x">{t("ยอดรวมทุกไฟล์ที่ควรได้ (บาท, ไม่บังคับ)", "Expected total of all files (THB, optional)")}</label><input id="et_x" name="expected_total" inputMode="decimal" className="field" /></div>
        <button className="btn-primary w-full">{t("ดูตัวอย่างก่อนนำเข้า", "Preview")}</button>
      </form>
      {(Object.keys(IMPORT_COLUMNS) as (keyof typeof IMPORT_COLUMNS)[]).map((k) => (
        <form key={k} action={stageAction} className="card space-y-2 text-sm">
          <input type="hidden" name="source" value={k} />
          <div className="flex items-start justify-between gap-2">
            <div><h2 className="font-semibold">{lang === "en" ? SRC[k][1] : SRC[k][0]}</h2><p className="text-xs text-mute">{lang === "en" ? SRC[k][3] : SRC[k][2]}</p></div>
            <a href={sample(k)} download={`hostflow-${k}-sample.csv`} className="shrink-0 py-2 text-sm text-sage underline">{t("ไฟล์ตัวอย่าง", "Sample file")}</a>
          </div>
          <p className="break-words text-xs text-mute">{t("คอลัมน์", "Columns")}: {IMPORT_COLUMNS[k].cols.join(", ")}</p>
          <input name="file" type="file" accept=".csv,text/csv" required className="field py-2" aria-label={t("ไฟล์ CSV", "CSV file")} />
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label" htmlFor={`er_${k}`}>{t("ควรมีกี่แถว", "Expected rows")}</label><input id={`er_${k}`} name="expected_rows" type="number" min={1} className="field" /></div>
            <div><label className="label" htmlFor={`et_${k}`}>{t("ยอดรวมที่ควรได้ (บาท)", "Expected total (THB)")}</label><input id={`et_${k}`} name="expected_total" inputMode="decimal" className="field" /></div>
          </div>
          <button className="btn-primary w-full">{t("ดูตัวอย่างก่อนนำเข้า", "Preview")}</button>
        </form>
      ))}
      {(jobs ?? []).length > 0 && (
        <section className="card text-sm">
          <h2 className="mb-1 font-semibold">{t("ประวัติการนำเข้า", "Import history")}</h2>
          <ul className="divide-y divide-line">
            {(jobs ?? []).map((j) => (
              <li key={j.id}><Link href={`/import/${j.id}`} className="flex justify-between gap-2 py-1.5">
                <span>{lang === "en" ? SRC[j.source as keyof typeof SRC][1] : SRC[j.source as keyof typeof SRC][0]} · {j.file_name}</span>
                <span className={j.status === "preview" ? "text-warn" : "text-mute"}>{st(j.status)}</span>
              </Link></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

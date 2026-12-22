import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { RestoreForm } from "./RestoreForm";

export default async function ExportPage() {
  const { properties } = await requireUser();
  const { t } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card">{t("ดาวน์โหลดข้อมูลได้เฉพาะเจ้าของที่พัก", "Only the owner can download data")}</p>;
  const month = todayInBangkok().slice(0, 7);
  const files: [string, string, string][] = [
    ["/export/csv?kind=rooms", t("ห้องพัก", "Rooms"), t("เลขห้อง ประเภท ค่าเช่า", "Code, type, rent")],
    ["/export/csv?kind=leases", t("สัญญาเช่า", "Leases"), t("ห้อง วันเริ่ม/สิ้นสุด ค่าเช่า เงินประกันที่ตกลง", "Room, dates, rent, agreed deposit")],
    ["/export/csv?kind=invoices", t("บิลทั้งหมด", "All bills"), t("รายวันและรายเดือน ยอด ชำระแล้ว ค้าง", "Daily and monthly, total, paid, owed")],
    ["/export/csv?kind=lease_payments", t("รับเงินผู้เช่ารายเดือน", "Monthly tenant payments"), t("แยกเงินสดรับจริงกับที่หักจากเงินประกัน", "Cash in vs paid from deposit")],
    ["/export/csv?kind=deposits", t("ประวัติเงินประกัน", "Deposit history"), t("รับ หัก คืน ริบ (แยกจากรายได้)", "Received, deducted, refunded, forfeited (not income)")],
    [`/money/export?kind=payments&month=${month}`, t("รับเงินรายวันเดือนนี้", "Daily payments this month"), t("จากหน้าการเงินเดิม", "From the Money page")],
    [`/money/export?kind=expenses&month=${month}`, t("ค่าใช้จ่ายเดือนนี้", "Expenses this month"), t("จากหน้าการเงินเดิม", "From the Money page")],
  ];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/more" className="text-sm text-sage">← {t("เมนู", "Menu")}</Link>
      <h1 className="text-2xl font-semibold">{t("ส่งออกและสำรองข้อมูล", "Export and backup")}</h1>
      <p className="rounded-xl bg-soft p-3 text-sm">{t("ไฟล์ CSV เปิดด้วย Excel หรือ Google Sheets ได้ มีแค่ตัวเลข วันที่ และเลขห้อง ไม่มีชื่อ เบอร์โทร หรือเลขบัตรของแขก/ผู้เช่า",
        "CSV files open in Excel or Google Sheets. Numbers, dates and room codes only; no names, phones or ID numbers.")}</p>
      <ul className="card divide-y divide-line p-0 text-sm">
        {files.map(([href, name, hint]) => (
          <li key={href}><a href={href} className="flex items-center gap-3 px-4 py-3" download>
            <span aria-hidden className="grid size-10 place-items-center rounded-xl bg-soft"><Icon name="download" className="size-5" /></span>
            <span className="flex-1"><span className="block font-medium">{name}</span><span className="block text-xs text-mute">{hint}</span></span>
          </a></li>
        ))}
      </ul>
      <section className="card space-y-3 text-sm" data-backup>
        <h2 className="font-semibold">{t("ไฟล์สำรองข้อมูลของที่พัก และการกู้คืน", "Property backup file and restore")}</h2>
        <p className="text-mute">{t("ไฟล์นี้มีห้อง ผู้เช่า สัญญา และเลขมิเตอร์ (มีชื่อผู้เช่า เก็บไว้ในเครื่องของคุณเท่านั้น ห้ามส่งต่อ) ใช้กู้ข้อมูลที่หายไปกลับมาได้ ระบบจะไม่เขียนทับหรือลบข้อมูลที่มีอยู่",
          "Rooms, tenants, leases and meter readings (holds tenant names: keep it on your own computer). Restore only puts back missing rows; nothing is overwritten or deleted.")}</p>
        <a href="/export/backup" download className="btn-primary inline-flex items-center gap-2" data-backup-download><Icon name="download" className="size-5" /> {t("ดาวน์โหลดไฟล์สำรอง", "Download backup file")}</a>
        <RestoreForm />
      </section>
      <section className="card space-y-1 text-sm">
        <h2 className="font-semibold">{t("สำรองข้อมูลทั้งระบบ", "Full backup")}</h2>
        <p className="text-mute">{t("ระบบสำรองข้อมูลทั้งหมดแบบเข้ารหัสทุกวันผ่าน GitHub Actions และมีสคริปต์ทดสอบกู้คืนในฐานข้อมูลทดสอบ (ไม่แตะฐานข้อมูลจริง) ดูวิธีในคู่มือ docs/BACKUP.md",
          "An encrypted full backup runs daily via GitHub Actions, with a restore drill script for an empty test database (never the real one). See docs/BACKUP.md.")}</p>
      </section>
    </div>
  );
}

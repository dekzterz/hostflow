import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Icon, type IconName } from "@/components/Icon";

/** Everything that is not on the bottom bar, in one simple list. */
export default async function More() {
  const { properties } = await requireUser();
  const { t } = await getT();
  const prop = properties[0];
  const groups: { title: string; items: { href: string; icon: IconName; th: string; en: string; hint: [string, string]; show: boolean }[] }[] = [
    { title: t("เงิน", "Money"), items: [
      { href: "/money", icon: "money", th: "การเงิน", en: "Money", hint: ["รับเงิน ค่าใช้จ่าย รายเดือน", "Payments, expenses by month"], show: can(prop, "finance_view") },
      { href: "/report/electric", icon: "bolt", th: "ค่าไฟทั้งอาคาร", en: "Building electricity", hint: ["ต้นทุนค่าไฟ บิล กฟภ. มิเตอร์หลัก", "Cost, utility bill, main meter"], show: can(prop, "finance_view") },
      { href: "/report", icon: "chart", th: "รายงานการเงิน", en: "Financial report", hint: ["ทั้งปี แยกรายวัน/รายเดือน", "Whole year, daily vs monthly"], show: can(prop, "finance_view") },
      { href: "/deposits", icon: "lock", th: "เงินประกัน", en: "Deposits", hint: ["ยอดที่ถือไว้ของผู้เช่าทุกห้อง", "Held for each tenant"], show: can(prop, "finance_view") },
    ] },
    { title: t("แขกและผู้เช่า", "Guests and tenants"), items: [
      { href: "/monthly", icon: "building", th: "ห้องพักรายเดือน", en: "Monthly rooms", hint: ["ผู้เช่า สัญญา บิล ทุกห้อง", "Tenants, leases, bills for every room"], show: can(prop, "guests") || can(prop, "finance_view") },
      { href: "/monthly/review", icon: "search", th: "ข้อมูลรอตรวจสอบ", en: "Data to check", hint: ["ยอดที่ไม่ตรงกัน ข้อมูลที่ยังไม่มีหลักฐาน", "Amounts that disagree, facts without proof"], show: prop.role === "owner" },
      { href: "/tm30", icon: "idcard", th: "ตม.30 และเช็กอินออนไลน์", en: "TM.30 and online check-in", hint: ["ตรวจข้อมูลที่แขกกรอก สถานะรายคน", "Review guest data, status per person"], show: can(prop, "tm30") },
    ] },
    { title: t("งานประจำวัน", "Daily work"), items: [
      { href: "/requests", icon: "bell", th: "แจ้งซ่อม พัสดุ ประกาศ", en: "Repairs, parcels, announcements", hint: ["ค่าซ่อมเข้ารายจ่ายอัตโนมัติ QR หน้าห้อง", "Repair cost to expenses, door QR"], show: true },
      { href: "/work", icon: "check", th: "งาน", en: "Work", hint: ["ทำความสะอาด เตรียม Welcome Set", "Cleaning, Welcome Set"], show: true },
      { href: "/stock", icon: "box", th: "สต๊อก", en: "Stock", hint: ["ของใช้ รับเข้า นับสต๊อก", "Supplies, purchases, counts"], show: true },
    ] },
    { title: t("ข้อมูล", "Data"), items: [
      { href: "/import", icon: "upload", th: "นำเข้าข้อมูล", en: "Import data", hint: ["จากระบบเดิม ดูตัวอย่างก่อนบันทึก", "From the old system, preview first"], show: prop.role === "owner" },
      { href: "/export", icon: "download", th: "ส่งออก / สำรองข้อมูล", en: "Export / backup", hint: ["ไฟล์ CSV เปิดใน Excel", "CSV files for Excel"], show: can(prop, "finance_view") },
      { href: "/settings/images", icon: "image", th: "รูปและโลโก้", en: "Pictures and logo", hint: ["เปลี่ยนโลโก้ รูปปก รูปห้องได้เอง", "Change logo, cover, room photos"], show: prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings) },
      { href: "/settings", icon: "settings", th: "ตั้งค่า", en: "Settings", hint: ["ที่พัก ทีม ภาษา", "Property, team, language"], show: true },
    ] },
  ];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("เมนู", "Menu")}</h1>
      {groups.map((g) => {
        const items = g.items.filter((i) => i.show);
        if (!items.length) return null;
        return (
          <section key={g.title}>
            <h2 className="mb-1 text-sm text-mute">{g.title}</h2>
            <ul className="card divide-y divide-line p-0">
              {items.map((i) => (
                <li key={i.href}>
                  <Link href={i.href} className="flex items-center gap-3 px-4 py-3">
                    <span aria-hidden className="grid size-10 place-items-center rounded-xl bg-sage2 text-sage"><Icon name={i.icon} /></span>
                    <span className="flex-1"><span className="block font-medium">{t(i.th, i.en)}</span><span className="block text-xs text-mute">{t(i.hint[0], i.hint[1])}</span></span>
                    <span className="text-mute">›</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

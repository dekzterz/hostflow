import type { IconName } from "@/components/Icon";
import { can } from "@/lib/perm";
import type { MyProperty } from "@/lib/session";

/**
 * One list of menus for the whole app. The desktop sidebar, the phone bottom bar and the "เมนู" page all read
 * from here, so a page has one name everywhere and never shows up twice under different names.
 *
 * Main menus (the 5 screens for running monthly rooms):
 *   ภาพรวม · ผังห้องพักและจัดการบิล · จัดการค่าเช่าประจำเดือน · สัญญาและเอกสาร · ประวัติย้อนหลัง
 * Everything else (daily rooms / Airbnb, daily work, money, data) sits in the groups below them.
 */
export type MenuItem = { href: string; icon: IconName; th: string; en: string; short?: [string, string]; hint: [string, string] };
export type MenuGroup = { key: string; icon: IconName; title: [string, string] | null; items: MenuItem[] };

type T = (th: string, en: string) => string;

/**
 * Six top menus (owner's request, 23 Dec 2569). Overview is a single link; the other five open into sub-menus.
 *   1 ภาพรวม · 2 ห้องพักรายเดือน · 3 ห้องพักรายวัน (Airbnb) · 4 งานประจำวันและสต๊อก · 5 การเงินและรายงาน · 6 ตั้งค่าระบบ
 * `main` keeps the everyday monthly pages first (used by the phone bar); `groups` is the full tree.
 */
export function menus(prop: MyProperty): { main: MenuItem[]; groups: MenuGroup[]; footer: MenuItem[] } {
  const owner = prop.role === "owner";
  const monthly = can(prop, "guests") || can(prop, "finance_view");
  const finance = can(prop, "finance_view");
  const show = (cond: boolean, v: MenuItem) => (cond ? [v] : []);

  const overview: MenuItem = { href: "/", icon: "home", th: "ภาพรวม", en: "Overview", hint: ["เรื่องที่ต้องทำวันนี้ ยอดเงิน สถานะห้อง", "Today's to-dos, money, room status"] };
  const monthlyItems: MenuItem[] = [
    ...show(monthly, { href: "/monthly", icon: "building", th: "ผังห้องพัก", en: "Room board", short: ["ห้องพัก", "Rooms"],
      hint: ["ทุกห้อง ผู้เช่า ค่าเช่า สถานะบิล แบบการ์ด ตาราง หรือตามชั้น", "Every room, tenant, rent and bill status as cards, table or floors"] }),
    ...show(monthly, { href: "/monthly/rent", icon: "bill", th: "ค่าเช่าประจำเดือน", en: "Monthly rent", short: ["ค่าเช่า", "Rent"],
      hint: ["จดมิเตอร์ ออกบิล พิมพ์ใบแจ้ง รับเงิน", "Meters, bills, print, payments"] }),
    ...show(can(prop, "contracts"), { href: "/monthly/documents", icon: "file", th: "สัญญาและผู้เช่า", en: "Leases and tenants", short: ["สัญญา", "Leases"],
      hint: ["ผู้เช่าปัจจุบัน สัญญา เงินประกัน เอกสาร และผู้เช่าเดิมของแต่ละห้อง", "Each room's tenant, lease, deposit, files and past tenants"] }),
    ...show(owner, { href: "/monthly/history", icon: "history", th: "ประวัติย้อนหลัง", en: "History", short: ["ประวัติ", "History"],
      hint: ["บิลเดิมจาก Excel ดูตามห้อง เดือน ปี", "Old bills from Excel by room, month, year"] }),
  ];

  const groups: MenuGroup[] = [
    { key: "monthly", icon: "building", title: ["ห้องพักรายเดือน", "Monthly rooms"], items: monthlyItems },
    { key: "daily", icon: "bed", title: ["ห้องพักรายวัน (Airbnb)", "Daily rooms (Airbnb)"], items: [
      ...show(can(prop, "bookings"), { href: "/bookings", icon: "bed", th: "การจองรายวัน", en: "Daily bookings", hint: ["Airbnb และจองตรง", "Airbnb and direct"] }),
      { href: "/calendar", icon: "calendar", th: "ปฏิทินการจอง", en: "Booking calendar", hint: ["ห้อง 101 และ 103 วันเข้า วันออก สถานะเช็กอิน", "Rooms 101 and 103, arrivals, departures, check-in"] },
      ...show(can(prop, "tm30"), { href: "/tm30", icon: "idcard", th: "ตม.30 และเช็กอินออนไลน์", en: "TM.30 and online check-in", hint: ["ตรวจข้อมูลที่แขกกรอก สถานะรายคน", "Review guest data, status per person"] }),
      ...show(can(prop, "tm30"), { href: "/tm30/documents", icon: "file", th: "แฟ้มเอกสารแขกต่างชาติ", en: "Foreign guest documents", hint: ["พาสปอร์ตคู่กับหลักฐาน ตม.30 ค้นหาและรวม PDF", "Passport with TM.30 result, search, combined PDF"] }),
    ] },
    { key: "work", icon: "sparkle", title: ["งานประจำวันและสต๊อก", "Daily work and stock"], items: [
      // แจ้งซ่อม / พัสดุ / ประกาศ: hidden from the menu for now (Final Improvement, 22 Dec 2569). The page and its data are kept.
      { href: "/work", icon: "sparkle", th: "งานแม่บ้าน", en: "Housekeeping", hint: ["ทำความสะอาด เตรียม Welcome Set", "Cleaning, Welcome Set"] },
      { href: "/stock", icon: "box", th: "สต๊อกของใช้", en: "Stock", hint: ["ของใช้ รับเข้า นับสต๊อก", "Supplies, purchases, counts"] },
    ] },
    { key: "money", icon: "wallet", title: ["การเงินและรายงาน", "Money and reports"], items: [
      ...show(finance, { href: "/money", icon: "wallet", th: "รายรับรายจ่าย", en: "Income and expenses", hint: ["รับเงิน ค่าใช้จ่าย รายเดือน", "Payments, expenses by month"] }),
      ...show(finance, { href: "/deposits", icon: "lock", th: "เงินประกัน", en: "Deposits", hint: ["ยอดที่ถือไว้ของผู้เช่าทุกห้อง", "Held for each tenant"] }),
      ...show(finance, { href: "/report", icon: "chart", th: "รายงาน", en: "Reports", hint: ["ทั้งปี แยกรายวัน/รายเดือน", "Whole year, daily vs monthly"] }),
      ...show(finance, { href: "/report/electric", icon: "bolt", th: "ค่าไฟทั้งอาคาร", en: "Building electricity", hint: ["ต้นทุนค่าไฟ บิล กฟภ. มิเตอร์หลัก", "Cost, utility bill, main meter"] }),
    ] },
    { key: "system", icon: "settings", title: ["ตั้งค่าระบบ", "System settings"], items: [
      { href: "/settings", icon: "settings", th: "ตั้งค่า", en: "Settings", hint: ["ที่พัก ทีม ภาษา รูปและโลโก้", "Property, team, language, pictures"] },
      ...show(owner, { href: "/monthly/review", icon: "search", th: "ข้อมูลรอตรวจสอบ", en: "Data to check", hint: ["ยอดที่ไม่ตรงกัน ข้อมูลที่ยังไม่มีหลักฐาน", "Amounts that disagree, facts without proof"] }),
      ...show(owner, { href: "/import", icon: "upload", th: "นำเข้าข้อมูล", en: "Import data", hint: ["จากระบบเดิม ดูตัวอย่างก่อนบันทึก", "From the old system, preview first"] }),
      ...show(owner, { href: "/export", icon: "download", th: "ส่งออก / สำรองข้อมูล", en: "Export / backup", hint: ["ไฟล์ CSV เปิดใน Excel", "CSV files for Excel"] }),
      { href: "/about", icon: "info", th: "เกี่ยวกับระบบ", en: "About", hint: ["เวอร์ชันและผู้พัฒนา", "Version and maker"] },
    ] },
  ].filter((g) => g.items.length) as MenuGroup[];

  return { main: [overview, ...monthlyItems], groups, footer: [] };
}

/** Phone bottom bar: the main menus that fit, with "จัดการค่าเช่า" raised in the middle, and เมนู for everything else. */
export function bottomBar(m: ReturnType<typeof menus>): { items: MenuItem[]; centre?: MenuItem } {
  const more: MenuItem = { href: "/more", icon: "menu", th: "เมนู", en: "Menu", hint: ["", ""] };
  const rent = m.main.find((i) => i.href === "/monthly/rent");
  if (rent) {
    const side = m.main.filter((i) => i !== rent && i.href !== "/monthly/history").slice(0, 3);
    return { items: [...side, more], centre: rent };
  }
  // Housekeeping and anyone without monthly rooms: overview, daily work, calendar.
  const pick = (h: string) => [...m.main, ...m.groups.flatMap((g) => g.items)].find((i) => i.href === h);
  return { items: [m.main[0], ...[pick("/bookings"), pick("/work"), pick("/calendar")].filter((x): x is MenuItem => !!x), more] };
}

export const label = (t: T, i: MenuItem, short = false) => (short && i.short ? t(i.short[0], i.short[1]) : t(i.th, i.en));

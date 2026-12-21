import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Icon, type IconName } from "@/components/Icon";
import { getPropertyImages, logoFor } from "@/lib/images";
import { BrandName } from "@/components/Brand";
import { ProductFooter } from "@/components/ProductFooter";
import { Bell } from "@/components/Bell";
import { SideNav, BottomNav, type NavGroup, type NavLink } from "@/components/AppNav";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!prop || !prop.setup_completed_at) redirect("/setup");

  // Hard separation: the Production app never opens a demo property.
  if (appEnv === "production" && prop.is_demo) {
    return (
      <main className="mx-auto max-w-md px-4 py-10">
        <p className="err">{t("ที่พักนี้เป็นข้อมูลทดลอง จึงเปิดในระบบจริงไม่ได้", "This is a demo property and cannot be opened in Production.")}</p>
      </main>
    );
  }

  const imgs = await getPropertyImages(supabase, prop.property_id);
  const logo = logoFor(imgs, lang);
  const role = prop.role === "owner" ? t("เจ้าของที่พัก", "Owner") : prop.role === "admin" ? t("ผู้ดูแลระบบ", "Admin") : t("แม่บ้าน", "Housekeeping");
  const show = <T,>(cond: boolean, v: T) => (cond ? [v] : []);
  const monthly = can(prop, "guests") || can(prop, "finance_view");
  const finance = can(prop, "finance_view");
  const L = (href: string, icon: IconName, th: string, en: string): NavLink => ({ href, icon, label: t(th, en) });

  // Desktop sidebar, grouped by the work people actually do. Settings sits apart at the bottom.
  const groups: NavGroup[] = [
    { title: null, items: monthly
      ? [L("/", "home", "ผังห้องพัก & บิล", "Rooms & bills"), L("/overview", "chart", "ภาพรวม", "Overview")]
      : [L("/", "home", "ภาพรวม", "Overview")] },
    { title: t("การเข้าพัก", "Stays"), items: [
      L("/rooms", "folder", "ผังห้อง", "Room overview"),
      ...show(can(prop, "bookings"), L("/bookings", "bed", "ห้องพักรายวัน", "Daily rooms")),
      L("/calendar", "calendar", "ปฏิทินการจอง", "Booking calendar"),
      ...show(can(prop, "tm30"), L("/tm30", "idcard", "ตม.30 และเช็กอินออนไลน์", "TM.30 and online check-in")),
    ] },
    { title: t("งานประจำ", "Daily work"), items: [
      ...show(monthly, L("/monthly/meters/round", "bolt", "จดมิเตอร์ไฟ", "Meter reading")),
      L("/work", "sparkle", "งานแม่บ้าน", "Housekeeping"),
      L("/stock", "box", "สต๊อกของใช้", "Stock"),
    ] },
    { title: t("การเงิน", "Money"), items: [
      ...show(finance, L("/monthly/bills", "bill", "บิลและการชำระเงิน", "Bills and payments")),
      ...show(finance, L("/money", "wallet", "รายรับรายจ่าย", "Income and expenses")),
      ...show(finance, L("/report", "chart", "รายงาน", "Reports")),
      ...show(finance, L("/deposits", "lock", "เงินประกัน", "Deposits")),
    ] },
  ].filter((g) => g.items.length);
  const footer: NavLink[] = [L("/more", "menu", "เมนูทั้งหมด", "All menus"), L("/about", "info", "เกี่ยวกับ HostFlow", "About HostFlow"), L("/settings", "settings", "ตั้งค่า", "Settings")];

  // Phone bottom bar: 5 buttons with "read meters" in the middle for people who look after monthly rooms.
  const bottom: NavLink[] = monthly
    ? [L("/", "home", "ผังห้อง", "Rooms"), L("/requests", "wrench", "แจ้งซ่อม", "Repairs"),
       finance ? L("/money", "wallet", "การเงิน", "Money") : L("/calendar", "calendar", "ปฏิทิน", "Calendar"),
       L("/more", "menu", "เมนู", "Menu")]
    : [L("/", "home", "หน้าหลัก", "Home"), ...show(can(prop, "bookings"), L("/bookings", "bed", "รายวัน", "Daily")),
       L("/work", "check", "งาน", "Work"), L("/calendar", "calendar", "ปฏิทิน", "Calendar"), L("/more", "menu", "เมนู", "Menu")];
  const centre = monthly ? L("/monthly/meters/round", "bolt", "จดมิเตอร์", "Meters") : undefined;

  const propBadge = logo ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo} alt={prop.name} className="h-10 w-auto max-w-32 shrink-0 rounded-lg bg-white object-contain px-1.5 py-1 ring-1 ring-line" />
  ) : (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-sage font-bold text-sage-ink">{prop.name.trim().replace(/^[เแโใไ]+/, "").charAt(0) || "H"}</span>
  );

  return (
    <div className="flex flex-1">
      {/* The sidebar always uses the dark (Midnight Navy) set of colours, in light and dark mode alike. */}
      <aside className="scheme-dark sticky top-0 hidden h-dvh w-64 shrink-0 flex-col bg-[#0b1830] text-ink lg:flex">
        <div className="px-5 pb-3 pt-5"><BrandName /></div>
        <div className="mx-3 mb-4 flex items-center gap-3 rounded-xl border border-line bg-soft p-2.5">
          {propBadge}
          <div className="min-w-0 text-sm">
            <div className="truncate font-semibold">{prop.name}</div>
            <div className="text-xs text-mute">{role}</div>
          </div>
        </div>
        <SideNav groups={groups} footer={footer} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {/* One top bar for phone and computer: property on the left (phone), bell and settings on the right. */}
        <header className="sticky top-0 z-10 border-b border-line bg-panel/90 backdrop-blur supports-[backdrop-filter]:bg-panel/80">
          <div className="mx-auto flex h-16 w-full max-w-7xl items-center gap-3 px-4 lg:h-14 lg:px-8">
            <div className="flex min-w-0 items-center gap-2.5 lg:hidden">
              {propBadge}
              <div className="min-w-0 leading-tight">
                {!logo && <div className="truncate text-sm font-semibold">{prop.name}</div>}
                <div className="truncate text-xs text-mute">{role}</div>
              </div>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <Bell title={t("การแจ้งเตือน", "Notifications")} label={(n) => t(`ยังไม่อ่าน ${n} รายการ`, `${n} unread`)} />
              <Link href="/settings" className="icon-btn" aria-label={t("ตั้งค่า", "Settings")} title={t("ตั้งค่า", "Settings")}><Icon name="settings" className="size-6" /></Link>
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-28 pt-5 lg:px-8 lg:pb-8 lg:pt-6">{children}</main>
        <ProductFooter className="mx-auto hidden w-full max-w-7xl border-t border-line px-8 py-4 lg:block" />
      </div>
      <BottomNav items={bottom} centre={centre} />
    </div>
  );
}

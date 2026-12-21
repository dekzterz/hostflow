import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Icon, type IconName } from "@/components/Icon";
import { getPropertyImages, logoFor } from "@/lib/images";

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
  type NavItem = { href: string; th: string; en: string; icon: IconName; show: boolean };
  const allNav: NavItem[] = [
    { href: "/", th: "หน้าหลัก", en: "Home", icon: "home", show: true },
    { href: "/bookings", th: "รายวัน", en: "Daily", icon: "bed", show: can(prop, "bookings") },
    { href: "/monthly", th: "รายเดือน", en: "Monthly", icon: "building", show: can(prop, "guests") || can(prop, "finance_view") },
    { href: "/work", th: "งาน", en: "Work", icon: "check", show: !can(prop, "bookings") },
    { href: "/calendar", th: "ปฏิทิน", en: "Calendar", icon: "calendar", show: true },
    { href: "/more", th: "เมนู", en: "Menu", icon: "menu", show: true },
  ];
  const nav = allNav.filter((n) => n.show);

  return (
    <div className="flex flex-1 flex-col">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-line bg-bg/90 px-4 py-3 backdrop-blur">
        {logo ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logo} alt={prop.name} className="h-12 w-auto max-w-[60vw] rounded-xl bg-white object-contain px-2 py-1 shadow-sm ring-1 ring-line sm:max-w-72" />
            <div className="min-w-0 text-xs text-mute">{prop.role === "owner" ? "Owner" : prop.role === "admin" ? "Admin" : "Housekeeping"}</div>
          </>
        ) : (
          <>
            <div className="grid size-10 place-items-center rounded-xl bg-sage font-bold text-sage-ink">{prop.name.trim().replace(/^[เแโใไ]+/, "").charAt(0) || "H"}</div>
            <div className="min-w-0">
              <div className="truncate font-semibold">{prop.name}</div>
              <div className="text-xs text-mute">
                {prop.role === "owner" ? "Owner" : prop.role === "admin" ? "Admin" : "Housekeeping"}
              </div>
            </div>
          </>
        )}
        <Link href="/settings" className="ml-auto grid size-11 place-items-center rounded-xl text-mute hover:bg-soft" aria-label={t("ตั้งค่า", "Settings")}><Icon name="settings" className="size-6" /></Link>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pb-28 pt-4">{children}</main>
      <nav className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)]">
        <ul className="mx-auto flex max-w-3xl justify-around">
          {nav.map((n) => (
            <li key={n.href}>
              <Link href={n.href} className="flex min-h-14 min-w-14 flex-col items-center justify-center text-xs text-mute">
                <Icon name={n.icon} className="mb-0.5 size-6" />
                {t(n.th, n.en)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

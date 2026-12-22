import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { getT } from "@/lib/i18n";
import { Icon } from "@/components/Icon";
import { menus, bottomBar, label, type MenuItem } from "@/lib/nav";
import { getPropertyImages, logoFor } from "@/lib/images";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { ProductFooter } from "@/components/ProductFooter";
import { FontStepper, ColourQuick, NightQuick } from "@/components/LangThemeSwitch";
import { cookies } from "next/headers";
import { Bell } from "@/components/Bell";
import { SideNav, BottomNav, type NavGroup, type NavLink } from "@/components/AppNav";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const { supabase, properties, userId } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!prop || !prop.setup_completed_at) redirect("/setup");
  // A username made by the Owner starts with a temporary password: choose your own before anything else.
  const { data: login } = await supabase.from("login_accounts").select("must_change").eq("user_id", userId).maybeSingle();
  if (login?.must_change) redirect("/reset?first=1");

  // Hard separation: the Production app never opens a demo property.
  if (appEnv === "production" && prop.is_demo) {
    return (
      <main className="mx-auto max-w-md px-4 py-10">
        <p className="err">{t("ที่พักนี้เป็นข้อมูลทดลอง จึงเปิดในระบบจริงไม่ได้", "This is a demo property and cannot be opened in Production.")}</p>
      </main>
    );
  }

  const [imgs, brand] = await Promise.all([getPropertyImages(supabase, prop.property_id), getBrand()]);
  const logo = logoFor(imgs, lang);
  const role = prop.role === "owner" ? t("เจ้าของที่พัก", "Owner") : prop.role === "admin" ? t("ผู้ดูแลระบบ", "Admin") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper");
  // One menu list for desktop, phone and the เมนู page (src/lib/nav.ts), so every page has one name everywhere.
  const m = menus(prop);
  const L = (i: MenuItem, short = false): NavLink => ({ href: i.href, icon: i.icon, label: label(t, i, short) });
  const groups: NavGroup[] = [
    { title: null, items: m.main.map((i) => L(i)) },
    ...m.groups.map((g) => ({ title: g.title ? t(g.title[0], g.title[1]) : null, items: g.items.map((i) => L(i)) })),
  ];
  const footer: NavLink[] = m.footer.map((i) => L(i));
  const bar = bottomBar(m);
  const bottom: NavLink[] = bar.items.map((i) => L(i, true));
  const centre = bar.centre ? L(bar.centre, true) : undefined;

  const propBadge = logo ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo} alt={prop.name} className="h-10 w-auto max-w-32 shrink-0 rounded-lg bg-white object-contain px-1.5 py-1 ring-1 ring-line" />
  ) : (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-sage font-bold text-sage-ink">{prop.name.trim().replace(/^[เแโใไ]+/, "").charAt(0) || "H"}</span>
  );

  return (
    <div className="flex flex-1">
      {/* The sidebar always uses the dark (Midnight Navy) set of colours, in light and dark mode alike. */}
      <aside className="scheme-dark print:hidden sticky top-0 hidden h-dvh w-64 shrink-0 flex-col bg-[var(--side,#0b1830)] text-ink lg:flex">
        <div className="px-5 pb-3 pt-5"><SiteBrand brand={brand} lang={lang} /></div>
        <div className="mx-3 mb-4 rounded-xl border border-line bg-soft px-3 py-2 text-xs text-mute">{role}</div>
        <SideNav groups={groups} footer={footer} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {/* One top bar for phone and computer: property on the left (phone), bell and settings on the right. */}
        <header className="sticky top-0 z-10 print:hidden border-b border-line bg-panel/90 backdrop-blur supports-[backdrop-filter]:bg-panel/80">
          <div className="mx-auto flex h-16 w-full max-w-7xl items-center gap-3 px-4 lg:h-14 lg:px-8">
            <div className="flex min-w-0 items-center gap-2.5 lg:hidden">
              {propBadge}
              <div className="min-w-0 leading-tight">
                {!logo && <div className="truncate text-sm font-semibold">{prop.name}</div>}
                <div className="truncate text-xs text-mute">{role}</div>
              </div>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <FontStepper lang={lang} />
              <ColourQuick lang={lang} current={(await cookies()).get("hf-accent")?.value ?? "blue"} />
              <NightQuick lang={lang} current={(await cookies()).get("hf-theme")?.value ?? "auto"} />
              <Bell title={t("การแจ้งเตือน", "Notifications")} label={(n) => t(`ยังไม่อ่าน ${n} รายการ`, `${n} unread`)} />
              <Link href="/settings" className="icon-btn" aria-label={t("ตั้งค่า", "Settings")} title={t("ตั้งค่า", "Settings")}><Icon name="settings" className="size-6" /></Link>
            </div>
          </div>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-28 pt-5 lg:px-8 lg:pb-8 lg:pt-6">{children}</main>
        <ProductFooter className="mx-auto hidden w-full print:hidden max-w-7xl border-t border-line px-8 py-4 lg:block" lang={lang} />
      </div>
      <BottomNav items={bottom} centre={centre} />
    </div>
  );
}

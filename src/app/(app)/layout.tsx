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
  const { supabase, properties, userId, email } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!prop || !prop.setup_completed_at) redirect("/setup");
  // A username made by the Owner starts with a temporary password: choose your own before anything else.
  // The pictures are asked for at the same time, so the menu does not wait for one answer after another.
  const [{ data: login }, imgs, brand] = await Promise.all([
    supabase.from("login_accounts").select("must_change").eq("user_id", userId).maybeSingle(),
    getPropertyImages(supabase, prop.property_id), getBrand(),
  ]);
  if (login?.must_change) redirect("/reset?first=1");

  // Hard separation: the Production app never opens a demo property.
  if (appEnv === "production" && prop.is_demo) {
    return (
      <main className="mx-auto max-w-md px-4 py-10">
        <p className="err">{t("ที่พักนี้เป็นข้อมูลทดลอง จึงเปิดในระบบจริงไม่ได้", "This is a demo property and cannot be opened in Production.")}</p>
      </main>
    );
  }

  const logo = logoFor(imgs, lang);
  const role = prop.role === "owner" ? t("เจ้าของที่พัก", "Owner") : prop.role === "admin" ? t("ผู้ดูแลระบบ", "Admin") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper");
  // One menu list for desktop, phone and the เมนู page (src/lib/nav.ts), so every page has one name everywhere.
  const m = menus(prop);
  const L = (i: MenuItem, short = false): NavLink => ({ href: i.href, icon: i.icon, label: label(t, i, short) });
  const groups: NavGroup[] = [
    { key: "home", icon: "home", title: null, items: [L(m.main[0])] },
    ...m.groups.map((g) => ({ key: g.key, icon: g.icon, title: g.title ? t(g.title[0], g.title[1]) : null, items: g.items.map((i) => L(i)) })),
  ];
  const who = (email ?? "").replace(/@login\.hostflow\.invalid$/, "") || role;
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
      <aside className="scheme-dark print:hidden sticky top-0 hidden h-dvh w-68 shrink-0 flex-col bg-[var(--side,#102a43)] text-ink lg:flex">
        <div className="border-b border-line px-4 pb-4 pt-5"><SiteBrand brand={brand} lang={lang} stack /></div>
        <SideNav groups={groups} />
        {/* Account at the bottom: who is signed in, their role, and sign out. */}
        <div className="border-t border-line p-3" data-account>
          <div className="flex items-center gap-3 rounded-xl px-2 py-1.5">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-soft text-sm font-semibold text-sage">{who.charAt(0).toUpperCase()}</span>
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-sm font-medium" title={who}>{who}</span>
              <span className="block text-xs text-mute">{role}</span>
            </span>
            <form action="/auth/signout" method="post">
              <button className="icon-btn size-10 border-transparent bg-transparent" aria-label={t("ออกจากระบบ", "Sign out")} title={t("ออกจากระบบ", "Sign out")}><Icon name="logout" className="size-5" /></button>
            </form>
          </div>
        </div>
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
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 pb-6 pt-5 lg:px-8 lg:pt-6">{children}</main>
        <ProductFooter className="mx-auto w-full print:hidden max-w-7xl border-t border-line px-4 pb-28 pt-4 text-center lg:px-8 lg:pb-4 lg:text-left" lang={lang} />
      </div>
      <BottomNav items={bottom} centre={centre} />
    </div>
  );
}

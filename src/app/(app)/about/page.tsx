import Link from "next/link";
import { getT } from "@/lib/i18n";
import { requireUser } from "@/lib/session";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { Icon } from "@/components/Icon";
import { PRODUCT } from "@/lib/product";

export default async function AboutPage() {
  const { properties } = await requireUser();
  const { t, lang } = await getT();
  const brand = await getBrand();
  const prop = properties[0];
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <section className="card flex flex-col items-center gap-2 py-8 text-center">
        <h1 className="sr-only">{t("เกี่ยวกับระบบ", "About")}</h1>
        <SiteBrand brand={brand} lang={lang} size="lg" />
        <p className="text-sm text-mute">{PRODUCT.tagline}</p>
        {prop && <p className="mt-2 text-sm text-mute">{t("ระบบนี้ใช้เฉพาะ", "Used only by")} {prop.name}</p>}
      </section>
      <nav className="card divide-y divide-line p-0" aria-label={t("เมนู", "Menu")}>
        {[
          ["/settings", "settings", t("ตั้งค่า ภาษา ธีม และขนาดตัวอักษร", "Settings, language, theme and text size")],
          ["/more", "menu", t("เมนูทั้งหมด", "All menus")],
        ].map(([href, icon, label]) => (
          <Link key={href} href={href} className="flex min-h-14 items-center gap-3 px-4 hover:bg-hover">
            <Icon name={icon as "settings" | "menu"} className="size-6 text-mute" />
            <span className="flex-1">{label}</span>
            <Icon name="chevron" className="size-5 text-mute" />
          </Link>
        ))}
      </nav>
    </div>
  );
}

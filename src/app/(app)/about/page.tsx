import Link from "next/link";
import { getT } from "@/lib/i18n";
import { requireUser } from "@/lib/session";
import { BrandMark } from "@/components/Brand";
import { ProductFooter } from "@/components/ProductFooter";
import { Icon } from "@/components/Icon";
import { PRODUCT } from "@/lib/product";

export default async function AboutPage() {
  const { properties } = await requireUser();
  const { t } = await getT();
  const prop = properties[0];
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <section className="card flex flex-col items-center gap-2 py-8 text-center">
        <BrandMark className="size-20" />
        <h1 className="text-2xl font-semibold">{PRODUCT.name}</h1>
        <p className="text-sm text-mute">{PRODUCT.tagline}</p>
        {prop && <p className="mt-2">{t("ใช้งานโดย", "Used by")} {prop.name}</p>}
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
      <ProductFooter className="pt-2 text-center" />
    </div>
  );
}

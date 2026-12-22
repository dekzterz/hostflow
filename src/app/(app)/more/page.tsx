import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Icon } from "@/components/Icon";
import { menus, type MenuItem } from "@/lib/nav";

/** Every menu in one list (the same list and names as the desktop sidebar). */
export default async function More() {
  const { properties } = await requireUser();
  const { t } = await getT();
  const m = menus(properties[0]);
  const sections: { key: string; title: string; items: MenuItem[] }[] = [
    { key: "main", title: t("หน้าแรก", "Home"), items: [m.main[0]] },
    ...m.groups.map((g) => ({ key: g.key, title: g.title ? t(g.title[0], g.title[1]) : "", items: g.items })),
  ];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("เมนู", "Menu")}</h1>
      {sections.map((g) => (
        <section key={g.key} data-menu-group={g.key}>
          <h2 className="mb-1 text-sm text-mute">{g.title}</h2>
          <ul className="card divide-y divide-line p-0">
            {g.items.map((i) => (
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
      ))}
      <form action="/auth/signout" method="post"><button className="btn w-full text-bad">{t("ออกจากระบบ", "Sign out")}</button></form>
    </div>
  );
}

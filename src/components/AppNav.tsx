"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./Icon";

export type NavLink = { href: string; label: string; icon: IconName };
export type NavGroup = { title: string | null; items: NavLink[] };

/** True when this link is the page you are on (Home only matches "/" itself). */
function isActive(path: string, href: string, all: string[]) {
  if (href === "/") return path === "/";
  if (!(path === href || path.startsWith(href + "/"))) return false;
  // Prefer the most specific link (e.g. /monthly/bills over /monthly).
  return !all.some((h) => h !== href && h.length > href.length && (path === h || path.startsWith(h + "/")));
}

/** Desktop sidebar: grouped links, Settings pinned at the bottom. */
export function SideNav({ groups, footer }: { groups: NavGroup[]; footer: NavLink[] }) {
  const path = usePathname();
  const all = [...groups.flatMap((g) => g.items), ...footer].map((i) => i.href);
  const item = (i: NavLink) => {
    const on = isActive(path, i.href, all);
    return (
      <li key={i.href}>
        <Link href={i.href} aria-current={on ? "page" : undefined}
          className={`flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm ${on ? "bg-sage2 font-semibold text-sage shadow-[inset_3px_0_0_var(--sage)]" : "nav-item text-ink"}`}>
          <Icon name={i.icon} className="size-5 shrink-0" />
          {i.label}
        </Link>
      </li>
    );
  };
  return (
    <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 pb-4">
      {groups.map((g, n) => (
        <div key={g.title ?? n}>
          {g.title && <p className="px-3 pb-1 text-xs font-medium text-mute">{g.title}</p>}
          <ul className="space-y-0.5">{g.items.map(item)}</ul>
        </div>
      ))}
      <ul className="mt-auto space-y-0.5 border-t border-line pt-3">{footer.map(item)}</ul>
    </nav>
  );
}

/** Phone bottom bar: up to 5 items; the optional centre item is the raised "read meters" button. */
export function BottomNav({ items, centre }: { items: NavLink[]; centre?: NavLink }) {
  const path = usePathname();
  const all = [...items, ...(centre ? [centre] : [])].map((i) => i.href);
  const half = Math.ceil(items.length / 2);
  const link = (i: NavLink) => {
    const on = isActive(path, i.href, all);
    return (
      <li key={i.href} className="flex-1">
        <Link href={i.href} aria-current={on ? "page" : undefined}
          className={`group flex min-h-14 flex-col items-center justify-center text-xs ${on ? "font-semibold text-sage" : "text-mute hover:text-ink"}`}>
          <span className={`mb-0.5 grid h-7 w-12 place-items-center rounded-full transition-colors ${on ? "bg-sage2" : "group-hover:bg-hover"}`}><Icon name={i.icon} className="size-5" /></span>
          {i.label}
        </Link>
      </li>
    );
  };
  return (
    <nav aria-label="Main" className="print:hidden fixed inset-x-0 bottom-0 z-20 border-t border-line bg-panel pb-[env(safe-area-inset-bottom)] lg:hidden">
      <ul className="mx-auto flex max-w-3xl items-end">
        {(centre ? items.slice(0, half) : items).map(link)}
        {centre && (
          <li className="flex-1">
            <Link href={centre.href} aria-current={isActive(path, centre.href, all) ? "page" : undefined}
              className="-mt-5 flex flex-col items-center text-xs font-semibold text-sage">
              <span className="hero grid size-14 place-items-center rounded-2xl border-4 border-panel shadow-md">
                <Icon name={centre.icon} className="size-6" />
              </span>
              {centre.label}
            </Link>
          </li>
        )}
        {centre && items.slice(half).map(link)}
      </ul>
    </nav>
  );
}

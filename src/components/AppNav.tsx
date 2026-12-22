"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Icon, type IconName } from "./Icon";

export type NavLink = { href: string; label: string; icon: IconName };
export type NavGroup = { key: string; icon: IconName; title: string | null; items: NavLink[] };

/** True when this link is the page you are on (Home only matches "/" itself). */
function isActive(path: string, href: string, all: string[]) {
  if (href === "/") return path === "/";
  if (!(path === href || path.startsWith(href + "/"))) return false;
  // Prefer the most specific link (e.g. /monthly/bills over /monthly).
  return !all.some((h) => h !== href && h.length > href.length && (path === h || path.startsWith(h + "/")));
}

/** Desktop sidebar: six top menus. Overview is a link; the others fold open, and only the group you are in starts open. */
export function SideNav({ groups }: { groups: NavGroup[] }) {
  const path = usePathname();
  const all = groups.flatMap((g) => g.items).map((i) => i.href);
  const current = groups.find((g) => g.items.some((i) => isActive(path, i.href, all)))?.key ?? null;
  const [open, setOpen] = useState<string | null>(current);
  // When the page moves to another group, open that group (state adjusted during render, no effect needed).
  const [seen, setSeen] = useState(current);
  if (seen !== current) { setSeen(current); setOpen(current); }
  const row = "flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-[0.95rem]";
  const item = (i: NavLink, sub: boolean) => {
    const on = isActive(path, i.href, all);
    return (
      <li key={i.href}>
        <Link href={i.href} aria-current={on ? "page" : undefined}
          className={`${row} ${sub ? "min-h-10 pl-11 text-sm" : ""} ${on ? "bg-sage2 font-semibold text-sage shadow-[inset_3px_0_0_var(--sage)]" : "nav-item text-ink"}`}>
          {!sub && <Icon name={i.icon} className="size-5 shrink-0" />}
          <span className="min-w-0">{i.label}</span>
        </Link>
      </li>
    );
  };
  return (
    <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-3 py-3" aria-label="Sidebar">
      {groups.map((g) => {
        if (!g.title) return <ul key={g.key}>{g.items.map((i) => item(i, false))}</ul>;
        const isOpen = open === g.key;
        const here = current === g.key;
        return (
          <div key={g.key} data-nav-group={g.key}>
            <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : g.key)}
              className={`${row} nav-item text-left ${here ? "font-semibold text-sage" : "text-ink"}`}>
              <Icon name={g.icon} className="size-5 shrink-0" />
              <span className="min-w-0 flex-1">{g.title}</span>
              <svg viewBox="0 0 20 20" aria-hidden className={`size-4 shrink-0 text-mute transition-transform ${isOpen ? "rotate-90" : ""}`}><path d="M7 4l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            {isOpen && <ul className="mt-0.5 space-y-0.5">{g.items.map((i) => item(i, true))}</ul>}
          </div>
        );
      })}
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

import Link from "next/link";
import { Suspense } from "react";
import { loadAlerts } from "@/lib/alerts-load";
import { Icon } from "./Icon";

async function Count({ label }: { label: (n: number) => string }) {
  const { unread, items } = await loadAlerts();
  const urgent = items.some((x) => !x.done && x.tone === "bad");
  if (!unread) return null;
  return (
    <span className={`absolute -right-1 -top-1 grid min-w-5 place-items-center rounded-full px-1 text-[11px] font-bold leading-5 text-white ${urgent ? "bg-bad" : "bg-sage"}`}
      aria-label={label(unread)}>{unread}</span>
  );
}

/** Bell with the unread count. The count streams in so pages never wait for it. */
export function Bell({ title, label, className = "" }: { title: string; label: (n: number) => string; className?: string }) {
  return (
    <Link href="/notifications" aria-label={title} className={`relative grid size-11 place-items-center rounded-lg border-[1.5px] border-field bg-panel text-ink hover:bg-soft ${className}`}>
      <Icon name="bell" className="size-6" />
      <Suspense fallback={null}><Count label={label} /></Suspense>
    </Link>
  );
}

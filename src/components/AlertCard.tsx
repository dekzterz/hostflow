import Link from "next/link";
import { Icon, type IconName } from "@/components/Icon";

const TONE = {
  bad: "border-bad bg-bad-bg text-bad",
  warn: "border-warn/40 bg-warn-bg text-warn",
  info: "border-line bg-sage2 text-sage",
} as const;

/** A tappable alert: colour, icon and words together, so it never relies on colour or sound alone. */
export function AlertCard({ href, tone, icon, title, detail }: { href: string; tone: keyof typeof TONE; icon: IconName; title: string; detail: string }) {
  return (
    <Link href={href} role={tone === "bad" ? "alert" : undefined} className={`group flex items-center gap-3 rounded-xl border-[1.5px] p-3.5 shadow-sm transition-shadow hover:shadow-md ${TONE[tone]}`}>
      <Icon name={icon} className="size-6 shrink-0" />
      <span className="min-w-0 flex-1">
        <b className="block text-sm">{title}</b>
        <span className="block text-sm opacity-95">{detail}</span>
      </span>
      <span aria-hidden className="transition-transform group-hover:translate-x-0.5">›</span>
    </Link>
  );
}


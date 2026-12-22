import { PRODUCT } from "@/lib/product";

/** The copyright line (the owner's wording, Thai on every page). Small and quiet on purpose. */
export function ProductFooter({ className = "" }: { className?: string; lang?: "th" | "en" }) {
  const year = Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Bangkok", year: "numeric" }).format(new Date()));
  return (
    <footer className={`text-xs leading-relaxed text-mute ${className}`}>
      <p>{PRODUCT.copyright(year)}</p>
    </footer>
  );
}

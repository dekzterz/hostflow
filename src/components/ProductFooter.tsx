import { PRODUCT } from "@/lib/product";

/** The copyright lines, in the page language. Small and quiet on purpose. */
export function ProductFooter({ className = "", lang = "th" }: { className?: string; lang?: "th" | "en" }) {
  return (
    <footer className={`text-xs leading-relaxed text-mute ${className}`}>
      {PRODUCT.copyright[lang].map((l) => <p key={l}>{l}</p>)}
    </footer>
  );
}

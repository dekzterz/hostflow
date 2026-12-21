import { PRODUCT } from "@/lib/product";

/** The HostFlow copyright line, in both languages. Small and quiet on purpose. */
export function ProductFooter({ className = "" }: { className?: string }) {
  return (
    <footer className={`text-xs leading-relaxed text-mute ${className}`}>
      <p>{PRODUCT.copyright.th}</p>
      <p>{PRODUCT.copyright.en}</p>
    </footer>
  );
}

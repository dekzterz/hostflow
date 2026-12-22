import "server-only";
import { createClient } from "@/lib/supabase/server";
import { SITE } from "@/lib/product";

export type BrandInfo = { name: string; images: string[] } | null;

/** Name and picture slots of the one property, readable before sign-in. Never throws. */
export async function getBrand(): Promise<BrandInfo> {
  try {
    const supabase = await createClient();
    const { data } = await supabase.rpc("brand_info");
    return (data as BrandInfo) ?? null;
  } catch {
    return null;
  }
}

/** Property logo (or the first letter) with the Thai and English names. */
export function SiteBrand({ brand, lang, className = "", size = "md", stack = false }: { brand: BrandInfo; lang: "th" | "en"; className?: string; size?: "md" | "lg"; stack?: boolean }) {
  const slot = lang === "en" && brand?.images.includes("logo_en") ? "logo_en" : brand?.images.includes("logo") ? "logo" : brand?.images.includes("logo_en") ? "logo_en" : null;
  const big = size === "lg";
  return (
    <span className={`inline-flex ${stack ? "flex-col items-start gap-2.5" : "items-center gap-3"} ${className}`}>
      {slot ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/brand/${slot}`} alt={SITE.en} className={`${big ? "h-16" : "h-11"} w-auto max-w-40 shrink-0 rounded-xl bg-white object-contain p-1 ring-1 ring-line`} />
      ) : (
        <span className={`grid ${big ? "size-16 text-2xl" : "size-11 text-lg"} shrink-0 place-items-center rounded-xl bg-sage font-bold text-sage-ink`}>บ</span>
      )}
      <span className="flex min-w-0 flex-col leading-tight">
        <span className={`${big ? "text-2xl" : "text-[1.05rem]"} whitespace-nowrap font-bold tracking-tight`}>{SITE.th}</span>
        <span className={`${big ? "text-base" : "text-xs"} whitespace-nowrap font-medium text-[var(--gold-ink)]`}>{SITE.en}</span>
      </span>
    </span>
  );
}

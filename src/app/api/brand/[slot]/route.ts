import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

/** The property's logo / English logo / cover picture for the sign-in page. Public on purpose: nothing else is served here. */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/brand/[slot]">) {
  const { slot } = await ctx.params;
  if (!["logo", "logo_en", "cover"].includes(slot)) return new Response("Not found", { status: 404 });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("brand_image", { p_slot: slot });
  if (error || !data) return new Response("Not found", { status: 404 });
  const f = data as { mime: string; data: string };
  return new Response(Buffer.from(f.data, "base64"), {
    headers: { "Content-Type": f.mime, "Content-Disposition": "inline", "Cache-Control": "public, max-age=3600, s-maxage=300, stale-while-revalidate=86400", "X-Content-Type-Options": "nosniff" },
  });
}

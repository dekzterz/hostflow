import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";

const EXT: Record<string, string> = {
  "application/pdf": ".pdf", "application/msword": ".doc", "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Opens one private file (signed contract, slip, photo, building picture). The database checks the permission and logs every read. */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/file/[id]">) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return new Response("Not found", { status: 404 });
  const supabase = await createClient();
  const { data: c } = await supabase.auth.getClaims();
  if (!c?.claims?.sub) return new Response("Sign in first", { status: 401 });
  const { data, error } = await supabase.rpc("file_get", { p_file: id });
  if (error || !data) return new Response(error?.code === "42501" ? "Forbidden" : "Not found", { status: error?.code === "42501" ? 403 : 404 });
  const f = data as { mime: string; data: string; kind?: string };
  // Building pictures get a new id when replaced, so the browser may keep them (still private to this person).
  const cache = f.kind === "brand_image" ? "private, max-age=86400, immutable" : "private, no-store";
  // ?dl=<name> downloads with the original file name. Word files are always downloaded (browsers cannot show them).
  const ext = EXT[f.mime] ?? "";
  const asked = (req.nextUrl.searchParams.get("dl") ?? "").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim().slice(0, 120);
  const download = asked !== "" || f.mime.includes("word");
  const name = (asked || "document").replace(/\.(pdf|docx?|jpe?g|png|webp)$/i, "") + ext;
  const disposition = download ? `attachment; filename="file${ext}"; filename*=UTF-8''${encodeURIComponent(name)}` : "inline";
  return new Response(Buffer.from(f.data, "base64"), {
    headers: {
      "Content-Type": f.mime, "Content-Disposition": disposition, "Cache-Control": cache,
      "X-Content-Type-Options": "nosniff"
    },
  });
}

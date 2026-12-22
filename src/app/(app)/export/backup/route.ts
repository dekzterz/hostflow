import { createHash } from "node:crypto";
import { requireUser, todayInBangkok } from "@/lib/session";

/** Owner-only backup file of rooms, tenants, leases and meter readings (plus bill and payment totals for checking).
 *  It holds tenant names, so it is for the owner's own computer only. A checksum guards against a damaged or edited file. */
export async function GET() {
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!prop || prop.role !== "owner") return new Response("forbidden: owner only", { status: 403 });
  const { data, error } = await supabase.rpc("backup_snapshot", { p_property: prop.property_id });
  if (error) return new Response(error.message, { status: 500 });
  const checksum = createHash("sha256").update(JSON.stringify(data)).digest("hex");
  return new Response(JSON.stringify({ checksum, data }), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="hostflow-backup-${todayInBangkok()}.json"`,
      "cache-control": "no-store",
    },
  });
}

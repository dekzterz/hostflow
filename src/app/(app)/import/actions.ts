"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { csvObjects, IMPORT_COLUMNS, toImportRows } from "@/lib/csv";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const fail = (to: string, e: string): never => redirect(`${to}?error=${encodeURIComponent(e)}`);

/** Read the CSV and make a preview. Nothing is written to rooms, leases, bookings or bills yet. */
export async function stageAction(f: FormData) {
  const source = s(f, "source") as keyof typeof IMPORT_COLUMNS;
  if (!(source in IMPORT_COLUMNS)) fail("/import", "unknown source");
  const file = f.get("file");
  if (!(file instanceof File) || file.size === 0) fail("/import", "file has no rows");
  const fileObj = file as File;
  if (fileObj.size > 2 * 1024 * 1024) fail("/import", "file too large");
  const objs = csvObjects(await fileObj.text());
  if (!objs.length) fail("/import", "file has no rows");
  const need = IMPORT_COLUMNS[source].cols[0];
  if (!(need in objs[0])) fail("/import", `missing column: ${need}`);
  const expected: Record<string, number> = {};
  if (s(f, "expected_rows")) expected.rows = Number(s(f, "expected_rows"));
  if (s(f, "expected_total")) expected.total = Number(s(f, "expected_total").replace(/,/g, ""));
  const { supabase, properties } = await requireUser();
  const { data, error } = await supabase.rpc("import_stage", {
    p_property: properties[0].property_id, p_source: source, p_file: fileObj.name, p_rows: toImportRows(source, objs), p_expected: expected,
  });
  if (error) fail("/import", error.message);
  revalidatePath("/import");
  redirect(`/import/${data}`);
}

export async function commitAction(f: FormData) {
  const job = s(f, "job");
  if (!UUID.test(job)) redirect("/import");
  if (s(f, "confirm") !== "yes") fail(`/import/${job}`, "tick the confirmation box first");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("import_commit", { p_job: job });
  revalidatePath(`/import/${job}`);
  redirect(`/import/${job}?${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}`);
}

export async function discardAction(f: FormData) {
  const job = s(f, "job");
  if (!UUID.test(job)) redirect("/import");
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("import_discard", { p_job: job });
  revalidatePath("/import");
  redirect(`/import?${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}`);
}

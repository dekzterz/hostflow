"use server";
import { createHash } from "node:crypto";
import { requireUser } from "@/lib/session";

export type TableResult = { in_file: number; missing: number; added: number; restorable: boolean };
export type RestoreState = { error?: string; madeAt?: string; applied?: boolean; result?: Record<string, TableResult> };

const MAX = 11 * 1024 * 1024;

/** Check a backup file, or put back the rows that are missing. Nothing is ever overwritten or deleted. */
export async function restoreAction(_: RestoreState, formData: FormData): Promise<RestoreState> {
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!prop || prop.role !== "owner") return { error: "กู้ข้อมูลได้เฉพาะเจ้าของที่พัก" };
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "กรุณาเลือกไฟล์สำรองข้อมูล (.json) ก่อน" };
  if (file.size > MAX) return { error: "ไฟล์ใหญ่เกินไป (เกิน 11 MB)" };
  const apply = formData.get("mode") === "apply";
  if (apply && formData.get("confirm") !== "on") return { error: "กรุณาติ๊กยืนยันก่อนกดกู้ข้อมูล" };

  let parsed: { checksum?: unknown; data?: Record<string, unknown> };
  try { parsed = JSON.parse(await file.text()); } catch { return { error: "อ่านไฟล์ไม่ได้ ไฟล์นี้ไม่ใช่ไฟล์สำรองของ HostFlow" }; }
  if (!parsed?.data || typeof parsed.checksum !== "string") return { error: "ไฟล์นี้ไม่ใช่ไฟล์สำรองของ HostFlow" };
  const sum = createHash("sha256").update(JSON.stringify(parsed.data)).digest("hex");
  if (sum !== parsed.checksum) return { error: "ไฟล์ถูกแก้ไขหรือเสียหาย (รหัสตรวจสอบไม่ตรง) จึงไม่นำมาใช้" };
  if (parsed.data.property_id !== prop.property_id) return { error: "ไฟล์นี้เป็นของที่พักอื่น จึงกู้เข้าที่พักนี้ไม่ได้" };

  const { data, error } = await supabase.rpc("backup_restore", { p_property: prop.property_id, p: parsed.data, p_apply: apply });
  if (error) return { error: `ทำไม่สำเร็จ ไม่มีข้อมูลใดถูกเปลี่ยน (${error.message})` };
  return { madeAt: String(parsed.data.made_at ?? ""), applied: apply, result: data as Record<string, TableResult> };
}

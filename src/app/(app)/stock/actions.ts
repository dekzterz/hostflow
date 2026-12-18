"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { can } from "@/lib/perm";

export type StockState = { error?: string; n?: number } | undefined;
const MONEY = /^\d{1,9}(\.\d{1,2})?$/;
const QTY = /^\d{1,7}(\.\d{1,2})?$/;

async function ctx() {
  const c = await requireUser();
  const prop = c.properties[0];
  return { ...c, prop, ok: !!prop && can(prop, "inventory_edit") };
}

/** Count what is really on the shelf. The first count becomes the opening stock. */
export async function countAction(prev: StockState, f: FormData): Promise<StockState> {
  const { supabase, prop, ok } = await ctx();
  const n = (prev?.n ?? 0) + 1;
  if (!ok) return { error: "forbidden", n };
  const ids = f.getAll("item_id").map(String);
  const qtys = f.getAll("qty").map((v) => String(v).trim());
  const lines: { item_id: string; qty: number }[] = [];
  for (let i = 0; i < ids.length; i++) {
    if (qtys[i] === "") continue;                       // blank = not counted this time
    if (!QTY.test(qtys[i])) return { error: "qty_invalid", n };
    lines.push({ item_id: ids[i], qty: Number(qtys[i]) });
  }
  const opening = f.get("opening") === "1";
  if (opening && lines.length !== ids.length) return { error: "opening_all_items", n };
  const { error } = await supabase.rpc("submit_stock_count", {
    p_property: prop.property_id, p_opening: opening, p_lines: lines, p_note: String(f.get("note") ?? ""),
  });
  if (error) return { error: error.message, n };
  revalidatePath("/stock");
  redirect("/stock?ok=1");
}

/** One receipt (Makro, Shopee, ...) with many lines. Stock in + one expense, all or nothing. */
export async function purchaseAction(prev: StockState, f: FormData): Promise<StockState> {
  const { supabase, prop, ok } = await ctx();
  const n = (prev?.n ?? 0) + 1;
  if (!ok) return { error: "forbidden", n };
  const vendor = String(f.get("vendor") ?? "").trim();
  const date = String(f.get("purchased_on") ?? "");
  const total = String(f.get("total") ?? "").replace(/,/g, "").trim();
  if (!vendor) return { error: "vendor_required", n };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "date_required", n };
  if (!MONEY.test(total)) return { error: "money_invalid", n };
  const items = f.getAll("line_item").map(String);
  const qtys = f.getAll("line_qty").map((v) => String(v).trim());
  const amounts = f.getAll("line_total").map((v) => String(v).replace(/,/g, "").trim());
  const lines = [];
  for (let i = 0; i < items.length; i++) {
    if (!items[i] && !qtys[i] && !amounts[i]) continue;
    if (!items[i] || !QTY.test(qtys[i]) || Number(qtys[i]) <= 0 || !MONEY.test(amounts[i])) return { error: "line_invalid", n };
    lines.push({ item_id: items[i], qty: Number(qtys[i]), line_total: Number(amounts[i]) });
  }
  if (!lines.length) return { error: "line_invalid", n };
  const idem = String(f.get("idem") ?? "");
  const { data: pid, error } = await supabase.rpc("record_purchase", {
    p_property: prop.property_id, p_idem: idem, p_vendor: vendor, p_date: date,
    p_receipt_no: String(f.get("receipt_no") ?? "").trim() || null, p_total: Number(total),
    p_note: String(f.get("note") ?? "").trim() || null, p_lines: lines,
  });
  if (error) return { error: error.message, n };

  const photo = f.get("photo");
  if (photo instanceof File && photo.size > 0) {
    const ext = photo.type === "application/pdf" ? "pdf" : photo.type === "image/png" ? "png" : "jpg";
    const path = `${prop.property_id}/${pid}.${ext}`;
    const up = await supabase.storage.from("receipts").upload(path, photo, { contentType: photo.type || "image/jpeg", upsert: true });
    if (up.error) { revalidatePath("/stock"); redirect(`/stock?error=photo_failed`); }
    await supabase.rpc("set_purchase_photo", { p_purchase: pid, p_path: path });
  }
  revalidatePath("/stock");
  redirect("/stock?ok=1");
}

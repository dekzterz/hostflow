"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { parseMoney } from "@/lib/money";
import { can } from "@/lib/perm";
import { billingReady, nextRoom, normalizeRound } from "@/lib/meter";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Save one room, then go straight to the next room still to read.
 *  When every rented room is read: make the draft bills (finance staff only) and open them for checking. */
export async function saveMeterAction(_prev: { error?: string } | undefined, f: FormData): Promise<{ error?: string }> {
  const month = s(f, "month"), room = s(f, "room");
  if (!/^\d{4}-\d{2}$/.test(month) || !UUID.test(room)) return { error: "room not found" };
  const reading = parseMoney(s(f, "reading"));
  if (reading === null || s(f, "reading") === "") return { error: "please enter the meter number" };
  let replace: { old_final: string; new_start: string } | null = null;
  if (s(f, "replaced") === "on") {
    const o = parseMoney(s(f, "old_final")), ns = parseMoney(s(f, "new_start") || "0");
    if (o === null || s(f, "old_final") === "") return { error: "enter the last number on the old meter" };
    if (ns === null) return { error: "money_invalid" };
    replace = { old_final: o, new_start: ns };
  }
  const b64 = s(f, "photo_b64");
  if (b64 && (b64.length > 4_200_000 || !/^[A-Za-z0-9+/=]+$/.test(b64))) return { error: "invalid file" };

  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  const { error } = await supabase.rpc("save_meter_reading", {
    p_property: prop.property_id, p_month: `${month}-01`, p_room: room, p_kind: "electric",
    p_reading: reading, p_reason: s(f, "reason").slice(0, 300) || null, p_replace: replace,
    p_photo_mime: b64 ? "image/jpeg" : null, p_photo_b64: b64 || null,
  });
  if (error) return { error: error.message };

  revalidatePath("/monthly/meters/round");
  const { data } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" });
  const round = data ? normalizeRound(data as Record<string, unknown>) : null;
  const saved = round?.rooms.find((r) => r.room_id === room);
  const code = saved?.code ?? null;
  if (s(f, "stay") === "1") redirect(`/monthly/meters/round/${room}?month=${month}&ok=1`);

  // Bills need only the billable rooms: once the last of them is read, make the drafts (daily / storage rooms never block this)
  let made = "";
  if (round && saved?.billable && billingReady(round) && round.bills && round.bills.draft + round.bills.issued === 0
      && can(prop, "finance_edit") && (!round.billing_from || month >= round.billing_from)) {
    const { data: g, error: ge } = await supabase.rpc("generate_bills", { p_property: prop.property_id, p_month: `${month}-01` });
    if (!ge && g) made = `&made=${g.created}`;
  }
  const next = round ? nextRoom(round.rooms, code) : null;
  if (next) redirect(`/monthly/meters/round/${next.room_id}?month=${month}&saved=${encodeURIComponent(code ?? "")}${made}`);
  if (made) redirect(`/monthly/bills?month=${month}&ok=1${made}&from=meters`);
  redirect(`/monthly/meters/round?month=${month}&ok=1&all=1`);
}

/** A check reading during the month (before / after a guest). Never used for bills. */
export async function saveMeterCheckAction(f: FormData) {
  const month = s(f, "month"), room = s(f, "room");
  const back = UUID.test(room) && /^\d{4}-\d{2}$/.test(month) ? `/monthly/meters/round/${room}?month=${month}` : "/monthly/meters/round";
  const reading = parseMoney(s(f, "check_reading"));
  const date = s(f, "read_on");
  const sep = back.includes("?") ? "&" : "?";
  if (reading === null || s(f, "check_reading") === "") redirect(`${back}${sep}error=${encodeURIComponent("please enter the meter number")}#check`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) redirect(`${back}${sep}error=invalid_date#check`);
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("save_meter_check", {
    p_property: properties[0].property_id, p_room: room, p_read_on: date, p_reading: reading,
    p_note: s(f, "check_note").slice(0, 200) || null, p_photo_mime: null, p_photo_b64: null,
  });
  revalidatePath("/monthly/meters/round");
  redirect(`${back}${sep}${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}#check`);
}

export type SheetResult = { done?: number; made?: number; errors?: { room: string; code: string; error: string }[]; error?: string };

/** Desktop sheet: save every row that was typed or changed, one by one, through the same database rule as the phone.
 *  A row that fails (lower than last month, missing reason, issued bill) is reported and the rest still save.
 *  Once every billable room is read, finance staff get the draft bills made (never issued: a person checks them first). */
export async function saveMeterSheetAction(_prev: SheetResult | undefined, f: FormData): Promise<SheetResult> {
  const month = s(f, "month");
  if (!/^\d{4}-\d{2}$/.test(month)) return { error: "month" };
  const rows: { room: string; code: string; reading: string; reason: string; photo: string }[] = [];
  let photoBytes = 0;
  for (const [k, v] of f.entries()) {
    const m = /^v_([0-9a-f-]{36})$/.exec(k);
    if (!m || !UUID.test(m[1]) || String(v).trim() === "") continue;
    const reading = parseMoney(String(v));
    const code = s(f, `c_${m[1]}`).slice(0, 20);
    if (reading === null) return { errors: [{ room: m[1], code, error: "money_invalid" }] };
    const photo = s(f, `p_${m[1]}`);
    if (photo && (photo.length > 4_200_000 || !/^[A-Za-z0-9+/=]+$/.test(photo))) return { errors: [{ room: m[1], code, error: "invalid file" }] };
    photoBytes += photo.length;
    rows.push({ room: m[1], code, reading, reason: s(f, `why_${m[1]}`).slice(0, 300), photo });
  }
  if (rows.length > 200) return { error: "too many rows" };
  if (photoBytes > 11_000_000) return { error: "photos too large: save in two rounds" };
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  const errors: NonNullable<SheetResult["errors"]> = [];
  let done = 0;
  for (const r of rows) {
    const { error } = await supabase.rpc("save_meter_reading", {
      p_property: prop.property_id, p_month: `${month}-01`, p_room: r.room, p_kind: "electric",
      p_reading: r.reading, p_reason: r.reason || null, p_replace: null,
      p_photo_mime: r.photo ? "image/jpeg" : null, p_photo_b64: r.photo || null,
    });
    if (error) errors.push({ room: r.room, code: r.code, error: error.message });
    else done++;
  }
  let made: number | undefined;
  if (done > 0 && can(prop, "finance_edit")) {
    const { data } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" });
    const round = data ? normalizeRound(data as Record<string, unknown>) : null;
    if (round && billingReady(round) && round.bills && round.bills.draft + round.bills.issued === 0 && (!round.billing_from || month >= round.billing_from)) {
      const { data: g, error: ge } = await supabase.rpc("generate_bills", { p_property: prop.property_id, p_month: `${month}-01` });
      if (!ge && g) made = Number((g as { created?: number }).created ?? 0);
    }
  }
  revalidatePath("/monthly/meters/round");
  revalidatePath("/monthly/meters/sheet");
  revalidatePath("/monthly/bills");
  return { done, errors, made };
}

"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";
import { parseMoney } from "@/lib/money";
import { can } from "@/lib/perm";
import { nextRoom, normalizeRound } from "@/lib/meter";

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
  const code = round?.rooms.find((r) => r.room_id === room)?.code ?? null;
  if (s(f, "stay") === "1") redirect(`/monthly/meters/round/${room}?month=${month}&ok=1`);
  const next = round ? nextRoom(round.rooms, code) : null;
  if (next) redirect(`/monthly/meters/round/${next.room_id}?month=${month}&saved=${encodeURIComponent(code ?? "")}`);

  // all rented rooms read
  if (round && round.required > 0 && can(prop, "finance_edit") && (!round.billing_from || month >= round.billing_from)) {
    const { data: g, error: ge } = await supabase.rpc("generate_bills", { p_property: prop.property_id, p_month: `${month}-01` });
    if (!ge && g) redirect(`/monthly/bills?month=${month}&ok=1&made=${g.created}&skip=${g.skipped}&review=${g.needs_review}&from=meters`);
  }
  redirect(`/monthly/meters/round?month=${month}&ok=1&all=1`);
}

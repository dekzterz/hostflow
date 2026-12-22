"use server";
import Anthropic from "@anthropic-ai/sdk";
import { revalidatePath } from "next/cache";
import { requireUser, todayInBangkok } from "@/lib/session";
import { can } from "@/lib/perm";
import { MSG_LIST } from "@/lib/guest-messages";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Reveal the locker code and the chosen bicycles' codes, only to fill them into a message on the owner's screen.
 *  Every reveal is audited in the database. Nothing is sent anywhere. */
export async function revealCodesAction(res: string, bikes: string[]): Promise<{ locker?: string | null; bikes?: Record<string, string | null>; error?: string }> {
  if (!UUID.test(res) || bikes.some((b) => !UUID.test(b)) || bikes.length > 6) return { error: "invalid" };
  const { supabase } = await requireUser();
  const { data: a } = await supabase.from("locker_assignments").select("id").eq("reservation_id", res).eq("active", true).maybeSingle();
  let locker: string | null = null;
  if (a) {
    const r = await supabase.rpc("reveal_locker_pin", { p_assignment: a.id });
    if (r.error) return { error: r.error.message };
    locker = (r.data as string | null) ?? null;
  }
  const out: Record<string, string | null> = {};
  for (const b of bikes) {
    const r = await supabase.rpc("reveal_bicycle_code", { p_bike: b });
    if (r.error) return { error: r.error.message };
    out[b] = (r.data as string | null) ?? null;
  }
  return { locker, bikes: out };
}

/** The owner presses this after she really sent the message in Airbnb. Copying alone never counts. */
export async function markSentAction(res: string, template: string): Promise<{ error?: string }> {
  if (!UUID.test(res) || !MSG_LIST.some((m) => m.key === template)) return { error: "invalid" };
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  const { error } = await supabase.from("guest_message_log").insert({ property_id: prop.property_id, reservation_id: res, template });
  if (error) return { error: error.message };
  revalidatePath(`/bookings/${res}`);
  return {};
}

export async function unmarkSentAction(id: string, res: string): Promise<{ error?: string }> {
  if (!UUID.test(id) || !UUID.test(res)) return { error: "invalid" };
  const { supabase } = await requireUser();
  const { error } = await supabase.from("guest_message_log").delete().eq("id", id);
  if (error) return { error: error.message };
  revalidatePath(`/bookings/${res}`);
  return {};
}

export async function threadAddAction(res: string, direction: "guest" | "host", body: string): Promise<{ error?: string }> {
  const text = body.trim();
  if (!UUID.test(res) || !["guest", "host"].includes(direction) || !text || text.length > 4000) return { error: "invalid" };
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.from("guest_thread").insert({ property_id: properties[0].property_id, reservation_id: res, direction, body: text });
  if (error) return { error: error.message };
  revalidatePath(`/bookings/${res}`);
  return {};
}

export async function threadDeleteAction(id: string, res: string): Promise<{ error?: string }> {
  if (!UUID.test(id) || !UUID.test(res)) return { error: "invalid" };
  const { supabase } = await requireUser();
  const { error } = await supabase.from("guest_thread").delete().eq("id", id);
  if (error) return { error: error.message };
  revalidatePath(`/bookings/${res}`);
  return {};
}

export type AiReply = {
  translation_th: string; summary_th: string; reply_en: string; reply_th: string;
  updates: { field: string; value: string; note_th: string }[]; tasks_th: string[];
};
const SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["translation_th", "summary_th", "updates", "tasks_th", "reply_en", "reply_th"],
  properties: {
    translation_th: { type: "string" },
    summary_th: { type: "string" },
    updates: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["field", "value", "note_th"],
        properties: {
          field: { type: "string", enum: ["expected_arrival_time", "early_check_in", "late_check_out", "luggage_storage", "bikes", "guest_count", "special_request"] },
          value: { type: "string" }, note_th: { type: "string" },
        },
      },
    },
    tasks_th: { type: "array", items: { type: "string" } },
    reply_en: { type: "string" },
    reply_th: { type: "string" },
  },
} as const;

const MODES: Record<string, string> = {
  reply: "Write a reply.",
  shorter: "Write a shorter reply than usual (2-4 sentences).",
  warmer: "Write a warmer, more friendly reply.",
  polite: "Write a more formal, polite reply.",
  late: "Write a reply and start with a short apology for the late reply.",
};

/** Read a guest's message (pasted from Airbnb) with this booking as context, and SUGGEST a reply and updates.
 *  Nothing is saved to the booking and nothing is approved: the owner reads, edits, copies and confirms herself.
 *  Only what the reply needs is sent to the AI: first name, room, dates, times and requests. Never passport or ID data,
 *  never locker or bicycle codes, never other guests. */
export async function aiReplyAction(res: string, guestText: string, mode: string): Promise<{ result?: AiReply; error?: string }> {
  if (!process.env.ANTHROPIC_API_KEY) return { error: "off" };
  const text = guestText.trim();
  if (!UUID.test(res) || !text || text.length > 4000 || !MODES[mode]) return { error: "invalid" };
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!can(prop, "bookings") || (prop.role !== "owner" && prop.role !== "admin")) return { error: "forbidden" };

  const [{ data: b }, { data: p }, { data: g }, { data: lg }, { data: th }, { data: la }] = await Promise.all([
    supabase.from("reservations").select("id,status,check_in_date,check_out_date,adults,children,expected_arrival_time,early_check_in_time,late_check_out_time,luggage_storage,bikes_requested,notes,reservation_rooms(rooms(code,floor))")
      .eq("id", res).eq("property_id", prop.property_id).maybeSingle(),
    supabase.from("properties").select("check_in_time,check_out_time").eq("id", prop.property_id).single(),
    supabase.from("reservation_guests").select("is_primary,guests(full_name)").eq("reservation_id", res),
    supabase.from("guest_message_log").select("template,sent_at").eq("reservation_id", res).order("sent_at"),
    supabase.from("guest_thread").select("direction,body,created_at").eq("reservation_id", res).order("created_at", { ascending: false }).limit(10),
    supabase.from("locker_assignments").select("locker_id").eq("reservation_id", res).eq("active", true).maybeSingle(),
  ]);
  if (!b) return { error: "not found" };
  const lockBox = la ? (await supabase.from("lockers").select("code").eq("id", la.locker_id).maybeSingle()).data?.code ?? null : null;
  const room = (b.reservation_rooms as unknown as { rooms: { code: string; floor: number | null } | null }[])[0]?.rooms;
  const guests = (g ?? []) as unknown as { is_primary: boolean; guests: { full_name: string } | null }[];
  const first = guests.find((x) => x.is_primary)?.guests?.full_name?.trim().split(/\s+/)[0] ?? null;
  const today = todayInBangkok();
  const now = new Date().toLocaleString("en-GB", { timeZone: "Asia/Bangkok", dateStyle: "full", timeStyle: "short" });
  const stage = b.status === "checked_out" || today > b.check_out_date ? "after checkout" : today === b.check_out_date ? "checkout day"
    : b.status === "checked_in" ? "staying" : today === b.check_in_date ? "arrival day" : "before arrival";
  const context = {
    property: "Ban Rim Nam Apartment, Ayutthaya, Thailand. Self check-in with a key lock box. Complimentary bicycles. Rooms 101 and 103 are at street level.",
    now_bangkok: now, stage, guest_first_name: first, room: room?.code ?? null,
    check_in: b.check_in_date, check_out: b.check_out_date, people: b.adults + b.children,
    standard_check_in: String(p?.check_in_time ?? "14:00").slice(0, 5), standard_check_out: String(p?.check_out_time ?? "12:00").slice(0, 5),
    expected_arrival: b.expected_arrival_time?.slice(0, 5) ?? null,
    early_check_in_agreed: b.early_check_in_time?.slice(0, 5) ?? null, late_check_out_agreed: b.late_check_out_time?.slice(0, 5) ?? null,
    luggage_storage: b.luggage_storage, bikes_requested: b.bikes_requested,
    lock_box: lockBox,
    messages_already_sent: (lg ?? []).map((x) => MSG_LIST.find((m) => m.key === x.template)?.en ?? x.template),
    earlier_conversation: (th ?? []).reverse().map((x) => `${x.direction === "guest" ? "Guest" : "Host"}: ${x.body.slice(0, 800)}`),
  };

  try {
    const client = new Anthropic({ maxRetries: 1, timeout: 60_000 });
    const r = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 3000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      system: "You help the owner of a small guesthouse answer Airbnb guests. Style: English, warm, friendly, natural and concise, " +
        "not robotic, at most one or two emoji, no apology unless asked. Never promise or approve early check-in, late checkout, " +
        "luggage storage or anything else unless the booking context says it is already agreed; if the guest asks, say you will check and confirm. " +
        "Never write door, locker or bicycle codes. Use only facts in the booking context; if something is unknown, say you will check. " +
        "Do not ask for things already known (for example the arrival time). reply_th is a natural Thai translation of reply_en. " +
        "translation_th translates the guest's message into Thai. summary_th says in one or two Thai sentences what the guest wants. " +
        "updates are suggested booking changes the owner may confirm; tasks_th are things to prepare. Empty arrays when there is nothing.",
      messages: [{ role: "user", content: `Booking context (JSON):\n${JSON.stringify(context)}\n\nGuest's new message:\n"""${text}"""\n\n${MODES[mode]}` }],
    });
    if (r.stop_reason === "refusal") return { error: "unreadable" };
    const out = JSON.parse(r.content.map((c) => (c.type === "text" ? c.text : "")).join("")) as AiReply;
    await supabase.from("guest_thread").insert({ property_id: prop.property_id, reservation_id: res, direction: "guest", body: text });
    revalidatePath(`/bookings/${res}`);
    return { result: out };
  } catch (e) {
    console.error("guest reply failed", e instanceof Anthropic.APIError ? e.status : "network");
    return { error: "ai" };
  }
}

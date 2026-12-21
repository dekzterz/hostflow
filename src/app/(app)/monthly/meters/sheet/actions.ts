"use server";
import Anthropic from "@anthropic-ai/sdk";
import { requireUser } from "@/lib/session";
import { normalizeRound } from "@/lib/meter";
import { SHEET_SCHEMA, matchReadings, parseSheetJson, sheetPrompt, type PhotoResult } from "@/lib/meter-photo";

export type PhotoState = { result?: PhotoResult; error?: string };

const MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Read a photo of the paper meter sheet and return SUGGESTED numbers for rooms not saved yet.
 *  Nothing is saved here: the sheet shows the numbers, a person checks them and presses "Save all".
 *  Only the photo and the room numbers go to the AI. */
export async function readSheetPhotoAction(month: string, b64: string, mime: string): Promise<PhotoState> {
  if (!process.env.ANTHROPIC_API_KEY) return { error: "off" };
  if (!/^\d{4}-\d{2}$/.test(month)) return { error: "month" };
  if (!MIME.has(mime) || !b64 || b64.length > 6_000_000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return { error: "file" };

  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  // Each read costs money, so only the owner and admins may use it (housekeeping can still type numbers).
  if (prop.role !== "owner" && prop.role !== "admin") return { error: "forbidden" };

  const { data, error } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" });
  if (error || !data) return { error: error?.message ?? "error" };
  const rooms = normalizeRound(data as Record<string, unknown>).rooms.map((r) => ({
    room_id: r.room_id, code: r.code, reading: r.reading, replaced: !!r.replaced,
  }));
  if (!rooms.length) return { error: "no rooms" };

  try {
    const client = new Anthropic({ maxRetries: 1, timeout: 90_000 });
    const res = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema: SHEET_SCHEMA } },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mime as "image/jpeg" | "image/png" | "image/webp", data: b64 } },
          { type: "text", text: sheetPrompt(rooms.map((r) => r.code)) },
        ],
      }],
    });
    if (res.stop_reason === "refusal") return { error: "unreadable" };
    const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    const readings = parseSheetJson(text);
    if (!readings.length) return { error: "unreadable" };
    return { result: matchReadings(readings, rooms) };
  } catch (e) {
    // Never pass the provider's raw error (it can include request details) to the screen.
    console.error("meter photo read failed", e instanceof Anthropic.APIError ? e.status : "network");
    return { error: "ai" };
  }
}

// Reading a photo of the paper meter sheet with AI. Shared rules only (no SDK, no secrets), so tests can run them.
// The AI only SUGGESTS numbers: they are put into the sheet as unsaved values and a person checks every one
// and presses "Save all". Nothing is saved, billed or closed by the AI.

export type PhotoReading = { room: string; value: string };
export type PhotoResult = { filled: { room_id: string; code: string; value: string }[]; unknown: string[]; skipped: string[]; unread: string[] };

/** JSON schema for the AI's answer (structured output). Values are strings so decimals and leading digits survive. */
export const SHEET_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["readings"],
  properties: {
    readings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["room", "value"],
        properties: {
          room: { type: "string", description: "Room number exactly as written on the sheet, e.g. 201" },
          value: { type: "string", description: "The electric meter number written for that room, digits only (a dot for decimals). Empty string if it cannot be read clearly." },
        },
      },
    },
  },
} as const;

/** The instruction sent with the photo. Only room codes go with it: no names, no money, no tenant data. */
export function sheetPrompt(codes: string[]): string {
  return [
    "This is a photo of a handwritten electricity meter sheet from a small apartment building.",
    `The rooms are: ${codes.join(", ")}.`,
    "For each room you can find on the sheet, give the meter number written for this month.",
    "Copy the digits exactly as written. Do not guess, round or calculate. If a number is unclear, crossed out or missing, give an empty string for that room.",
    "Only use room numbers from the list above. Ignore anything else written on the sheet.",
  ].join("\n");
}

const clean = (s: string) => s.replace(/[,\s]/g, "");
const normCode = (s: string) => s.trim().toUpperCase().replace(/\s+/g, "");

/** Match the AI's answer to the rooms on screen. Only rooms that are not saved yet and not on a new meter are filled. */
export function matchReadings(
  readings: PhotoReading[],
  rooms: { room_id: string; code: string; reading: number | null; replaced: boolean }[],
): PhotoResult {
  const byCode = new Map(rooms.map((r) => [normCode(r.code), r]));
  const out: PhotoResult = { filled: [], unknown: [], skipped: [], unread: [] };
  const seen = new Set<string>();
  for (const x of readings.slice(0, 300)) {
    const code = normCode(String(x.room ?? "")).slice(0, 20);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const r = byCode.get(code);
    if (!r) { out.unknown.push(code); continue; }
    const v = clean(String(x.value ?? ""));
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(v) || Number(v) <= 0) { out.unread.push(r.code); continue; }
    if (r.replaced || r.reading !== null) { out.skipped.push(r.code); continue; }
    out.filled.push({ room_id: r.room_id, code: r.code, value: v });
  }
  for (const r of rooms) if (!seen.has(normCode(r.code)) && r.reading === null && !r.replaced) out.unread.push(r.code);
  return out;
}

/** Read the AI's JSON text safely. Anything unexpected gives an empty list instead of throwing. */
export function parseSheetJson(text: string): PhotoReading[] {
  try {
    const j = JSON.parse(text) as { readings?: unknown };
    if (!Array.isArray(j.readings)) return [];
    return j.readings
      .filter((x): x is { room: unknown; value: unknown } => !!x && typeof x === "object")
      .map((x) => ({ room: String(x.room ?? ""), value: String(x.value ?? "") }));
  } catch {
    return [];
  }
}

import "server-only";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

export type PropertyImages = { logo: string | null; logoEn: string | null; cover: string | null; rooms: Map<string, string> };

/** Picture URLs of one property (served by /api/file, staff only). Never throws: no pictures = plain look. */
export const getPropertyImages = cache(async (supabase: SupabaseClient, propertyId: string): Promise<PropertyImages> => {
  const { data } = await supabase.from("property_images").select("slot,room_id,file_id").eq("property_id", propertyId);
  const out: PropertyImages = { logo: null, logoEn: null, cover: null, rooms: new Map() };
  for (const r of (data ?? []) as { slot: string; room_id: string | null; file_id: string }[]) {
    const url = `/api/file/${r.file_id}`;
    if (r.slot === "logo") out.logo = url;
    else if (r.slot === "logo_en") out.logoEn = url;
    else if (r.slot === "cover") out.cover = url;
    else if (r.room_id) out.rooms.set(r.room_id, url);
  }
  return out;
});

/** The logo for the chosen language: English if there is one, otherwise the Thai logo. */
export const logoFor = (i: PropertyImages, lang: "th" | "en") => (lang === "en" ? i.logoEn ?? i.logo : i.logo ?? i.logoEn);

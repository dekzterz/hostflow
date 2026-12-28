"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/session";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "application/pdf": "pdf" };

function ids(f: FormData) {
  const res = s(f, "res"), guest = s(f, "guest");
  if (!UUID.test(res) || !UUID.test(guest)) redirect("/tm30");
  return { res, guest, back: `/tm30/${res}/${guest}` };
}
function done(back: string, error?: string): never {
  revalidatePath(back);
  revalidatePath("/tm30");
  redirect(`${back}?${error ? `error=${encodeURIComponent(error)}` : "ok=1"}`);
}

export async function saveInfoAction(f: FormData) {
  const { res, guest, back } = ids(f);
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("save_tm30_info", {
    p_reservation: res, p_guest: guest,
    p: {
      first_name: s(f, "first_name"), middle_name: s(f, "middle_name"), last_name: s(f, "last_name"), no_last_name: s(f, "no_last_name"),
      gender: s(f, "gender"), birth_date: s(f, "birth_date"),
      nationality: s(f, "nationality"), passport_no: s(f, "passport_no"), issuing_country: s(f, "issuing_country"),
      visa_type: s(f, "visa_type"), entry_date: s(f, "entry_date"), point_of_entry: s(f, "point_of_entry"),
      arrival_card_no: s(f, "arrival_card_no"), stay_permitted_until: s(f, "stay_permitted_until"),
    },
  });
  done(back, error?.message);
}

export async function confirmAction(f: FormData) {
  const { res, guest, back } = ids(f);
  const { supabase, properties } = await requireUser();
  const local = s(f, "reported_at"); // yyyy-mm-ddThh:mm in Bangkok time
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) done(back, "invalid date");
  let path: string | null = null;
  const file = f.get("evidence");
  if (file instanceof File && file.size > 0) {
    const ext = EXT[file.type];
    if (!ext || file.size > 3.5 * 1024 * 1024) done(back, "evidence_invalid");
    path = `${properties[0].property_id}/${res}/${guest}-${Date.now()}.${ext}`;
    const { error: up } = await supabase.storage.from("tm30").upload(path, file, { contentType: file.type, upsert: false });
    if (up) done(back, "evidence_upload_failed");
  }
  const args = { p_guest: guest, p_reference: s(f, "reference"), p_reported_at: `${local}:00+07:00`, p_evidence: path };
  const { error } = s(f, "kind") === "monthly"
    ? await supabase.rpc("confirm_tm30_lease", { p_lease: res, ...args })
    : await supabase.rpc("confirm_tm30", { p_reservation: res, ...args });
  done(back, error?.message);
}

export async function setPortalAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("set_tm30_portal", { p_property: properties[0].property_id, p_url: s(f, "url") });
  revalidatePath("/tm30");
  redirect(`/tm30?${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}`);
}

/** Full passport number on screen only, on request. Every reveal is written to the audit log. */
export async function revealPassportAction(guest: string): Promise<{ value?: string; error?: string }> {
  if (!UUID.test(guest)) return { error: "not found" };
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("reveal_passport", { p_guest: guest });
  return error ? { error: error.message } : { value: (data as string | null) ?? "" };
}

/** Approve or reject what a guest typed on the online check-in page. */
export async function reviewCheckinAction(f: FormData) {
  const id = s(f, "submission");
  if (!UUID.test(id)) redirect("/tm30");
  const approve = s(f, "approve") === "1";
  const { supabase } = await requireUser();
  const { error } = await supabase.rpc("checkin_review", { p_submission: id, p_approve: approve, p_reason: s(f, "reason") || null });
  revalidatePath("/tm30");
  redirect(`/tm30?${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}#inbox`);
}

/** Owner: delete the passport photos whose delete date has come, without waiting for the nightly job. */
export async function purgePhotosAction() {
  const { supabase, properties } = await requireUser();
  const { error } = await supabase.rpc("purge_id_photos", { p_property: properties[0].property_id });
  revalidatePath("/tm30");
  redirect(`/tm30?${error ? `error=${encodeURIComponent(error.message)}` : "ok=1"}`);
}

/** A check-in photo (passport / ID) as a data URL, on request only. Each view is logged. */
export async function viewPhotoAction(file: string): Promise<{ url?: string; error?: string }> {
  if (!UUID.test(file)) return { error: "not found" };
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("file_get", { p_file: file });
  if (error) return { error: error.message };
  const d = data as { mime: string; data: string };
  return { url: `data:${d.mime};base64,${d.data}` };
}

/** Confirm or correct the nationality of the ticked people (tm30 page) or one person (lease / booking page). */
export async function setNationalityAction(f: FormData) {
  const { supabase, properties } = await requireUser();
  const guests = f.getAll("g").map(String).filter((x) => UUID.test(x));
  const choice = s(f, "nat");
  const nat = (choice === "other" ? s(f, "other") : choice).toUpperCase();
  const raw = s(f, "back");
  const back = /^\/(tm30|monthly\/lease\/[0-9a-f-]{36}|bookings\/[0-9a-f-]{36})$/.test(raw) ? raw : "/tm30";
  const hash = back === "/tm30" ? "#nationality" : "";
  revalidatePath(back);
  revalidatePath("/tm30");
  revalidatePath("/", "layout");
  if (!guests.length) redirect(`${back}?error=${encodeURIComponent("please choose at least one person")}${hash}`);
  if (!/^[A-Z]{3}$/.test(nat)) redirect(`${back}?error=nationality_invalid${hash}`);
  const { error } = await supabase.rpc("set_guest_nationality", { p_property: properties[0].property_id, p_guests: guests, p_nationality: nat });
  redirect(error ? `${back}?error=${encodeURIComponent(error.message)}${hash}` : `${back}?ok=1${hash}`);
}

import { SITE } from "@/lib/product";
import { redirect } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { appEnv } from "@/lib/env";
import { LangSwitch } from "@/components/LangThemeSwitch";
import {
  createPropertyAction, finishSetupAction, saveLockersBikesAction, saveRoomsAction, saveWelcomeAction,
} from "./actions";

// Defaults are the real details Pahn provided for Ban Rim Nam Apartment. Every field is editable.
const DEFAULT_ROOMS = [{ code: "101", max: 2 }, { code: "103", max: 2 }, { code: "", max: 2 }, { code: "", max: 2 }];
const DEFAULT_ITEMS = [
  { th: "น้ำดื่ม 600 ml", en: "Drinking water 600 ml", uth: "ขวด", uen: "bottle", qty: 2, basis: "per_guest_per_night" },
  { th: "กาแฟ 3-in-1", en: "3-in-1 coffee", uth: "ซอง", uen: "sachet", qty: 2, basis: "per_guest_per_night" },
  { th: "ขนมทาโร่", en: "Taro snack", uth: "ซอง", uen: "pack", qty: 1, basis: "per_guest_per_stay" },
  { th: "แครกเกอร์ Imperial", en: "Imperial crackers", uth: "ชิ้น", uen: "piece", qty: 2, basis: "per_room_per_stay" },
  { th: "กระดาษทิชชู่", en: "Tissue", uth: "ม้วน", uen: "roll", qty: 2, basis: "per_room_per_stay" },
];

const ERRORS: Record<string, [string, string]> = {
  owner_only: ["เฉพาะเจ้าของที่พัก (Owner) ตั้งค่าส่วนนี้ได้", "Only the Owner can do this step"],
  name_required: ["กรุณากรอกชื่อที่พัก", "Property name is required"],
  room_required: ["ต้องมีอย่างน้อย 1 ห้อง", "Add at least one room"],
  room_duplicate: ["เลขห้องซ้ำกัน", "Room numbers must be unique"],
  max_guests_invalid: ["จำนวนแขกสูงสุดต้องเป็น 1–50", "Max guests must be 1–50"],
  locker_duplicate: ["ชื่อ Locker ซ้ำกัน", "Locker codes must be unique"],
  bikes_invalid: ["จำนวนจักรยานไม่ถูกต้อง", "Invalid number of bicycles"],
  rule_invalid: ["จำนวนหรือหลักการคำนวณไม่ถูกต้อง", "Invalid quantity or rule"],
};

export default async function SetupPage({ searchParams }: PageProps<"/setup">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop?.setup_completed_at) redirect("/");
  // Single-property mode: a new account never creates a property; it asks to join instead.
  if (!prop) {
    const { data: canCreate } = await supabase.rpc("can_create_property");
    if (!canCreate) redirect("/pending");
  }

  const errCode = typeof sp.error === "string" ? sp.error : "";
  const err = errCode ? (ERRORS[errCode] ? t(...ERRORS[errCode]) : errCode) : "";

  let step = 1;
  let summary: { rooms: { code: string; max_guests: number }[]; lockers: string[]; bikes: number; items: number } | null = null;
  if (prop) {
    if (prop.role !== "owner") {
      return <Shell lang={lang} step={0}><p className="card">{t("ที่พักนี้ยังตั้งค่าไม่เสร็จ กรุณาให้เจ้าของที่พักตั้งค่าให้เรียบร้อยก่อน", "This property is not set up yet. Please ask the Owner to finish setup.")}</p></Shell>;
    }
    const id = prop.property_id;
    const [{ data: rooms }, { data: lockers }, { count: bikes }, { count: items }] = await Promise.all([
      supabase.from("rooms").select("code,max_guests").eq("property_id", id).order("sort_order"),
      supabase.from("lockers").select("code").eq("property_id", id).order("code"),
      supabase.from("bicycles").select("id", { count: "exact", head: true }).eq("property_id", id),
      supabase.from("inventory_items").select("id", { count: "exact", head: true }).eq("property_id", id),
    ]);
    summary = { rooms: rooms ?? [], lockers: (lockers ?? []).map((l) => l.code), bikes: bikes ?? 0, items: items ?? 0 };
    if (!summary.rooms.length) step = 2;
    else if (!summary.lockers.length && !summary.bikes && !summary.items && !sp.skip_lockers) step = 3;
    else if (!summary.items) step = 4;
    else step = 5;
  }

  return (
    <Shell lang={lang} step={step}>
      {err && <p className="err" role="alert">{err}</p>}

      {step === 1 && (
        <form action={createPropertyAction} className="card space-y-4">
          <h2 className="text-lg font-semibold">{t("1. ข้อมูลที่พัก", "1. Property")}</h2>
          {appEnv === "production" && (
            <p className="rounded-xl bg-sage2 px-3 py-2 text-sm">{t("ระบบจริง: เริ่มต้นว่างเปล่า ไม่มีข้อมูลจำลอง", "Production: starts empty, no sample data")}</p>
          )}
          <Field label={t("ชื่อที่พัก", "Property name")} name="name" defaultValue="Ban Rim Nam Apartment" required />
          <Field label={t("จังหวัด", "Province")} name="province" defaultValue="พระนครศรีอยุธยา" />
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("เวลาเช็กอิน", "Check-in time")} name="check_in_time" type="time" defaultValue="14:00" />
            <Field label={t("เวลาเช็กเอาต์", "Check-out time")} name="check_out_time" type="time" defaultValue="12:00" />
          </div>
          <button className="btn-primary w-full">{t("บันทึกและไปต่อ", "Save and continue")}</button>
        </form>
      )}

      {step === 2 && (
        <form action={saveRoomsAction} className="card space-y-4">
          <h2 className="text-lg font-semibold">{t("2. ห้องพัก", "2. Rooms")}</h2>
          <p className="text-sm text-mute">{t("เว้นว่างแถวที่ไม่ใช้ เพิ่มห้องภายหลังได้", "Leave unused rows empty. You can add rooms later.")}</p>
          {DEFAULT_ROOMS.map((r, i) => (
            <div key={i} className="grid grid-cols-2 gap-3">
              <Field label={t("เลขห้อง", "Room")} name="code" defaultValue={r.code} />
              <Field label={t("แขกสูงสุด", "Max guests")} name="max_guests" type="number" defaultValue={String(r.max)} min={1} max={50} />
            </div>
          ))}
          <button className="btn-primary w-full">{t("บันทึกและไปต่อ", "Save and continue")}</button>
        </form>
      )}

      {step === 3 && (
        <form action={saveLockersBikesAction} className="card space-y-4">
          <h2 className="text-lg font-semibold">{t("3. Locker และจักรยาน", "3. Lockers and bicycles")}</h2>
          <Field label={t("ชื่อ Locker (คั่นด้วยจุลภาค)", "Locker codes (comma separated)")} name="lockers" defaultValue="A, B, C" />
          <Field label={t("จำนวนจักรยาน", "Number of bicycles")} name="bikes" type="number" defaultValue="2" min={0} max={50} />
          <p className="text-sm text-mute">{t("รหัส Locker ไม่ได้ตั้งตรงนี้ จะตั้งใหม่ทุกการจองและเก็บแบบเข้ารหัส", "Locker codes are not set here: they change per booking and are stored encrypted.")}</p>
          <button className="btn-primary w-full">{t("บันทึกและไปต่อ", "Save and continue")}</button>
        </form>
      )}

      {step === 4 && (
        <form action={saveWelcomeAction} className="card space-y-4">
          <h2 className="text-lg font-semibold">{t("4. ของ Welcome Set และกฎการจัด", "4. Welcome Set items and rules")}</h2>
          <p className="text-sm text-mute">{t("ค่าเริ่มต้นมาจากกฎที่คุณให้ไว้ แก้ได้ภายหลังในหน้าตั้งค่าโดยไม่ต้องแก้โค้ด", "Defaults come from your rules; they stay editable later without code changes.")}</p>
          {DEFAULT_ITEMS.map((it, i) => (
            <fieldset key={i} className="space-y-2 rounded-xl border border-line p-3">
              <div className="grid grid-cols-2 gap-2">
                <Field label={t("ชื่อ (ไทย)", "Name (Thai)")} name="name_th" defaultValue={it.th} />
                <Field label={t("ชื่อ (อังกฤษ)", "Name (English)")} name="name_en" defaultValue={it.en} />
                <Field label={t("หน่วย (ไทย)", "Unit (Thai)")} name="unit_th" defaultValue={it.uth} />
                <Field label={t("หน่วย (อังกฤษ)", "Unit (English)")} name="unit_en" defaultValue={it.uen} />
                <Field label={t("จำนวน", "Qty")} name="qty" type="number" step="0.01" min={0} defaultValue={String(it.qty)} />
                <div>
                  <label className="label">{t("คิดตาม", "Per")}</label>
                  <select name="basis" defaultValue={it.basis} className="field">
                    <option value="per_guest_per_night">{t("ต่อคนต่อคืน", "guest per night")}</option>
                    <option value="per_guest_per_stay">{t("ต่อคนต่อการจอง", "guest per stay")}</option>
                    <option value="per_room_per_stay">{t("ต่อห้องต่อการจอง", "room per stay")}</option>
                  </select>
                </div>
              </div>
            </fieldset>
          ))}
          <button className="btn-primary w-full">{t("บันทึกและไปต่อ", "Save and continue")}</button>
        </form>
      )}

      {step === 5 && summary && (
        <form action={finishSetupAction} className="card space-y-4">
          <h2 className="text-lg font-semibold">{t("5. ตรวจสอบและเปิดใช้งาน", "5. Review and go live")}</h2>
          <ul className="space-y-1 text-sm">
            <li>{t("ที่พัก", "Property")}: <b>{prop!.name}</b></li>
            <li>{t("ห้อง", "Rooms")}: {summary.rooms.map((r) => `${r.code} (${t("สูงสุด", "max")} ${r.max_guests})`).join(", ")}</li>
            <li>Locker: {summary.lockers.join(", ") || "-"} · {t("จักรยาน", "Bicycles")}: {summary.bikes}</li>
            <li>{t("ของ Welcome Set", "Welcome Set items")}: {summary.items}</li>
          </ul>
          <Field label={t("วันเริ่มใช้งานจริง", "Go-live date")} name="go_live_on" type="date" defaultValue={todayInBangkok()} />
          <p className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn">
            {t("หลังเปิดใช้: นับของจริงแล้วยืนยันยอดสต๊อกตั้งต้น และเชิญผู้ช่วย (มาในงานย่อย 1E และ 1C ส่วนจัดการผู้ใช้)", "After go-live: count real stock and confirm opening stock, and invite your assistant (steps 1E and 1C user management).")}
          </p>
          <button className="btn-primary w-full">{t("เปิดใช้งาน", "Go live")}</button>
        </form>
      )}
    </Shell>
  );
}

function Shell({ children, lang, step }: { children: React.ReactNode; lang: "th" | "en"; step: number }) {
  return (
    <main className="mx-auto w-full max-w-lg flex-1 space-y-4 px-4 py-6">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-sm text-mute">{SITE.th}</p>
          <h1 className="text-2xl font-semibold">{lang === "en" ? "Initial setup" : "ตั้งค่าเริ่มต้น"}</h1>
        </div>
        <LangSwitch lang={lang} />
      </div>
      {step > 0 && (
        <ol className="flex gap-1" aria-label="progress">
          {[1, 2, 3, 4, 5].map((s) => (
            <li key={s} className={`h-1.5 flex-1 rounded-full ${s <= step ? "bg-sage" : "bg-line"}`} aria-current={s === step ? "step" : undefined} />
          ))}
        </ol>
      )}
      {children}
    </main>
  );
}

function Field(props: { label: string; name: string; defaultValue?: string; type?: string; required?: boolean; min?: number; max?: number; step?: string }) {
  const { label, ...rest } = props;
  const id = `${props.name}-${label}`;
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className="field" {...rest} />
    </div>
  );
}

import { cookies } from "next/headers";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { appEnv } from "@/lib/env";
import Link from "next/link";
import { FontSizeSwitch, LangSwitch, ThemeSwitch } from "@/components/LangThemeSwitch";

export default async function Settings() {
  const { supabase, properties, email } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const store = await cookies();
  const theme = store.get("hf-theme")?.value ?? "auto";
  const fs = store.get("hf-fs")?.value ?? "md";
  const [{ data: rooms }, { data: lockers }, { data: bikes }] = await Promise.all([
    supabase.from("rooms").select("code,max_guests").eq("property_id", prop.property_id).order("sort_order"),
    supabase.from("lockers").select("code").eq("property_id", prop.property_id).order("code"),
    supabase.from("bicycles").select("name").eq("property_id", prop.property_id).order("name"),
  ]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("ตั้งค่า", "Settings")}</h1>

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("การแสดงผล", "Display")}</h2>
        <div className="flex items-center justify-between"><span>{t("ภาษา", "Language")}</span><LangSwitch lang={lang} /></div>
        <div className="flex items-center justify-between gap-3"><span>{t("ธีม", "Theme")}</span><ThemeSwitch lang={lang} current={theme} /></div>
        <div className="flex flex-wrap items-center justify-between gap-3"><span>{t("ขนาดตัวอักษร", "Text size")}</span><FontSizeSwitch lang={lang} current={fs} /></div>
      </section>

      <section className="card divide-y divide-line p-0">
        {[
          ["/settings/images", t("รูปและโลโก้", "Pictures and logo"), true],
          ["/settings/welcome", t("กฎ Welcome Set", "Welcome Set rules"), true],
          ["/settings/ical", "Airbnb iCal", prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.settings)],
          ["/settings/receipt", t("หัวใบเสร็จ", "Receipt header"), prop.role !== "housekeeping"],
          ["/tm30", t("ตม.30 แจ้งที่พักคนต่างชาติ", "TM.30 foreign guest reports"), prop.role === "owner" || (prop.role === "admin" && !!prop.permissions?.tm30)],
          ["/settings/team", t("ทีมและสิทธิ์", "Team and permissions"), prop.role === "owner"],
        ].filter(([, , show]) => show).map(([href, label]) => (
          <Link key={String(href)} href={String(href)} className="flex min-h-12 items-center justify-between px-4">
            <span>{label}</span><span aria-hidden className="text-mute">›</span>
          </Link>
        ))}
      </section>

      <section className="card space-y-1 text-sm">
        <h2 className="mb-2 font-semibold">{t("ที่พัก", "Property")}</h2>
        <p>{prop.name}</p>
        <p className="text-mute">{t("ห้อง", "Rooms")}: {(rooms ?? []).map((r) => `${r.code} (${t("สูงสุด", "max")} ${r.max_guests})`).join(", ") || "-"}</p>
        <p className="text-mute">Locker: {(lockers ?? []).map((l) => l.code).join(", ") || "-"}</p>
        <p className="text-mute">{t("จักรยาน", "Bicycles")}: {(bikes ?? []).length}</p>
        <p className="text-mute">{t("สภาพแวดล้อม", "Environment")}: {appEnv === "demo" ? "Demo / Development" : "Production"}</p>
      </section>

      <section className="card space-y-3 text-sm">
        <p className="text-mute">{t("เข้าสู่ระบบด้วย", "Signed in as")} {email || "-"}</p>
        <form action="/auth/signout" method="post">
          <button className="btn w-full text-bad">{t("ออกจากระบบ", "Sign out")}</button>
        </form>
      </section>
    </div>
  );
}

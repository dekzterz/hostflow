import { cookies } from "next/headers";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { appEnv } from "@/lib/env";
import Link from "next/link";
import { ChangePasswordForm } from "./ChangePasswordForm";
import { AccentSwitch, FontSizeSwitch, LangSwitch, ThemeSwitch } from "@/components/LangThemeSwitch";

export default async function Settings() {
  const { supabase, properties, email } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const store = await cookies();
  const theme = store.get("hf-theme")?.value ?? "auto";
  const fs = store.get("hf-fs")?.value ?? "md";
  const accent = store.get("hf-accent")?.value ?? "blue";
  const owner = prop.role === "owner";
  const adminWith = (k: string) => owner || (prop.role === "admin" && !!prop.permissions?.[k as keyof typeof prop.permissions]);
  const [{ data: rooms }, { data: lockers }, { data: bikes }] = await Promise.all([
    supabase.from("rooms").select("code,max_guests").eq("property_id", prop.property_id).order("sort_order"),
    supabase.from("lockers").select("code").eq("property_id", prop.property_id).order("code"),
    supabase.from("bicycles").select("name").eq("property_id", prop.property_id).order("name"),
  ]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("ตั้งค่า", "Settings")}</h1>

      <section className="card space-y-3" id="display">
        <h2 className="font-semibold">{t("ธีมและขนาดตัวอักษร", "Theme and text size")}</h2>
        <p className="text-xs text-mute">{t("บันทึกไว้กับบัญชีของคุณ เข้าจากเครื่องอื่นก็ได้ค่าเดิม", "Saved to your account, so other devices get the same.")}</p>
        <div className="flex items-center justify-between"><span>{t("ภาษา", "Language")}</span><LangSwitch lang={lang} /></div>
        <div className="flex flex-wrap items-center justify-between gap-3"><span>{t("โหมด", "Mode")}</span><ThemeSwitch lang={lang} current={theme} /></div>
        <div className="space-y-2"><span>{t("สีธีม", "Theme colour")}</span><AccentSwitch lang={lang} current={accent} /></div>
        <div className="space-y-2"><span>{t("ขนาดตัวอักษร", "Text size")}</span><FontSizeSwitch lang={lang} current={fs} /></div>
      </section>

      {([
        [t("ที่พักและเอกสาร", "Property and documents"), [
          ["/settings/receipt", t("ข้อมูลที่พักและผู้ให้เช่า (หัวบิล / ใบเสร็จ)", "Property and landlord details (bill / receipt header)"), prop.role !== "housekeeping"],
          ["/settings/images", t("โลโก้และรูปภาพ", "Logo and pictures"), true],
          ["/monthly/settings#promptpay", t("บัญชีธนาคารและพร้อมเพย์", "Bank account and PromptPay"), owner],
        ]],
        [t("ค่าเช่าและบิล", "Rent and bills"), [
          ["/monthly/settings#defaults", t("ค่าเช่า ค่าน้ำ ค่าไฟ ค่าส่วนกลาง และรูปแบบบิล", "Rent, water, electricity, common fee, bill format"), adminWith("settings")],
          ["/monthly/settings#rules", t("รอบบิลและการจดมิเตอร์", "Billing cycle and meter reading"), adminWith("settings")],
          ["/settings/bill-message", t("ข้อความแจ้งบิลผู้เช่า", "Bill message to tenants"), adminWith("settings")],
          ["/monthly/settings/rooms", t("ประเภทห้องและค่าเช่า", "Room types and rent"), adminWith("settings")],
          ["/monthly/settings/deductions", t("รายการหักเงินประกันที่ใช้บ่อย", "Usual deposit deductions"), adminWith("settings")],
        ]],
        [t("ห้องรายวัน (Airbnb)", "Daily rooms (Airbnb)"), [
          ["/settings/welcome", t("กฎ Welcome Set", "Welcome Set rules"), true],
          ["/settings/guide", t("กฎและคู่มือที่พัก (ลิงก์เช็กอิน)", "House rules and guide (check-in link)"), adminWith("settings")],
          ["/settings/bikes", t("จักรยาน (ประจำห้อง รหัสล็อก)", "Bicycles (rooms, lock codes)"), adminWith("settings")],
          ["/settings/ical", "Airbnb iCal", adminWith("settings")],
          ["/tm30", t("ตม.30 แจ้งที่พักคนต่างชาติ", "TM.30 foreign guest reports"), adminWith("tm30")],
        ]],
        [t("ผู้ใช้ ความปลอดภัย และข้อมูล", "Users, security and data"), [
          ["/settings/team", t("ผู้ใช้และสิทธิ์", "Users and permissions"), owner],
          ["/export", t("สำรองข้อมูลและดาวน์โหลด Excel", "Backup and Excel download"), owner],
          ["/settings/audit", t("ประวัติการแก้ไข", "Change history"), owner],
        ]],
      ] as [string, [string, string, boolean][]][]).map(([title, links]) => links.some((l) => l[2]) && (
        <section key={title} className="card p-0">
          <h2 className="border-b border-line px-4 py-2.5 font-semibold">{title}</h2>
          <div className="divide-y divide-line">
            {links.filter(([, , show]) => show).map(([href, label]) => (
              <Link key={href} href={href} className="nav-item flex min-h-12 items-center justify-between px-4">
                <span>{label}</span><span aria-hidden className="text-mute">›</span>
              </Link>
            ))}
          </div>
        </section>
      ))}

      <section className="card space-y-1 text-sm">
        <h2 className="mb-2 font-semibold">{t("ที่พัก", "Property")}</h2>
        <p>{prop.name}</p>
        <p className="text-mute">{t("ห้อง", "Rooms")}: {(rooms ?? []).map((r) => `${r.code} (${t("สูงสุด", "max")} ${r.max_guests})`).join(", ") || "-"}</p>
        <p className="text-mute">Locker: {(lockers ?? []).map((l) => l.code).join(", ") || "-"}</p>
        <p className="text-mute">{t("จักรยาน", "Bicycles")}: {(bikes ?? []).length}</p>
        <p className="text-mute">{t("สภาพแวดล้อม", "Environment")}: {appEnv === "demo" ? "Demo / Development" : "Production"}</p>
      </section>

      <section className="card space-y-3" id="password">
        <h2 className="font-semibold">{t("เปลี่ยนรหัสผ่าน", "Change password")}</h2>
        <p className="text-xs text-mute">{t("ใช้รหัสแบบไหนก็ได้ ไม่จำกัดจำนวนตัวหรือชนิดตัวอักษร", "Any password you like: no length or character rules.")}</p>
        <ChangePasswordForm lang={lang} />
      </section>

      <section className="card space-y-3 text-sm">
        <p className="text-mute">{t("เข้าสู่ระบบด้วย", "Signed in as")} {(email ?? "").replace(/@login\.hostflow\.invalid$/, "") || "-"}</p>
        <form action="/auth/signout" method="post">
          <button className="btn w-full text-bad">{t("ออกจากระบบ", "Sign out")}</button>
        </form>
      </section>
    </div>
  );
}

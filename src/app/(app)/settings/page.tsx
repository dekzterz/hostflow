import { cookies } from "next/headers";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { appEnv } from "@/lib/env";
import Link from "next/link";
import { FontSizeSwitch, LangSwitch, ThemeSwitch } from "@/components/LangThemeSwitch";
import { LINE_PROVIDER, lineLoginOn } from "@/lib/line-login";
import { linkLineAction, unlinkLineAction } from "./line-account-actions";

export default async function Settings({ searchParams }: PageProps<"/settings">) {
  const sp = await searchParams;
  const { supabase, properties, email } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const store = await cookies();
  const theme = store.get("hf-theme")?.value ?? "auto";
  const fs = store.get("hf-fs")?.value ?? "md";
  const [{ data: rooms }, { data: lockers }, { data: bikes }, { data: idents }] = await Promise.all([
    supabase.from("rooms").select("code,max_guests").eq("property_id", prop.property_id).order("sort_order"),
    supabase.from("lockers").select("code").eq("property_id", prop.property_id).order("code"),
    supabase.from("bicycles").select("name").eq("property_id", prop.property_id).order("name"),
    lineLoginOn ? supabase.auth.getUserIdentities() : Promise.resolve({ data: null }),
  ]);
  const identities = idents?.identities ?? [];
  const lineId = identities.find((i) => i.provider === LINE_PROVIDER);
  const lineName = typeof lineId?.identity_data?.name === "string" ? lineId.identity_data.name : "";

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
        <p className="text-mute">{t("เข้าสู่ระบบด้วย", "Signed in as")} {email || (lineId ? "LINE" : "-")}</p>
        {lineLoginOn && (
          <div className="space-y-2 rounded-xl border border-line p-3" data-line-account={lineId ? "linked" : "none"}>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold">{t("บัญชี LINE", "LINE account")}</span>
              <span className={`rounded-full px-2 py-0.5 text-xs ${lineId ? "bg-ok-bg text-ok" : "bg-soft text-mute"}`}>{lineId ? t("ผูกแล้ว", "Linked") : t("ยังไม่ผูก", "Not linked")}</span>
            </div>
            {sp.line === "linked" && <p className="rounded-lg bg-ok-bg px-3 py-2 text-ok" role="status">{t("ผูก LINE แล้ว ครั้งหน้ากด \"เข้าสู่ระบบด้วย LINE\" ได้เลย", "LINE linked. Next time just tap \"Sign in with LINE\".")}</p>}
            {sp.line === "unlinked" && <p className="rounded-lg bg-sage2 px-3 py-2" role="status">{t("ยกเลิกการผูก LINE แล้ว", "LINE unlinked")}</p>}
            {sp.line === "error" && <p className="err" role="alert">{t("ทำรายการกับ LINE ไม่สำเร็จ (บัญชี LINE นี้อาจผูกกับบัญชีอื่นอยู่แล้ว)", "That didn't work (this LINE account may already be linked to another account).")}</p>}
            {lineId ? (
              <>
                <p className="text-mute">{lineName && <>{lineName} · </>}{t("กด \"เข้าสู่ระบบด้วย LINE\" ที่หน้าเข้าสู่ระบบ จะเข้าบัญชีนี้", "\"Sign in with LINE\" on the login page opens this account")}</p>
                {identities.length > 1 && <form action={unlinkLineAction}><button className="btn w-full">{t("ยกเลิกการผูก LINE", "Unlink LINE")}</button></form>}
              </>
            ) : (
              <>
                <p className="text-mute">{t("ผูกครั้งเดียว ต่อไปเข้าสู่ระบบด้วย LINE ได้โดยไม่ต้องพิมพ์รหัสผ่าน", "Link once, then sign in with LINE without typing a password")}</p>
                <form action={linkLineAction}><button data-line-link className="flex min-h-11 w-full items-center justify-center rounded-xl bg-[#06C755] px-4 font-semibold text-white">{t("ผูกบัญชี LINE", "Link LINE")}</button></form>
              </>
            )}
          </div>
        )}
        <form action="/auth/signout" method="post">
          <button className="btn w-full text-bad">{t("ออกจากระบบ", "Sign out")}</button>
        </form>
      </section>
    </div>
  );
}

import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { getLang } from "@/lib/i18n";
import { contactAdminUrl } from "@/app/login/ContactAdmin";
import { CheckinForm, type Stay } from "./CheckinForm";

export const metadata: Metadata = { title: "Online check-in", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** Public page for a guest or tenant (no account). Shows only this one stay: room, dates, house rules, the owner's guest guide and a contact button. */
export default async function CheckinPage({ params, searchParams }: PageProps<"/checkin/[token]">) {
  const { token } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : sp.lang === "th" ? "th" : await getLang();
  const supabase = await createClient();
  const { data } = /^[A-Za-z0-9_-]{20,100}$/.test(token)
    ? await supabase.rpc("checkin_open", { p_token: token })
    : { data: { ok: false } };
  const stay = data as Stay & { ok: boolean };
  return (
    <main className="mx-auto w-full max-w-xl flex-1 px-4 py-6">
      {stay?.ok ? <CheckinForm token={token} stay={stay} initialLang={lang} contactUrl={contactAdminUrl()} /> : (
        <div className="card space-y-2 text-center">
          <h1 className="text-xl font-semibold">ลิงก์นี้ใช้ไม่ได้ · This link can&apos;t be used</h1>
          <p className="text-sm text-mute">ลิงก์หมดอายุ ถูกยกเลิก หรือส่งข้อมูลครบแล้ว กรุณาติดต่อที่พัก<br />The link has expired, was revoked or was already used. Please contact the property.</p>
        </div>
      )}
    </main>
  );
}

import { redirect } from "next/navigation";
import { getLang } from "@/lib/i18n";
import { createClient } from "@/lib/supabase/server";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { NewPasswordForm } from "./NewPasswordForm";

/** Reached from the reset link (which signs the person in): choose a new password. */
export default async function Reset({ searchParams }: PageProps<"/reset">) {
  const first = (await searchParams).first === "1";
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect("/forgot");
  const lang = await getLang();
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-5 py-10">
      <SiteBrand brand={await getBrand()} lang={lang} />
      <h1 className="text-2xl font-semibold">{t("ตั้งรหัสผ่านใหม่", "Set a new password")}</h1>
      {first && <p className="rounded-xl bg-sage2 p-3 text-sm" data-first-login>{t("คุณเข้าด้วยรหัสชั่วคราวจากเจ้าของที่พัก กรุณาตั้งรหัสผ่านของคุณเองก่อนใช้งาน จะใช้รหัสแบบไหนก็ได้ พิมพ์ 2 ครั้งให้ตรงกัน", "You signed in with a temporary password from the owner. Choose your own password first. Any password is fine; type it twice.")}</p>}
      <NewPasswordForm lang={lang} />
    </main>
  );
}

import { redirect } from "next/navigation";
import { getLang } from "@/lib/i18n";
import { createClient } from "@/lib/supabase/server";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { NewPasswordForm } from "./NewPasswordForm";

/** Reached from the reset link (which signs the person in): choose a new password. */
export default async function Reset() {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  if (!data?.claims?.sub) redirect("/forgot");
  const lang = await getLang();
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-5 py-10">
      <SiteBrand brand={await getBrand()} lang={lang} />
      <h1 className="text-2xl font-semibold">{t("ตั้งรหัสผ่านใหม่", "Set a new password")}</h1>
      <NewPasswordForm lang={lang} />
    </main>
  );
}

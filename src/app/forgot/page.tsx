import Link from "next/link";
import { getLang } from "@/lib/i18n";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { ProductFooter } from "@/components/ProductFooter";
import { EmailOnlyForm } from "./EmailOnlyForm";

export default async function Forgot() {
  const lang = await getLang();
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-5 py-10">
      <SiteBrand brand={await getBrand()} lang={lang} />
      <div>
        <h1 className="text-2xl font-semibold">{t("ลืมรหัสผ่าน", "Forgot password")}</h1>
        <p className="text-mute">{t("ใส่อีเมลที่ใช้สมัคร ระบบจะส่งลิงก์ตั้งรหัสผ่านใหม่ให้", "Enter your account email and we'll send a link to set a new password")}</p>
      </div>
      <EmailOnlyForm lang={lang} />
      <Link href="/login" className="text-center text-sm text-sage underline">{t("กลับไปหน้าเข้าสู่ระบบ", "Back to sign in")}</Link>
      <ProductFooter className="text-center" lang={lang} />
    </main>
  );
}

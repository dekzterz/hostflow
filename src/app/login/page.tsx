import { getLang } from "@/lib/i18n";
import { LangSwitch } from "@/components/LangThemeSwitch";
import { BrandName, RiversideScene } from "@/components/Brand";
import { LoginForm } from "./LoginForm";
import { ProductFooter } from "@/components/ProductFooter";
import { lineLoginOn } from "@/lib/line-login";

/** Product login: HostFlow branding only. A property's own logo appears after sign-in. */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const lang = await getLang();
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const sceneLabel = t("ภาพวาดบ้านริมน้ำ (ภาพประกอบ ไม่ใช่ภาพถ่ายสถานที่จริง)", "Drawing of a riverside house (illustration, not a photo of a real place)");
  const points = [
    t("ห้องรายวันและรายเดือนในระบบเดียว", "Daily and monthly rooms in one place"),
    t("จดมิเตอร์และออกบิลจากมือถือ", "Read meters and issue bills from your phone"),
    t("แจ้งเตือน ตม.30 และยอดค้างชำระแบบมองเห็นชัด", "Clear visual alerts for TM.30 and unpaid bills"),
  ];
  return (
    <main className="grid flex-1 lg:grid-cols-[1.1fr_1fr]">
      {/* Deep Riverside Blue gradient: one of the few places the gradient is used. White text is 7:1 or more on it. */}
      <section className="hero hidden flex-col justify-center gap-8 px-14 py-12 lg:flex">
        <BrandName />
        <h2 className="max-w-lg text-4xl font-semibold leading-tight">{t("ระบบบริหารที่พักขนาดเล็ก ที่ทำงานเร็วและแม่นยำ", "Property management for small stays, fast and accurate")}</h2>
        <ul className="space-y-2 text-[#eaf5ff]">
          {points.map((p) => (
            <li key={p} className="flex items-center gap-2"><span aria-hidden className="text-[#7dd3fc]">✓</span>{p}</li>
          ))}
        </ul>
        <RiversideScene id="scene-d" label={sceneLabel} className="aspect-[16/7] w-full max-w-xl rounded-xl" />
      </section>
      <section className="mx-auto flex w-full max-w-sm flex-col justify-center gap-6 px-5 py-10">
        <div className="flex items-center justify-between">
          <BrandName />
          <LangSwitch lang={lang} />
        </div>
        <div>
          <h1 className="text-2xl font-semibold">{t("ยินดีต้อนรับกลับมา", "Welcome back")}</h1>
          <p className="text-mute">{t("เข้าสู่ระบบเพื่อจัดการที่พักของคุณ", "Sign in to manage your property")}</p>
        </div>
        <LoginForm lang={lang} line={lineLoginOn} lineError={sp.line === "error"} />
        <RiversideScene id="scene-m" label={sceneLabel} className="aspect-[16/7] w-full rounded-xl lg:hidden" />
        <p className="text-center text-xs text-mute">{t("ภาพประกอบวาดขึ้นใหม่ ไม่ใช่ภาพถ่ายสถานที่จริง", "Illustration only, not a photo of a real place")}</p>
        <ProductFooter className="text-center" />
      </section>
    </main>
  );
}

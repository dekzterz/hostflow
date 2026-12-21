import { getLang } from "@/lib/i18n";
import { LangSwitch } from "@/components/LangThemeSwitch";
import { RiversideScene } from "@/components/Brand";
import { LoginForm } from "./LoginForm";
import { ProductFooter } from "@/components/ProductFooter";
import { lineLoginOn } from "@/lib/line-login";
import { SITE } from "@/lib/product";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { ContactAdmin } from "./ContactAdmin";

/** Sign-in for Ban Rim Nam Apartment: the property's own name, logo and cover picture. */
export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const sp = await searchParams;
  const lang = await getLang();
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const brand = await getBrand();
  const cover = brand?.images.includes("cover");
  const sceneLabel = t("ภาพวาดบ้านริมน้ำ (ภาพประกอบ)", "Drawing of a riverside house (illustration)");
  return (
    <main className="grid flex-1 lg:grid-cols-[1.1fr_1fr]">
      <section className="hero hidden flex-col justify-end gap-6 overflow-hidden p-10 lg:flex" style={cover ? { backgroundImage: "linear-gradient(to top, rgba(11,24,48,.85), rgba(11,24,48,.1) 60%), url(/api/brand/cover)", backgroundSize: "cover", backgroundPosition: "center" } : undefined}>
        {!cover && <RiversideScene id="scene-d" label={sceneLabel} className="aspect-[16/9] w-full max-w-xl rounded-xl" />}
        <div className="text-white">
          <p className="text-4xl font-bold leading-tight">{SITE.th}</p>
          <p className="text-xl font-medium opacity-90">{SITE.en}</p>
          <p className="mt-2 text-[#eaf5ff]">{t(SITE.tagline.th, SITE.tagline.en)}</p>
        </div>
      </section>
      <section className="mx-auto flex w-full max-w-sm flex-col justify-center gap-6 px-5 py-10">
        <div className="flex justify-end"><LangSwitch lang={lang} /></div>
        {cover && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/api/brand/cover" alt={t("ภาพบ้านริมน้ำอพาร์ทเม้นท์", "Ban Rim Nam Apartment")} className="aspect-[16/8] w-full rounded-2xl object-cover lg:hidden" />
        )}
        <div className="space-y-2" data-site-brand>
          <SiteBrand brand={brand} lang={lang} size="lg" />
          <p className="text-mute">{t(SITE.tagline.th, SITE.tagline.en)}</p>
        </div>
        <LoginForm lang={lang} line={lineLoginOn} lineError={sp.line === "error"} initialMode={sp.mode === "up" ? "up" : "in"} />
        <ContactAdmin lang={lang} />
        <ProductFooter className="text-center" lang={lang} />
      </section>
    </main>
  );
}

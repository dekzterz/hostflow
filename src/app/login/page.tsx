import { getLang } from "@/lib/i18n";
import { LangSwitch } from "@/components/LangThemeSwitch";
import { LoginForm } from "./LoginForm";

export default async function LoginPage() {
  const lang = await getLang();
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-10">
      <div className="flex items-start justify-between">
        <div>
          <div className="mb-3 grid size-12 place-items-center rounded-2xl bg-sage text-xl font-bold text-sage-ink">H</div>
          <h1 className="text-2xl font-semibold">HostFlow</h1>
          <p className="text-mute">Ban Rim Nam Apartment</p>
        </div>
        <LangSwitch lang={lang} />
      </div>
      <LoginForm lang={lang} />
    </main>
  );
}

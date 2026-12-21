import { setFontSize, setLang, setTheme } from "@/app/prefs-actions";

export function LangSwitch({ lang }: { lang: "th" | "en" }) {
  return (
    <form action={setLang}>
      <input type="hidden" name="lang" value={lang === "en" ? "th" : "en"} />
      <button className="btn min-h-9 px-3 text-sm" aria-label="Change language">{lang === "en" ? "ภาษาไทย" : "English"}</button>
    </form>
  );
}

export function ThemeSwitch({ lang, current }: { lang: "th" | "en"; current: string }) {
  const opts = [
    ["auto", lang === "en" ? "Auto" : "อัตโนมัติ"],
    ["light", lang === "en" ? "Light" : "สว่าง"],
    ["dark", lang === "en" ? "Dark" : "มืด"],
  ] as const;
  return (
    <div className="flex gap-2">
      {opts.map(([v, label]) => (
        <form action={setTheme} key={v}>
          <input type="hidden" name="theme" value={v} />
          <button className={current === v ? "btn-primary min-h-9 px-3 text-sm" : "btn min-h-9 px-3 text-sm"} aria-pressed={current === v}>{label}</button>
        </form>
      ))}
    </div>
  );
}

export function FontSizeSwitch({ lang, current }: { lang: "th" | "en"; current: string }) {
  const opts = [
    ["md", lang === "en" ? "Normal" : "ปกติ", "text-sm"],
    ["lg", lang === "en" ? "Large" : "ใหญ่", "text-base"],
    ["xl", lang === "en" ? "Larger" : "ใหญ่มาก", "text-lg"],
  ] as const;
  return (
    <div className="flex gap-2" role="group" aria-label={lang === "en" ? "Text size" : "ขนาดตัวอักษร"}>
      {opts.map(([v, label, size]) => (
        <form action={setFontSize} key={v}>
          <input type="hidden" name="fs" value={v} />
          <button className={`${current === v ? "btn-primary" : "btn"} min-h-9 px-3 ${size}`} aria-pressed={current === v}>{label}</button>
        </form>
      ))}
    </div>
  );
}

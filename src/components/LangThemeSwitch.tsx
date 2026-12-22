import { Icon } from "@/components/Icon";
import { setAccent, setFontSize, setLang, setTheme, stepFontSize } from "@/app/prefs-actions";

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
    ["sm", lang === "en" ? "Small" : "เล็ก", "text-xs"],
    ["md", lang === "en" ? "Normal" : "ปกติ", "text-sm"],
    ["lg", lang === "en" ? "Large" : "ใหญ่", "text-base"],
    ["xl", lang === "en" ? "Larger" : "ใหญ่มาก", "text-lg"],
    ["xxl", lang === "en" ? "Largest" : "ใหญ่ที่สุด", "text-xl"],
  ] as const;
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={lang === "en" ? "Text size" : "ขนาดตัวอักษร"}>
      {opts.map(([v, label, size]) => (
        <form action={setFontSize} key={v}>
          <input type="hidden" name="fs" value={v} />
          <button className={`${current === v ? "btn-primary" : "btn"} min-h-9 px-3 ${size}`} aria-pressed={current === v}>{label}</button>
        </form>
      ))}
    </div>
  );
}

/** ก− / ก+ / reset in the top bar: one tap, no menu to find. */
export function FontStepper({ lang }: { lang: "th" | "en" }) {
  const b = "icon-btn min-w-10 px-1.5 font-semibold";
  return (
    <div className="flex items-center gap-0.5" role="group" aria-label={lang === "en" ? "Text size" : "ขนาดตัวอักษร"}>
      <form action={stepFontSize}><input type="hidden" name="dir" value="down" />
        <button className={`${b} text-sm`} aria-label={lang === "en" ? "Smaller text" : "ลดขนาดตัวอักษร"} title={lang === "en" ? "Smaller text" : "ลดขนาดตัวอักษร"} data-fs-down>ก−</button></form>
      <form action={stepFontSize}><input type="hidden" name="dir" value="reset" />
        <button className={`${b} hidden text-xs sm:grid`} aria-label={lang === "en" ? "Normal text size" : "ขนาดปกติ"} title={lang === "en" ? "Normal text size" : "ขนาดปกติ"} data-fs-reset>↺</button></form>
      <form action={stepFontSize}><input type="hidden" name="dir" value="up" />
        <button className={`${b} text-lg`} aria-label={lang === "en" ? "Larger text" : "เพิ่มขนาดตัวอักษร"} title={lang === "en" ? "Larger text" : "เพิ่มขนาดตัวอักษร"} data-fs-up>ก+</button></form>
    </div>
  );
}

const ACCENT_OPTS: [string, string, string, string][] = [
  ["blue", "#1366b5", "น้ำเงิน (ค่าเริ่มต้น)", "Blue (default)"],
  ["emerald", "#047857", "มรกต", "Emerald"],
  ["champagne", "#b08a45", "แชมเปญ", "Champagne"],
  ["sky", "#0ea5e9", "ฟ้า", "Sky Blue"],
  ["amber", "#d97706", "อำพัน", "Amber"],
  ["violet", "#7c3aed", "ม่วง", "Violet"],
  ["rose", "#e11d48", "ชมพูกุหลาบ", "Rose"],
];

export function AccentSwitch({ lang, current }: { lang: "th" | "en"; current: string }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={lang === "en" ? "Theme colour" : "สีธีม"}>
      {ACCENT_OPTS.map(([v, hex, th, en]) => (
        <form action={setAccent} key={v}>
          <input type="hidden" name="accent" value={v} />
          <button className={`btn min-h-10 px-3 text-sm ${current === v ? "border-sage bg-sage2 font-semibold" : ""}`} aria-pressed={current === v} data-accent-btn={v}>
            <span aria-hidden className="size-5 rounded-full ring-2 ring-white" style={{ background: hex }} />{lang === "en" ? en : th}{current === v && <span aria-hidden>✓</span>}
          </button>
        </form>
      ))}
    </div>
  );
}

/** Colour in the top bar: one tap opens the seven colours, one more tap changes the whole app. */
export function ColourQuick({ lang, current }: { lang: "th" | "en"; current: string }) {
  const cur = ACCENT_OPTS.find(([v]) => v === current) ?? ACCENT_OPTS[0];
  return (
    <details className="relative" data-colour-quick>
      <summary className="icon-btn list-none [&::-webkit-details-marker]:hidden" aria-label={lang === "en" ? "Theme colour" : "เปลี่ยนสีธีม"} title={lang === "en" ? "Theme colour" : "เปลี่ยนสีธีม"}>
        <span aria-hidden className="size-6 rounded-full ring-2 ring-line" style={{ background: cur[1] }} />
      </summary>
      <div className="absolute right-0 z-30 mt-2 w-60 space-y-1 rounded-xl border border-line bg-panel p-2 shadow-lg">
        <p className="px-2 pb-1 text-xs text-mute">{lang === "en" ? "Theme colour" : "สีธีม"}</p>
        {ACCENT_OPTS.map(([v, hex, th, en]) => (
          <form action={setAccent} key={v}>
            <input type="hidden" name="accent" value={v} />
            <button className={`flex min-h-10 w-full items-center gap-3 rounded-lg px-2 text-left text-sm hover:bg-hover ${current === v ? "bg-sage2 font-semibold" : ""}`} aria-pressed={current === v} data-colour-btn={v}>
              <span aria-hidden className="size-5 shrink-0 rounded-full" style={{ background: hex }} />{lang === "en" ? en : th}{current === v && <span aria-hidden className="ml-auto">✓</span>}
            </button>
          </form>
        ))}
      </div>
    </details>
  );
}

/** Night mode in the top bar: one tap between light and dark. */
export function NightQuick({ lang, current }: { lang: "th" | "en"; current: string }) {
  const dark = current === "dark";
  const label = dark ? (lang === "en" ? "Day mode" : "โหมดกลางวัน") : (lang === "en" ? "Night mode" : "โหมดกลางคืน");
  return (
    <form action={setTheme}>
      <input type="hidden" name="theme" value={dark ? "light" : "dark"} />
      <button className="icon-btn" aria-label={label} title={label} aria-pressed={dark} data-night-toggle><Icon name={dark ? "sun" : "moon"} className="size-6" /></button>
    </form>
  );
}

"use client";
import { useActionState, useState } from "react";
import { lineSignIn, signIn, signUp, type AuthState } from "./actions";

export function LoginForm({ lang, line, lineError, initialMode = "in" }: { lang: "th" | "en"; line: boolean; lineError: boolean; initialMode?: "in" | "up" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [mode, setMode] = useState<"in" | "up">(initialMode);
  const [inState, inAction, inPending] = useActionState<AuthState, FormData>(signIn, {});
  const [upState, upAction, upPending] = useActionState<AuthState, FormData>(signUp, {});
  const state = mode === "in" ? inState : upState;
  const pending = mode === "in" ? inPending : upPending;

  return (
    <div className="space-y-4">
    <div role="tablist" className="grid grid-cols-2 rounded-xl bg-soft p-1 text-sm font-semibold">
      {(["in", "up"] as const).map((m) => (
        <button key={m} type="button" role="tab" aria-selected={mode === m} data-mode={m} onClick={() => setMode(m)}
          className={`min-h-10 rounded-lg ${mode === m ? "bg-panel shadow-sm" : "text-mute"}`}>
          {m === "in" ? t("เข้าสู่ระบบ", "Sign in") : t("สมัครสมาชิก", "Register")}
        </button>
      ))}
    </div>
    {mode === "up" && (
      <p className="rounded-xl bg-sage2 px-3 py-2 text-sm">{t("สำหรับผู้เช่ารายเดือน พนักงาน แม่บ้าน และผู้ดูแล สมัครแล้วต้องรอเจ้าของอนุมัติก่อนใช้งาน · แขกรายวันและ Airbnb ใช้ลิงก์เช็กอินที่ได้รับ ไม่ต้องสมัคร", "For monthly tenants, staff, housekeepers and admins. After registering, wait for the owner to approve you. Daily and Airbnb guests use their check-in link; no account needed.")}</p>
    )}
    {line && (
      <>
        <form action={lineSignIn}>
          {/* LINE's own button colour, white text (LINE Login button guideline). */}
          <button data-line-login className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#06C755] px-4 font-semibold text-white hover:bg-[#05b34c]">
            <svg aria-hidden viewBox="0 0 24 24" className="size-6 fill-current"><path d="M12 3C6.5 3 2 6.6 2 11c0 3.9 3.5 7.2 8.3 7.9.3.1.8.2.9.5.1.3.1.7 0 1l-.1.9c0 .3-.2 1 .9.5s5.9-3.5 8-6C21.4 14.2 22 12.7 22 11c0-4.4-4.5-8-10-8Zm-3.6 10.5H6.4a.5.5 0 0 1-.5-.5V9a.5.5 0 0 1 1 0v3.5h1.5a.5.5 0 0 1 0 1Zm2-.5a.5.5 0 0 1-1 0V9a.5.5 0 0 1 1 0v4Zm4.6 0a.5.5 0 0 1-.9.3L12 10.6V13a.5.5 0 0 1-1 0V9a.5.5 0 0 1 .9-.3l2.1 2.7V9a.5.5 0 0 1 1 0v4Zm3.2-2.5a.5.5 0 0 1 0 1h-1.5v1h1.5a.5.5 0 0 1 0 1h-2a.5.5 0 0 1-.5-.5V9a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 0 1h-1.5v1h1.5Z" /></svg>
            {t("เข้าสู่ระบบ / สมัครสมาชิกด้วย LINE", "Sign in / register with LINE")}
          </button>
        </form>
        {lineError && <p className="err" role="alert">{t("เข้าสู่ระบบด้วย LINE ไม่สำเร็จ ลองใหม่อีกครั้ง หรือใช้อีเมล", "LINE sign-in didn't work. Try again, or use email.")}</p>}
        <div className="flex items-center gap-3 text-xs text-mute"><span className="h-px flex-1 bg-line" />{t("หรือใช้อีเมล", "or use email")}<span className="h-px flex-1 bg-line" /></div>
      </>
    )}
    <form action={mode === "in" ? inAction : upAction} className="space-y-4">
      <input type="hidden" name="lang" value={lang} />
      <div>
        <label className="label" htmlFor="email">{t("อีเมล", "Email")}</label>
        <input id="email" name="email" type="email" required autoComplete="email" className="field" />
      </div>
      <div>
        <label className="label" htmlFor="password">{t("รหัสผ่าน", "Password")}</label>
        <input
          id="password" name="password" type="password" required
          minLength={mode === "up" ? 10 : undefined}
          autoComplete={mode === "in" ? "current-password" : "new-password"}
          className="field"
        />
      </div>
      {state.error && <p className="err" role="alert">{state.error}</p>}
      {state.info && <p className="rounded-lg bg-sage2 px-3 py-2 text-sm" role="status">{state.info}</p>}
      <button className="btn-primary w-full" disabled={pending}>
        {pending ? t("กำลังดำเนินการ…", "Working…") : mode === "in" ? t("เข้าสู่ระบบ", "Sign in") : t("สมัครสมาชิก", "Register")}
      </button>
      {mode === "in" && <a href="/forgot" className="block text-center text-sm text-sage underline">{t("ลืมรหัสผ่าน", "Forgot password")}</a>}
    </form>
    </div>
  );
}

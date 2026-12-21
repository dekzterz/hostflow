"use client";
import { useActionState, useState } from "react";
import { signIn, signUp, type AuthState } from "./actions";

export function LoginForm({ lang, initialMode = "in", allowSignup = false }: { lang: "th" | "en"; initialMode?: "in" | "up"; allowSignup?: boolean }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [mode, setMode] = useState<"in" | "up">(allowSignup ? initialMode : "in");
  const [inState, inAction, inPending] = useActionState<AuthState, FormData>(signIn, {});
  const [upState, upAction, upPending] = useActionState<AuthState, FormData>(signUp, {});
  const state = mode === "in" ? inState : upState;
  const pending = mode === "in" ? inPending : upPending;

  return (
    <div className="space-y-4">
    {allowSignup && <div role="tablist" className="grid grid-cols-2 rounded-xl bg-soft p-1 text-sm font-semibold">
      {(["in", "up"] as const).map((m) => (
        <button key={m} type="button" role="tab" aria-selected={mode === m} data-mode={m} onClick={() => setMode(m)}
          className={`min-h-10 rounded-lg ${mode === m ? "bg-panel shadow-sm" : "text-mute"}`}>
          {m === "in" ? t("เข้าสู่ระบบ", "Sign in") : t("สมัครสมาชิก", "Register")}
        </button>
      ))}
    </div>}
    {mode === "up" && (
      <p className="rounded-xl bg-sage2 px-3 py-2 text-sm">{t("สำหรับผู้เช่ารายเดือน พนักงาน แม่บ้าน และผู้ดูแล สมัครแล้วต้องรอเจ้าของอนุมัติก่อนใช้งาน · แขกรายวันและ Airbnb ใช้ลิงก์เช็กอินที่ได้รับ ไม่ต้องสมัคร", "For monthly tenants, staff, housekeepers and admins. After registering, wait for the owner to approve you. Daily and Airbnb guests use their check-in link; no account needed.")}</p>
    )}
    <form action={mode === "in" ? inAction : upAction} className="space-y-4">
      <input type="hidden" name="lang" value={lang} />
      <div>
        <label className="label" htmlFor="email">{mode === "in" ? t("ชื่อผู้ใช้ หรือ อีเมล", "Username or email") : t("อีเมล", "Email")}</label>
        <input id="email" name="email" type={mode === "in" ? "text" : "email"} required autoComplete="username" autoCapitalize="none" spellCheck={false} className="field" />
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
      {mode === "in" && <p className="text-center text-sm text-mute">{t("ลืมรหัสผ่าน: ถ้าใช้ชื่อผู้ใช้ ให้เจ้าของที่พักตั้งรหัสชั่วคราวให้ใหม่ · ถ้าใช้อีเมล ", "Forgot password: with a username, ask the owner for a new temporary one · with an email, ")}<a href="/forgot" className="text-sage underline">{t("ขอลิงก์ทางอีเมล", "get a link by email")}</a></p>}
      {!allowSignup && <p className="text-center text-xs text-mute" data-signup-closed>{t("ไม่เปิดให้สมัครเอง เจ้าของที่พักเป็นผู้สร้างชื่อผู้ใช้ให้", "No self sign-up: the owner makes your username")}</p>}
    </form>
    </div>
  );
}

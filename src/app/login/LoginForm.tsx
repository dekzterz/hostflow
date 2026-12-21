"use client";
import { useActionState, useState } from "react";
import { signIn, signUp, type AuthState } from "./actions";

export function LoginForm({ lang, initialMode = "in" }: { lang: "th" | "en"; initialMode?: "in" | "up" }) {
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

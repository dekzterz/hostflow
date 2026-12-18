"use client";
import { useActionState, useState } from "react";
import { signIn, signUp, type AuthState } from "./actions";

export function LoginForm({ lang }: { lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [mode, setMode] = useState<"in" | "up">("in");
  const [inState, inAction, inPending] = useActionState<AuthState, FormData>(signIn, {});
  const [upState, upAction, upPending] = useActionState<AuthState, FormData>(signUp, {});
  const state = mode === "in" ? inState : upState;
  const pending = mode === "in" ? inPending : upPending;

  return (
    <form action={mode === "in" ? inAction : upAction} className="card space-y-4">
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
      {state.info && <p className="rounded-xl bg-sage2 px-3 py-2 text-sm" role="status">{state.info}</p>}
      <button className="btn-primary w-full" disabled={pending}>
        {pending ? t("กำลังดำเนินการ…", "Working…") : mode === "in" ? t("เข้าสู่ระบบ", "Sign in") : t("สร้างบัญชีเจ้าของที่พัก", "Create owner account")}
      </button>
      <button type="button" className="w-full text-sm text-sage underline" onClick={() => setMode(mode === "in" ? "up" : "in")}>
        {mode === "in" ? t("ยังไม่มีบัญชี? สร้างบัญชีเจ้าของที่พัก", "No account yet? Create the owner account") : t("มีบัญชีแล้ว? เข้าสู่ระบบ", "Have an account? Sign in")}
      </button>
    </form>
  );
}

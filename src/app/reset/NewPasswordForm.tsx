"use client";
import { useActionState } from "react";
import { resetPassword, type AuthState } from "../login/actions";

export function NewPasswordForm({ lang }: { lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [state, action, pending] = useActionState<AuthState, FormData>(resetPassword, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="lang" value={lang} />
      <div>
        <label className="label" htmlFor="password">{t("รหัสผ่านใหม่ (อย่างน้อย 10 ตัว)", "New password (10+ characters)")}</label>
        <input id="password" name="password" type="password" required minLength={10} autoComplete="new-password" className="field" />
      </div>
      {state.error && <p className="err" role="alert">{state.error}</p>}
      <button className="btn-primary w-full" disabled={pending}>{t("บันทึกรหัสผ่านใหม่", "Save new password")}</button>
    </form>
  );
}

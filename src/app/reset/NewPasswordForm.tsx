"use client";
import { useActionState } from "react";
import { resetPassword, type AuthState } from "../login/actions";

/** New password, typed twice. Any password is fine (no length or character rules). */
export function NewPasswordForm({ lang }: { lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [state, action, pending] = useActionState<AuthState, FormData>(resetPassword, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="lang" value={lang} />
      <div>
        <label className="label" htmlFor="password">{t("รหัสผ่านใหม่", "New password")}</label>
        <input id="password" name="password" type="password" required autoComplete="new-password" className="field" data-new-password />
      </div>
      <div>
        <label className="label" htmlFor="confirm">{t("พิมพ์รหัสผ่านใหม่อีกครั้ง", "Type the new password again")}</label>
        <input id="confirm" name="confirm" type="password" required autoComplete="new-password" className="field" data-confirm-password />
      </div>
      {state.error && <p className="err" role="alert" data-password-error>{state.error}</p>}
      <button className="btn-primary w-full" disabled={pending}>{t("บันทึกรหัสผ่านใหม่", "Save new password")}</button>
    </form>
  );
}

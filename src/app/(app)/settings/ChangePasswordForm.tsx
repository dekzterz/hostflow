"use client";
import { useActionState, useEffect, useRef } from "react";
import { changePassword, type AuthState } from "@/app/login/actions";

/** Settings: change your own password. Current password once, the new one twice. */
export function ChangePasswordForm({ lang }: { lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [state, action, pending] = useActionState<AuthState, FormData>(changePassword, {});
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state.info) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={action} className="space-y-3" data-change-password>
      <input type="hidden" name="lang" value={lang} />
      <div>
        <label className="label" htmlFor="current">{t("รหัสผ่านปัจจุบัน", "Current password")}</label>
        <input id="current" name="current" type="password" required autoComplete="current-password" className="field" />
      </div>
      <div>
        <label className="label" htmlFor="new-password">{t("รหัสผ่านใหม่", "New password")}</label>
        <input id="new-password" name="password" type="password" required autoComplete="new-password" className="field" />
      </div>
      <div>
        <label className="label" htmlFor="new-confirm">{t("พิมพ์รหัสผ่านใหม่อีกครั้ง", "Type the new password again")}</label>
        <input id="new-confirm" name="confirm" type="password" required autoComplete="new-password" className="field" />
      </div>
      {state.error && <p className="err" role="alert" data-password-error>{state.error}</p>}
      {state.info && <p className="rounded-lg bg-ok-bg px-3 py-2 text-sm text-ok" role="status" data-password-ok>{state.info}</p>}
      <button className="btn-primary w-full" disabled={pending}>{t("เปลี่ยนรหัสผ่าน", "Change password")}</button>
    </form>
  );
}

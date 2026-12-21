"use client";
import { useActionState } from "react";
import { forgotPassword, type AuthState } from "../login/actions";

export function EmailOnlyForm({ lang }: { lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [state, action, pending] = useActionState<AuthState, FormData>(forgotPassword, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="lang" value={lang} />
      <div>
        <label className="label" htmlFor="email">{t("อีเมล", "Email")}</label>
        <input id="email" name="email" type="email" required autoComplete="email" className="field" />
      </div>
      {state.info && <p className="rounded-lg bg-sage2 px-3 py-2 text-sm" role="status">{state.info}</p>}
      <button className="btn-primary w-full" disabled={pending}>{pending ? t("กำลังส่ง…", "Sending…") : t("ส่งลิงก์ตั้งรหัสผ่านใหม่", "Send reset link")}</button>
    </form>
  );
}

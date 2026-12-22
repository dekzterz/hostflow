"use client";
import { useActionState, useState } from "react";
import { createLoginAction, resetLoginAction, type LoginState } from "../actions";

type Perm = [string, string, string];

/** Shows a new username + temporary password once, big enough to read out or copy into a chat. */
function Result({ s, lang }: { s: LoginState; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [copied, setCopied] = useState(false);
  if (!s.password) return null;
  const text = t(`ชื่อผู้ใช้: ${s.username}\nรหัสชั่วคราว: ${s.password}\nเข้าที่ ${location.origin}/login แล้วตั้งรหัสใหม่ของตัวเอง`,
    `Username: ${s.username}\nTemporary password: ${s.password}\nSign in at ${location.origin}/login and choose your own password`);
  return (
    <div className="space-y-2 rounded-xl border-2 border-ok bg-ok-bg p-3" role="status" data-new-login>
      <p className="text-sm font-semibold text-ok">{t("สร้างแล้ว จดหรือคัดลอกตอนนี้ รหัสนี้จะแสดงครั้งเดียว", "Done. Write it down or copy it now: shown only once")}</p>
      <p className="text-sm">{t("ชื่อผู้ใช้", "Username")}: <b className="font-mono text-base" data-username>{s.username}</b></p>
      <p className="text-sm">{t("รหัสชั่วคราว", "Temporary password")}: <b className="font-mono text-lg tracking-wider" data-password>{s.password}</b></p>
      <button type="button" className="btn min-h-10" onClick={() => navigator.clipboard?.writeText(text).then(() => setCopied(true))}>
        {copied ? t("คัดลอกแล้ว ✓", "Copied ✓") : t("คัดลอกไปส่งในแชต", "Copy to send in a chat")}
      </button>
      <p className="text-xs text-mute">{t("ครั้งแรกที่เข้า ระบบจะให้ตั้งรหัสผ่านของตัวเองก่อนใช้งาน", "At first sign-in they must choose their own password")}</p>
    </div>
  );
}

export function CreateLoginForm({ lang, perms }: { lang: "th" | "en"; perms: Perm[] }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [s, action, pending] = useActionState<LoginState, FormData>(createLoginAction, {});
  const [role, setRole] = useState<"admin" | "housekeeping">("admin");
  return (
    <form action={action} className="card space-y-3" data-create-login>
      <h2 className="font-semibold">{t("สร้างชื่อผู้ใช้ให้ผู้ช่วย", "Make a username for a helper")}</h2>
      <p className="text-sm text-mute">{t("เช่น คุณแม่ ระบบตั้งรหัสชั่วคราวให้ แล้วผู้ช่วยต้องเปลี่ยนเป็นรหัสของตัวเองตอนเข้าครั้งแรก ไม่ต้องใช้อีเมล", "For example Mom. The system makes a temporary password; they change it at first sign-in. No email needed.")}</p>
      <input type="hidden" name="lang" value={lang} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor="display_name">{t("ชื่อที่ใช้เรียก", "Name")}</label>
          <input id="display_name" name="display_name" required maxLength={60} className="field" placeholder={t("เช่น คุณแม่", "e.g. Mom")} />
        </div>
        <div>
          <label className="label" htmlFor="username">{t("ชื่อผู้ใช้ (ภาษาอังกฤษตัวเล็ก/ตัวเลข)", "Username (a-z, 0-9)")}</label>
          <input id="username" name="username" required pattern="[a-z0-9][a-z0-9._\-]{2,29}" autoCapitalize="none" spellCheck={false} className="field font-mono" placeholder="mom" />
        </div>
      </div>
      <div className="flex flex-wrap gap-4 text-sm">
        {(["admin", "housekeeping"] as const).map((r) => (
          <label key={r} className="flex items-center gap-2">
            <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} className="size-5 accent-[var(--sage)]" />
            {r === "admin" ? t("ผู้ดูแล (เลือกสิทธิ์ได้)", "Admin (choose permissions)") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper")}
          </label>
        ))}
      </div>
      {role === "admin" && (
        <fieldset className="grid grid-cols-2 gap-2 text-sm">
          <legend className="sr-only">{t("สิทธิ์", "Permissions")}</legend>
          {perms.map(([k, th, en]) => (
            <label key={k} className="flex items-center gap-2">
              <input type="checkbox" name="perm" value={k} defaultChecked={k === "guests" || k === "finance_view" || k === "finance_edit"} className="size-5 accent-[var(--sage)]" />
              {t(th, en)}
            </label>
          ))}
        </fieldset>
      )}
      {s.error && <p className="err" role="alert">{s.error}</p>}
      <Result s={s} lang={lang} />
      <button className="btn-primary w-full" disabled={pending}>{pending ? t("กำลังสร้าง…", "Creating…") : t("สร้างชื่อผู้ใช้และรหัสชั่วคราว", "Create username and temporary password")}</button>
    </form>
  );
}

export function ResetLoginForm({ lang, userId, username }: { lang: "th" | "en"; userId: string; username: string }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [s, action, pending] = useActionState<LoginState, FormData>(resetLoginAction, {});
  return (
    <form action={action} className="space-y-2" data-reset-login={username}>
      <input type="hidden" name="lang" value={lang} />
      <input type="hidden" name="user_id" value={userId} />
      <input type="hidden" name="username" value={username} />
      {s.error && <p className="err" role="alert">{s.error}</p>}
      <Result s={s} lang={lang} />
      <button className="btn w-full" disabled={pending}>{t("ตั้งรหัสชั่วคราวใหม่ (ลืมรหัส)", "New temporary password (forgot)")}</button>
    </form>
  );
}

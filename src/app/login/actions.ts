"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export type AuthState = { error?: string; info?: string };

/** A username (no "@") made by the Owner signs in with its own internal address; email accounts work as before. */
function loginEmail(v: string) {
  const x = v.trim().toLowerCase();
  return x.includes("@") ? x : `${x}@login.hostflow.invalid`;
}

function read(formData: FormData) {
  return {
    email: String(formData.get("email") ?? "").trim(),
    password: String(formData.get("password") ?? ""),
    lang: formData.get("lang") === "en" ? "en" : "th",
  };
}

export async function signIn(_: AuthState, formData: FormData): Promise<AuthState> {
  const { email, password, lang } = read(formData);
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email: loginEmail(email), password });
  if (error) {
    if (/banned/i.test(error.message)) return { error: lang === "en" ? "This login is suspended. Ask the owner." : "บัญชีนี้ถูกระงับ กรุณาติดต่อเจ้าของที่พัก" };
    return { error: lang === "en" ? "Username/email or password is incorrect." : "ชื่อผู้ใช้/อีเมล หรือรหัสผ่านไม่ถูกต้อง" };
  }
  await applySavedPrefs(supabase);
  redirect("/");
}

export async function signUp(_: AuthState, formData: FormData): Promise<AuthState> {
  const { email, password, lang } = read(formData);
  const en = lang === "en";
  if (password.length < 10) {
    return { error: en ? "Use at least 10 characters." : "รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร" };
  }
  const supabase = await createClient();
  const { data: open } = await supabase.rpc("signup_open");
  if (open === false) return { error: en ? "Sign-up is closed. Ask the owner for a username." : "ปิดการสมัครเองแล้ว กรุณาขอชื่อผู้ใช้จากเจ้าของที่พัก" };
  const h = await headers();
  const origin = h.get("origin") ?? `https://${h.get("host")}`;
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: `${origin}/auth/callback?next=/pending` },
  });
  if (error) {
    return { error: en ? `Could not create the account: ${error.message}` : `สร้างบัญชีไม่สำเร็จ: ${error.message}` };
  }
  if (!data.session) {
    return { info: en ? "Check your email and tap the confirmation link, then sign in." : "กรุณาเปิดอีเมลแล้วกดลิงก์ยืนยัน จากนั้นกลับมาเข้าสู่ระบบ" };
  }
  redirect("/pending");
}

/** Send a password-reset link. Always answers the same way, so nobody can test which emails have an account. */
export async function forgotPassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const { email, lang } = read(formData);
  const supabase = await createClient();
  const h = await headers();
  const origin = h.get("origin") ?? `https://${h.get("host")}`;
  if (email) await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/auth/callback?next=/reset` });
  return { info: lang === "en" ? "If this email has an account, a reset link is on its way. Open it on this device." : "ถ้าอีเมลนี้มีบัญชี ระบบส่งลิงก์ตั้งรหัสผ่านใหม่ไปแล้ว กรุณาเปิดลิงก์จากเครื่องนี้" };
}

/** Check the new password typed twice. Any password is fine: no length or character rules. */
function newPassword(formData: FormData, en: boolean): { password: string } | { error: string } {
  const password = String(formData.get("password") ?? "");
  const confirm = String(formData.get("confirm") ?? "");
  if (!password) return { error: en ? "Type a new password." : "กรุณาพิมพ์รหัสผ่านใหม่" };
  if (password !== confirm) return { error: en ? "The two passwords are not the same. Type them again." : "รหัสผ่านสองช่องไม่ตรงกัน กรุณาพิมพ์ใหม่" };
  if (new TextEncoder().encode(password).length > 72) return { error: en ? "This password is too long." : "รหัสผ่านยาวเกินไป" };
  return { password };
}

/** Set a new password: after a temporary password, or after opening the reset link (which signs the person in first). */
export async function resetPassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const en = formData.get("lang") === "en";
  const p = newPassword(formData, en);
  if ("error" in p) return p;
  const supabase = await createClient();
  // Logins made by the Owner change their password in the database (this also clears "must change").
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims?.sub;
  const { data: me } = uid ? await supabase.from("login_accounts").select("must_change").eq("user_id", uid).limit(1) : { data: [] };
  if (me?.length && me[0].must_change) {
    const { error } = await supabase.rpc("change_my_password", { p_password: p.password });
    if (error) return { error: en ? "Could not save the password. Try again." : "บันทึกรหัสผ่านไม่สำเร็จ ลองใหม่อีกครั้ง" };
    redirect("/");
  }
  const { error } = await supabase.auth.updateUser({ password: p.password });
  if (error) {
    if (/weak|short|at least/i.test(error.message)) return { error: en ? "For a reset link, the password needs at least 6 characters. You can change it to anything later in Settings." : "การตั้งรหัสจากลิงก์อีเมล ต้องมีอย่างน้อย 6 ตัว หลังเข้าระบบแล้วเปลี่ยนเป็นแบบไหนก็ได้ในหน้าตั้งค่า" };
    return { error: en ? "The link has expired. Ask for a new one." : "ลิงก์หมดอายุแล้ว กรุณาขอลิงก์ใหม่" };
  }
  redirect("/");
}

/** Settings: change your own password (current password once, new one twice). */
export async function changePassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const en = formData.get("lang") === "en";
  const p = newPassword(formData, en);
  if ("error" in p) return p;
  const current = String(formData.get("current") ?? "");
  if (!current) return { error: en ? "Type your current password." : "กรุณาพิมพ์รหัสผ่านปัจจุบัน" };
  const supabase = await createClient();
  const { error } = await supabase.rpc("change_my_password", { p_password: p.password, p_current: current });
  if (error) {
    if (/wrong current/i.test(error.message)) return { error: en ? "The current password is not correct." : "รหัสผ่านปัจจุบันไม่ถูกต้อง" };
    return { error: en ? "Could not save the password. Try again." : "บันทึกรหัสผ่านไม่สำเร็จ ลองใหม่อีกครั้ง" };
  }
  return { info: en ? "Password changed. Use the new one next time you sign in." : "เปลี่ยนรหัสผ่านแล้ว ครั้งหน้าให้เข้าด้วยรหัสใหม่" };
}


/** Bring this account's saved display settings (theme, colour, text size) to this device. */
async function applySavedPrefs(supabase: Awaited<ReturnType<typeof createClient>>) {
  try {
    const { data: u } = await supabase.auth.getUser();
    if (!u.user) return;
    const { data } = await supabase.from("profiles").select("ui_prefs").eq("id", u.user.id).maybeSingle();
    const p = (data?.ui_prefs ?? {}) as Record<string, string>;
    const store = await cookies();
    const opt = { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" as const };
    if (p.theme === "light" || p.theme === "dark") store.set("hf-theme", p.theme, opt); else if (p.theme === "auto") store.delete("hf-theme");
    if (p.accent && p.accent !== "blue") store.set("hf-accent", p.accent, opt); else if (p.accent === "blue") store.delete("hf-accent");
    if (p.fs && p.fs !== "md") store.set("hf-fs", p.fs, opt); else if (p.fs === "md") store.delete("hf-fs");
    if (p.view === "table" || p.view === "cards") store.set("hf-view", p.view, opt);
  } catch { /* keep this device's settings */ }
}

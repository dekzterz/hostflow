"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { LINE_PROVIDER, lineLoginOn } from "@/lib/line-login";

export type AuthState = { error?: string; info?: string };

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
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) {
    return { error: lang === "en" ? "Email or password is incorrect." : "อีเมลหรือรหัสผ่านไม่ถูกต้อง" };
  }
  redirect("/");
}

export async function signUp(_: AuthState, formData: FormData): Promise<AuthState> {
  const { email, password, lang } = read(formData);
  const en = lang === "en";
  if (password.length < 10) {
    return { error: en ? "Use at least 10 characters." : "รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร" };
  }
  const supabase = await createClient();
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

/** Set a new password after opening the reset link (the link signs the person in first). */
export async function resetPassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const { password, lang } = read(formData);
  const en = lang === "en";
  if (password.length < 10) return { error: en ? "Use at least 10 characters." : "รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร" };
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password });
  if (error) return { error: en ? "The link has expired. Ask for a new one." : "ลิงก์หมดอายุแล้ว กรุณาขอลิงก์ใหม่" };
  redirect("/");
}

/** Sign in (or sign up) with LINE: Supabase sends the person to LINE and back to /auth/callback. */
export async function lineSignIn() {
  if (!lineLoginOn) redirect("/login");
  const supabase = await createClient();
  const h = await headers();
  const origin = h.get("origin") ?? `https://${h.get("host")}`;
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: LINE_PROVIDER,
    options: { redirectTo: `${origin}/auth/callback?next=/`, scopes: "profile openid" },
  });
  if (error || !data.url) redirect("/login?line=error");
  redirect(data.url);
}

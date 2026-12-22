"use server";
import { headers } from "next/headers";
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

/** Set a new password after opening the reset link (the link signs the person in first). */
export async function resetPassword(_: AuthState, formData: FormData): Promise<AuthState> {
  const { password, lang } = read(formData);
  const en = lang === "en";
  if (password.length < 10) return { error: en ? "Use at least 10 characters." : "รหัสผ่านต้องยาวอย่างน้อย 10 ตัวอักษร" };
  const supabase = await createClient();
  // Logins made by the Owner change their password in the database (this also clears "must change").
  const { data: claims } = await supabase.auth.getClaims();
  const uid = claims?.claims?.sub;
  const { data: me } = uid ? await supabase.from("login_accounts").select("user_id").eq("user_id", uid).limit(1) : { data: [] };
  if (me?.length) {
    const { error } = await supabase.rpc("change_my_password", { p_password: password });
    if (error) return { error: en ? "Could not save the password. Try again." : "บันทึกรหัสผ่านไม่สำเร็จ ลองใหม่อีกครั้ง" };
    redirect("/");
  }
  const { error } = await supabase.auth.updateUser({ password });
  if (error) return { error: en ? "The link has expired. Ask for a new one." : "ลิงก์หมดอายุแล้ว กรุณาขอลิงก์ใหม่" };
  redirect("/");
}


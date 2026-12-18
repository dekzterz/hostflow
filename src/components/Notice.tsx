const ERR: Record<string, [string, string]> = {
  forbidden: ["คุณไม่มีสิทธิ์ทำรายการนี้", "You don't have permission for this"],
  rule_invalid: ["จำนวนหรือหลักการคำนวณไม่ถูกต้อง", "Invalid quantity or rule"],
  prefix_invalid: ["ตัวนำหน้าเลขใบเสร็จใช้ A–Z, 0–9 หรือ - ได้ไม่เกิน 8 ตัว", "Receipt prefix: up to 8 of A–Z, 0–9, -"],
  "no account with this email yet": ["ยังไม่มีบัญชีที่ใช้อีเมลนี้ ให้ผู้ช่วยสร้างบัญชีก่อน", "No account with this email yet. Ask them to create one first."],
  "already a member": ["คนนี้อยู่ในทีมแล้ว", "Already a team member"],
};

export function Notice({ sp, lang }: { sp: Record<string, string | string[] | undefined>; lang: "th" | "en" }) {
  const t = (p: [string, string]) => (lang === "en" ? p[1] : p[0]);
  if (sp.ok) return <p role="status" className="rounded-xl bg-sage2 px-3 py-2 text-sm">{t(["บันทึกแล้ว", "Saved"])}</p>;
  const e = typeof sp.error === "string" ? sp.error : "";
  if (!e) return null;
  return <p role="alert" className="err">{ERR[e] ? t(ERR[e]) : e}</p>;
}

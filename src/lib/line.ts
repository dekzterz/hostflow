// LINE Official Account: settings, signature check and sending (server only).
// Secrets come only from environment variables set in Vercel. Nothing is hardcoded.
import { createHmac, timingSafeEqual } from "node:crypto";
import { appEnv } from "./env";

export const lineConfigured = () => Boolean(process.env.LINE_CHANNEL_SECRET && process.env.LINE_CHANNEL_ACCESS_TOKEN && process.env.LINE_OA_BASIC_ID);
/** Messages really leave only in production with sending switched on. Everything else is recorded as "simulated". */
export const lineLive = () => lineConfigured() && appEnv === "production" && process.env.LINE_SEND === "on";
/** The OA's basic ID, like @abc1234 (public). */
export const lineBasicId = () => (process.env.LINE_OA_BASIC_ID ?? "").trim();

/** LINE signs every webhook body with the channel secret (HMAC-SHA256, base64). */
export function lineSignatureOk(body: string, signature: string | null, secret = process.env.LINE_CHANNEL_SECRET ?? ""): boolean {
  if (!secret || !signature) return false;
  const want = createHmac("sha256", secret).update(body).digest();
  let got: Buffer;
  try { got = Buffer.from(signature, "base64"); } catch { return false; }
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Link that opens the OA chat with the code already typed in. */
export const lineAddUrl = (code: string) => `https://line.me/R/oaMessage/${encodeURIComponent(lineBasicId())}/?${encodeURIComponent(code)}`;

type Text = { type: "text"; text: string };
async function call(path: string, body: unknown): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`https://api.line.me/v2/bot/message/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  }).catch((e: Error) => ({ ok: false, status: 0, text: async () => e.message }) as unknown as Response);
  if (res.ok) return { ok: true };
  return { ok: false, error: `LINE ${res.status}: ${(await res.text()).slice(0, 200)}` };
}
/** Reply to a message the user just sent (free, does not count toward the monthly quota). */
export const lineReply = (replyToken: string, messages: Text[]) => call("reply", { replyToken, messages });
/** Push a message (counts toward the monthly quota). */
export const linePush = (to: string, messages: Text[]) => call("push", { to, messages });

const money = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const thDate = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("th-TH", { ...o, timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));

/** The text of a bill or reminder. Only room, month, amount, due date and the tenant's own private link: no names. */
export function lineBillText(kind: "bill" | "reminder", m: { property: string; room: string; period_month: string | null; balance: number; due_date: string }, link: string, today: string): string {
  const month = m.period_month ? thDate(m.period_month, { month: "long", year: "numeric" }) : "";
  const due = thDate(m.due_date, { day: "numeric", month: "long", year: "numeric" });
  if (kind === "bill") {
    return `${m.property}\nบิลห้อง ${m.room} เดือน${month}\nยอดชำระ ${money(m.balance)} บาท\nครบกำหนด ${due}\n\nดูบิลและสแกนจ่าย: ${link}\nโอนแล้วกรุณาแนบสลิปในลิงก์นี้`;
  }
  const late = m.due_date < today;
  return `${m.property}\n${late ? "แจ้งยอดค้างชำระ" : "แจ้งเตือนครบกำหนดชำระ"} ห้อง ${m.room} เดือน${month}\nยอดคงเหลือ ${money(m.balance)} บาท (ครบกำหนด ${due})\n\nดูบิลและสแกนจ่าย: ${link}\nถ้าชำระแล้ว ขออภัยและขอบคุณครับ/ค่ะ`;
}

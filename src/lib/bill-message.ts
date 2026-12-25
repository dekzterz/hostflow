/** The text that tells a tenant about a bill. The owner can edit it in Settings; words in {braces} are filled in from the bill. */
export type TenantMsg = { room: string; monthTh: string; monthEn: string; balance: string; dueTh: string; dueEn: string; overdue: boolean };
export type BillMsgKey = "bill_msg_th" | "bill_msg_overdue_th" | "bill_msg_en" | "bill_msg_overdue_en";
export type BillMsgTemplates = Partial<Record<BillMsgKey, string | null>>;

export const BILL_MSG_KEYS: BillMsgKey[] = ["bill_msg_th", "bill_msg_overdue_th", "bill_msg_en", "bill_msg_overdue_en"];
export const BILL_MSG_MAX = 2000;

export const DEFAULT_BILL_MSG: Record<BillMsgKey, string> = {
  bill_msg_th: "แจ้งบิลห้อง {ห้อง} เดือน{เดือน}\nยอดที่ต้องชำระ {ยอด} บาท\nครบกำหนด {ครบกำหนด}\nดูบิล สแกน QR พร้อมเพย์ และแนบสลิปได้ที่ {ลิงก์}\nโอนแล้วรบกวนส่งสลิปด้วย ขอบคุณ",
  bill_msg_overdue_th: "แจ้งเตือน: บิลห้อง {ห้อง} เดือน{เดือน} เลยกำหนดชำระแล้ว\nยอดที่ต้องชำระ {ยอด} บาท\nครบกำหนด {ครบกำหนด}\nดูบิล สแกน QR พร้อมเพย์ และแนบสลิปได้ที่ {ลิงก์}\nโอนแล้วรบกวนส่งสลิปด้วย ขอบคุณ",
  bill_msg_en: "Room {room} bill for {month}\nAmount to pay: {amount} baht\nDue: {due}\nSee the bill, scan the PromptPay QR and send your slip: {link}\nPlease send the slip after paying. Thank you.",
  bill_msg_overdue_en: "Reminder: room {room} bill for {month} is past due\nAmount to pay: {amount} baht\nDue: {due}\nSee the bill, scan the PromptPay QR and send your slip: {link}\nPlease send the slip after paying. Thank you.",
};

type Field = "room" | "month" | "amount" | "due" | "link";
/** Each field has a Thai and an English word; both work in either language. */
export const BILL_MSG_FIELDS: { field: Field; th: string; en: string }[] = [
  { field: "room", th: "ห้อง", en: "room" },
  { field: "month", th: "เดือน", en: "month" },
  { field: "amount", th: "ยอด", en: "amount" },
  { field: "due", th: "ครบกำหนด", en: "due" },
  { field: "link", th: "ลิงก์", en: "link" },
];
const WORD = /\{([^{}\n]*)\}/g;
const fieldOf = (word: string) => BILL_MSG_FIELDS.find((f) => f.th === word.trim() || f.en === word.trim().toLowerCase())?.field;

/** Words in braces that HostFlow doesn't know (a typo would otherwise reach the tenant). */
export const unknownWords = (text: string) => [...text.matchAll(WORD)].filter((m) => !fieldOf(m[1])).map((m) => m[0]);

/** What to store: null (= standard text) when the box is empty or unchanged. */
export function cleanTemplate(key: BillMsgKey, raw: string): string | null {
  const v = raw.replace(/\r\n?/g, "\n").trim();
  return !v || v === DEFAULT_BILL_MSG[key] ? null : v;
}

export function buildTenantMessage(m: TenantMsg, lang: "th" | "en", link: string | null, templates: BillMsgTemplates = {}): string {
  const key: BillMsgKey = lang === "en" ? (m.overdue ? "bill_msg_overdue_en" : "bill_msg_en") : m.overdue ? "bill_msg_overdue_th" : "bill_msg_th";
  const tpl = templates[key] || DEFAULT_BILL_MSG[key];
  const values: Record<Field, string> = {
    room: m.room, month: lang === "en" ? m.monthEn : m.monthTh, amount: m.balance, due: lang === "en" ? m.dueEn : m.dueTh, link: link ?? "",
  };
  const hasLink = (line: string) => [...line.matchAll(WORD)].some((x) => fieldOf(x[1]) === "link");
  const lines = tpl.split("\n");
  // No link made yet: leave out the line that talks about it. Link made but not in the owner's text: add it at the end.
  const used = link ? (lines.some(hasLink) ? lines : [...lines, "{link}"]) : lines.filter((l) => !hasLink(l));
  return used.join("\n").replace(WORD, (all, word) => { const f = fieldOf(word); return f ? values[f] : all; }).trim();
}

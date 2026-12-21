// Browser-only: draw one bill as a picture (PNG) for the owner to share in their own LINE chat with the tenant.
// The browser draws the text, so Thai vowels and tone marks come out right. Nothing is uploaded or stored.

export type BillPic = {
  lang: "th" | "en";
  property: string; phone: string | null; number: string; room: string; customer: string | null; month: string | null;
  issued: string; due: string;
  lines: { text: string; meter: string | null; amount: number }[];
  total: number; paid: number; balance: number;
  qr: string | null; ppName: string | null; ppMasked: string | null;
  payTo: string[];
};

const W = 1080, PAD = 64;
const C = { sage: "#5f7d6a", cream: "#f7f3ea", ink: "#222222", mute: "#6b6b6b", line: "#e4e0d6", bad: "#b3261e" };
export const money = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("qr")); i.src = src; });
}

/** Split text into lines that fit `max` pixels (Thai has no spaces, so fall back to characters). */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const out: string[] = [];
  const seg = typeof Intl !== "undefined" && "Segmenter" in Intl
    ? [...new Intl.Segmenter("th", { granularity: "word" }).segment(text)].map((s) => s.segment)
    : [...text];
  let cur = "";
  for (const piece of seg) {
    if (ctx.measureText(cur + piece).width <= max || cur === "") cur += piece;
    else { out.push(cur.trimEnd()); cur = piece.trimStart(); }
  }
  if (cur) out.push(cur);
  return out.length ? out : [""];
}

export async function drawBill(p: BillPic): Promise<Blob> {
  await document.fonts?.ready;
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  const en = p.lang === "en";
  const t = (th: string, e: string) => (en ? e : th);
  const qr = p.qr ? await loadImg(p.qr) : null;

  const big = document.createElement("canvas");
  big.width = W; big.height = 4000;
  const ctx = big.getContext("2d")!;
  const f = (size: number, weight = 400) => { ctx.font = `${weight} ${size}px ${font}`; };
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, big.height);
  ctx.textBaseline = "top";

  // Header band
  ctx.fillStyle = C.sage; ctx.fillRect(0, 0, W, 210);
  ctx.fillStyle = "#ffffff";
  f(44, 700); ctx.fillText(p.property, PAD, 50, W - PAD * 2);
  f(30, 400); ctx.fillText(`${t("ใบแจ้งหนี้", "Bill")} ${p.number}${p.phone ? ` · ${t("โทร", "Tel")} ${p.phone}` : ""}`, PAD, 120, W - PAD * 2);
  let y = 250;

  // Room, month, due
  ctx.fillStyle = C.ink; f(56, 700);
  ctx.fillText(`${t("ห้อง", "Room")} ${p.room}`, PAD, y);
  if (p.month) { f(34, 500); ctx.fillStyle = C.mute; ctx.textAlign = "right"; ctx.fillText(`${t("เดือน", "Month")} ${p.month}`, W - PAD, y + 14); ctx.textAlign = "left"; }
  y += 86;
  f(30); ctx.fillStyle = C.mute;
  if (p.customer) { ctx.fillText(`${t("ผู้เช่า", "Tenant")}: ${p.customer}`, PAD, y, W - PAD * 2); y += 46; }
  ctx.fillText(`${t("ออกบิล", "Issued")} ${p.issued} · ${t("ครบกำหนด", "Due")} ${p.due}`, PAD, y, W - PAD * 2); y += 70;

  // Lines
  ctx.strokeStyle = C.line; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(PAD, y); ctx.lineTo(W - PAD, y); ctx.stroke(); y += 24;
  for (const l of p.lines) {
    f(34, 500); ctx.fillStyle = C.ink;
    const rows = wrap(ctx, l.text, W - PAD * 2 - 260);
    rows.forEach((r, i) => ctx.fillText(r, PAD, y + i * 46));
    ctx.textAlign = "right"; ctx.fillText(money(l.amount), W - PAD, y); ctx.textAlign = "left";
    y += rows.length * 46;
    if (l.meter) { f(28); ctx.fillStyle = C.mute; ctx.fillText(`${t("มิเตอร์", "Meter")} ${l.meter}`, PAD, y); y += 40; }
    y += 18;
  }
  ctx.beginPath(); ctx.moveTo(PAD, y); ctx.lineTo(W - PAD, y); ctx.stroke(); y += 28;
  f(36, 600); ctx.fillStyle = C.ink;
  ctx.fillText(t("รวม", "Total"), PAD, y); ctx.textAlign = "right"; ctx.fillText(`${money(p.total)} ${t("บาท", "THB")}`, W - PAD, y); ctx.textAlign = "left"; y += 56;
  if (p.paid > 0) {
    f(32); ctx.fillStyle = C.mute;
    ctx.fillText(t("ชำระแล้ว", "Paid"), PAD, y); ctx.textAlign = "right"; ctx.fillText(money(p.paid), W - PAD, y); ctx.textAlign = "left"; y += 52;
  }

  // Amount to pay (big, the one thing the tenant must see)
  y += 10;
  ctx.fillStyle = p.balance > 0 ? C.cream : "#e8f1ea";
  ctx.fillRect(PAD, y, W - PAD * 2, 140);
  ctx.fillStyle = p.balance > 0 ? C.ink : C.sage;
  f(34, 600); ctx.fillText(p.balance > 0 ? t("ยอดที่ต้องชำระ", "Amount to pay") : t("ชำระครบแล้ว ขอบคุณ", "Paid in full. Thank you."), PAD + 32, y + 24);
  if (p.balance > 0) { f(60, 700); ctx.textAlign = "right"; ctx.fillText(`${money(p.balance)} ฿`, W - PAD - 32, y + 40); ctx.textAlign = "left"; }
  y += 180;

  // PromptPay QR
  if (qr) {
    const s = 420, x = (W - s) / 2;
    ctx.drawImage(qr, x, y, s, s); y += s + 16;
    ctx.textAlign = "center"; ctx.fillStyle = C.ink; f(32, 600);
    ctx.fillText(t("สแกนจ่ายพร้อมเพย์", "Scan to pay with PromptPay"), W / 2, y); y += 48;
    f(28); ctx.fillStyle = C.mute;
    ctx.fillText(`${t("ผู้รับ", "To")} ${p.ppName ?? ""} · ${p.ppMasked ?? ""}`, W / 2, y); y += 56;
    ctx.textAlign = "left";
  }
  if (p.balance > 0 && p.payTo.length) {
    f(30, 600); ctx.fillStyle = C.ink; ctx.fillText(t("หรือโอนเข้าบัญชี", "Or transfer to"), PAD, y); y += 46;
    f(30); for (const a of p.payTo) { ctx.fillText(a, PAD, y, W - PAD * 2); y += 44; }
    y += 10;
  }
  if (p.balance > 0) {
    f(28); ctx.fillStyle = C.mute;
    for (const r of wrap(ctx, t("โอนแล้วรบกวนส่งสลิปกลับมาในแชตนี้ด้วย ขอบคุณ", "After paying, please send the slip back in this chat. Thank you."), W - PAD * 2)) { ctx.fillText(r, PAD, y); y += 42; }
  }
  y += PAD - 10;

  const out = document.createElement("canvas");
  out.width = W; out.height = y;
  out.getContext("2d")!.drawImage(big, 0, 0);
  return new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error("image"))), "image/png"));
}

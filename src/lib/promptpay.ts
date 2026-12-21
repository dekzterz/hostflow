// PromptPay QR payload (Thai QR Payment, EMVCo merchant-presented format).
// Pure functions only: no network, no storage. Showing a QR never means money was received.

const AID = "A000000677010111";

function tlv(tag: string, value: string): string {
  return tag + String(value.length).padStart(2, "0") + value;
}

/** CRC16-CCITT (poly 0x1021, init 0xFFFF), as required by EMVCo tag 63. */
export function crc16(text: string): string {
  let crc = 0xffff;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** Digits only; returns null when it is not a phone (10, starting 06/08/09), national/tax id (13) or e-wallet (15). */
export function normalizePromptPayId(raw: string | null | undefined): string | null {
  const v = (raw ?? "").replace(/\D/g, "");
  if (/^0[689]\d{8}$/.test(v)) return v;
  if (/^\d{13}$/.test(v) || /^\d{15}$/.test(v)) return v;
  return null;
}

/** Show only the last 4 digits, e.g. "xxx-xxx-1234". */
export function maskPromptPayId(id: string): string {
  return "•••• " + id.slice(-4);
}

/**
 * Build the payload string for a PromptPay QR.
 * amount: baht; when given (>0) the QR is single-use style (010212) with the amount fixed.
 */
export function promptPayPayload(id: string, amount?: number | null): string {
  const v = normalizePromptPayId(id);
  if (!v) throw new Error("invalid promptpay id");
  const target =
    v.length === 10 ? tlv("01", "0066" + v.slice(1)) : v.length === 13 ? tlv("02", v) : tlv("03", v);
  const hasAmount = typeof amount === "number" && Number.isFinite(amount) && amount > 0;
  if (hasAmount && Math.round(amount * 100) > 99999999) throw new Error("amount too large");
  let p =
    tlv("00", "01") +
    tlv("01", hasAmount ? "12" : "11") +
    tlv("29", tlv("00", AID) + target) +
    tlv("58", "TH") +
    tlv("53", "764");
  if (hasAmount) p += tlv("54", (Math.round(amount * 100) / 100).toFixed(2));
  p += "6304";
  return p + crc16(p);
}

/** A QR ready to show: SVG for the screen, PNG to save, and the amount it carries. */
export type PayQr = { svg: string; png: string; amount: number };

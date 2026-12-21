import "server-only";
import QRCode from "qrcode";
import { promptPayPayload } from "./promptpay";

/** Server-side QR as an SVG string (no image request, nothing stored). */
export async function promptPaySvg(id: string, amount?: number | null): Promise<string> {
  return QRCode.toString(promptPayPayload(id, amount), { type: "svg", errorCorrectionLevel: "M", margin: 2, color: { dark: "#000000", light: "#ffffff" } });
}

/** PNG data URL of the same QR, so a tenant paying from the same phone can save it and open it in the bank app. */
export async function promptPayPng(id: string, amount?: number | null): Promise<string> {
  return QRCode.toDataURL(promptPayPayload(id, amount), { errorCorrectionLevel: "M", margin: 3, width: 480 });
}

import type { PayQr } from "./promptpay";
export type { PayQr };

export async function promptPayQr(id: string, amount: number): Promise<PayQr> {
  const [svg, png] = await Promise.all([promptPaySvg(id, amount), promptPayPng(id, amount)]);
  return { svg, png, amount };
}

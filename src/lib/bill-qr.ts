import "server-only";
import { promptPayQr, type PayQr } from "@/lib/promptpay-qr";
import { maskPromptPayId } from "@/lib/promptpay";

type OpenBill = { id: string; status: string; balance: number | string };

/** PromptPay QR pictures for the unpaid bills. The full PromptPay number stays on the server: the page gets only the
 * QR pictures, the masked number and the name. */
export async function buildBillQr(promptpay: { id: string; name: string } | null | undefined, bills: OpenBill[] | undefined):
  Promise<{ name: string; masked: string; bills: Record<string, PayQr>; all: PayQr | null } | null> {
  if (!promptpay) return null;
  const open = (bills ?? []).filter((b) => (b.status === "issued" || b.status === "partial") && Number(b.balance) > 0);
  if (open.length === 0) return null;
  const out: Record<string, PayQr> = {};
  for (const b of open) out[b.id] = await promptPayQr(promptpay.id, Number(b.balance));
  const sum = Math.round(open.reduce((a, b) => a + Number(b.balance) * 100, 0)) / 100;
  return { name: promptpay.name, masked: maskPromptPayId(promptpay.id), bills: out, all: open.length > 1 ? await promptPayQr(promptpay.id, sum) : null };
}

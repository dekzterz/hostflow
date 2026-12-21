import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { getLang } from "@/lib/i18n";
import { promptPayQr, type PayQr } from "@/lib/promptpay-qr";
import { maskPromptPayId } from "@/lib/promptpay";
import { BillView, type BillData } from "./BillView";
import { PortalView, type Portal } from "./PortalView";
import { LineLink } from "./LineLink";
import { lineConfigured } from "@/lib/line";

export const metadata: Metadata = { title: "My bill", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** Public page for a tenant (no account): bills of their own room only, pay-to accounts, attach a slip. */
export default async function BillPage({ params, searchParams }: PageProps<"/bill/[token]">) {
  const { token } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : sp.lang === "th" ? "th" : await getLang();
  const supabase = await createClient();
  const { data } = /^[A-Za-z0-9_-]{20,100}$/.test(token) ? await supabase.rpc("bill_open", { p_token: token }) : { data: { ok: false } };
  const raw = data as (BillData & { ok: boolean; promptpay?: { id: string; name: string } | null }) | null;
  // The full PromptPay number stays on the server: the page gets only the QR pictures, the masked number and the name.
  const { promptpay, ...bill } = raw ?? { ok: false, promptpay: null };
  const portal = raw?.ok ? ((await supabase.rpc("portal_open", { p_token: token })).data as (Portal & { ok: boolean }) | null) : null;
  const line = raw?.ok && lineConfigured() ? ((await supabase.rpc("line_status", { p_token: token })).data as { ok: boolean; linked: boolean } | null) : null;
  const qr: { name: string; masked: string; bills: Record<string, PayQr>; all: PayQr | null } | null = await (async () => {
    if (!raw?.ok || !promptpay) return null;
    const open = (raw.bills ?? []).filter((b) => (b.status === "issued" || b.status === "partial") && Number(b.balance) > 0);
    if (open.length === 0) return null;
    const bills: Record<string, PayQr> = {};
    for (const b of open) bills[b.id] = await promptPayQr(promptpay.id, Number(b.balance));
    const sum = Math.round(open.reduce((a, b) => a + Number(b.balance) * 100, 0)) / 100;
    return { name: promptpay.name, masked: maskPromptPayId(promptpay.id), bills, all: open.length > 1 ? await promptPayQr(promptpay.id, sum) : null };
  })().catch(() => null);
  return (
    <main className="mx-auto w-full max-w-xl flex-1 px-4 py-6">
      {bill.ok ? <>
        <BillView token={token} data={bill as BillData} qr={qr} initialLang={lang} />
        {portal?.ok && <PortalView token={token} data={portal} lang={lang} />}
        {line?.ok && <LineLink token={token} linked={line.linked} lang={lang} />}
      </> : (
        <div className="card space-y-2 text-center">
          <h1 className="text-xl font-semibold">ลิงก์นี้ใช้ไม่ได้ · This link can&apos;t be used</h1>
          <p className="text-sm text-mute">ลิงก์หมดอายุหรือถูกยกเลิก กรุณาขอลิงก์ใหม่จากเจ้าของหอ<br />The link has expired or was revoked. Please ask the owner for a new one.</p>
        </div>
      )}
    </main>
  );
}

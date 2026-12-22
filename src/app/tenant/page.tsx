import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { buildBillQr } from "@/lib/bill-qr";
import { fmtMoney } from "@/lib/booking";
import { ProductFooter } from "@/components/ProductFooter";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { BillView, type BillData } from "../bill/[token]/BillView";
import { PortalView, type Portal } from "../bill/[token]/PortalView";
import { tenantRepair, tenantSlip } from "./actions";

export const metadata: Metadata = { title: "My room", robots: { index: false, follow: false } };

type Home = {
  ok: boolean;
  bill: BillData & { promptpay?: { id: string; name: string } | null };
  portal: Portal;
  receipts: { id: string; number: string; issued_at: string; amount: number; kind: string }[];
};

/** A monthly tenant's own page: their bills, slips, receipts, contract and repairs. Nothing about other rooms. */
export default async function TenantPage() {
  const { supabase, properties, email } = await requireUser();
  if (properties.length) redirect("/");
  // Tenant self-service is switched off for this single property until the owner turns it on (data is kept).
  const { data: open } = await supabase.rpc("tenant_portal_open");
  if (open !== true) notFound();
  const { data } = await supabase.rpc("tenant_home");
  const home = data as Home | null;
  if (!home?.ok) redirect("/pending");
  const { t, lang } = await getT();
  const { promptpay, ...bill } = home.bill;
  const qr = await buildBillQr(promptpay, bill.bills).catch(() => null);
  const date = (v: string) => new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "medium", timeZone: "Asia/Bangkok" }).format(new Date(v));

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-4 px-4 py-6" data-tenant-home>
      <SiteBrand brand={await getBrand()} lang={lang} />
      <BillView submit={tenantSlip} data={bill} qr={qr} initialLang={lang} />
      <section className="card space-y-2" data-receipts>
        <h2 className="font-semibold">{t("ใบเสร็จรับเงิน", "Receipts")}</h2>
        {home.receipts.length === 0 ? <p className="text-sm text-mute">{t("ยังไม่มีใบเสร็จ", "No receipts yet")}</p> : (
          <ul className="divide-y divide-line">
            {home.receipts.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span><b>{r.number}</b> · {date(r.issued_at)}</span>
                <span className="flex items-center gap-3">{fmtMoney(r.amount)}
                  <Link href={`/receipt/${r.id}`} className="btn min-h-9 px-3">{t("เปิด / ดาวน์โหลด", "Open / download")}</Link></span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <PortalView repair={tenantRepair} data={home.portal} lang={lang} />
      <p className="text-center text-xs text-mute">{t("เข้าสู่ระบบด้วย", "Signed in as")} {email || "-"}</p>
      <form action="/auth/signout" method="post"><button className="btn w-full">{t("ออกจากระบบ", "Sign out")}</button></form>
      <ProductFooter className="text-center" lang={lang} />
    </main>
  );
}

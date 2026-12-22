import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { can } from "@/lib/perm";
import { monthName } from "@/lib/rent";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { promptPaySvg } from "@/lib/promptpay-qr";
import { InvoiceSheet, SIZES, pickSize, type Size, type Snap } from "../invoice/InvoiceSheet";

/** Whole-building print: every issued monthly bill of one month, one bill per page, in room order. Drafts and void bills are never printed. */
export default async function InvoicesDoc({ searchParams }: PageProps<"/doc/invoices">) {
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : "th";
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const size = pickSize(sp.size, "excel");
  const owingOnly = sp.only === "owing";
  const Z = SIZES[size];
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card m-4">{t("คุณไม่มีสิทธิ์ดูบิล", "You don't have permission to see bills")}</p>;
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : todayInBangkok().slice(0, 7);
  const [{ data: rows }, { data: pp }] = await Promise.all([
    supabase.from("invoices").select("id,status,snapshot,void_reason,voided_at,paid,total,leases(rooms(code))")
      .eq("property_id", prop.property_id).eq("kind", "monthly").eq("period_month", `${month}-01`).in("status", ["issued", "partial", "paid"]),
    supabase.from("properties").select("promptpay_id,promptpay_name,promptpay_confirmed_at,receipt_payee_name").eq("id", prop.property_id).single(),
  ]);
  const bal = (r: { total: number | string; paid: number | string }) => Math.round((Number(r.total) - Number(r.paid)) * 100) / 100;
  const all = (rows ?? [])
    .filter((r) => r.snapshot && (!owingOnly || bal(r) > 0))
    .map((r) => ({ ...r, room: (r.leases as unknown as { rooms: { code: string } | null } | null)?.rooms?.code ?? "?" }))
    .sort((a, b) => a.room.localeCompare(b.room, "th", { numeric: true }));
  // Pick rooms: ?r=101&r=102 prints just those; none picked = every room
  const picked = new Set((Array.isArray(sp.r) ? sp.r : typeof sp.r === "string" ? [sp.r] : []).map(String).filter((x) => x.length <= 20));
  const list = picked.size ? all.filter((r) => picked.has(r.room)) : all;
  const qrs = await Promise.all(list.map((r) =>
    (r.status === "issued" || r.status === "partial") && bal(r) > 0 && pp?.promptpay_id && pp.promptpay_confirmed_at
      ? promptPaySvg(pp.promptpay_id, bal(r)).catch(() => null) : Promise.resolve(null)));
  const q = (k: "lang" | "size" | "only", v: string) => {
    const p = new URLSearchParams({ month, lang, size, only: owingOnly ? "owing" : "all" });
    p.set(k, v);
    for (const x of picked) p.append("r", x);
    return `/doc/invoices?${p}`;
  };
  const tab = (on: boolean) => `btn min-h-9 px-3 text-xs ${on ? "border-sage bg-sage2 font-semibold text-sage-ink" : ""}`;

  return (
    <main className={`mx-auto w-full flex-1 p-4 print:p-0 ${Z.thermal ? "max-w-2xl" : `${Z.box} print:max-w-none`}`}>
      <style>{Z.page}</style>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/bills?month=${month}`} className="text-sm text-sage">← {t("กลับ", "Back")}</Link>
        <div className="ml-auto flex gap-2">
          <Link href={q("lang", lang === "en" ? "th" : "en")} className="btn">{lang === "en" ? "ภาษาไทย" : "English"}</Link>
          {list.length > 0 && <PrintButton label={t(`พิมพ์ทั้งหมด ${list.length} ใบ / PDF`, `Print all ${list.length} / PDF`)} />}
        </div>
        <h1 className="w-full text-xl font-semibold">{picked.size ? t(`พิมพ์บิล ${list.length} ห้อง`, `Print ${list.length} room(s)`) : t("พิมพ์บิลทั้งหอ", "Print all bills")} · {monthName(month, lang)}</h1>
        <nav className="flex w-full flex-wrap gap-2" aria-label={t("ขนาดกระดาษ", "Paper size")}>
          {(Object.keys(SIZES) as Size[]).map((k) => (
            <Link key={k} href={q("size", k)} aria-current={k === size ? "page" : undefined} className={tab(k === size)}>{lang === "en" ? SIZES[k].en : SIZES[k].th}</Link>
          ))}
        </nav>
        <nav className="flex w-full flex-wrap gap-2" aria-label={t("เลือกบิล", "Which bills")}>
          <Link href={q("only", "all")} aria-current={!owingOnly ? "page" : undefined} className={tab(!owingOnly)}>{t("ทุกใบที่ออกแล้ว", "All issued")}</Link>
          <Link href={q("only", "owing")} aria-current={owingOnly ? "page" : undefined} className={tab(owingOnly)}>{t("เฉพาะที่ยังค้างจ่าย", "Unpaid only")}</Link>
        </nav>
        {all.length > 1 && (
          <form method="get" className="w-full rounded-xl border border-line p-3" data-pick-rooms>
            <input type="hidden" name="month" value={month} /><input type="hidden" name="lang" value={lang} />
            <input type="hidden" name="size" value={size} /><input type="hidden" name="only" value={owingOnly ? "owing" : "all"} />
            <p className="mb-2 text-sm font-semibold">{t("เลือกห้องที่จะพิมพ์ (ไม่เลือก = ทุกห้อง)", "Choose rooms to print (none = all)")}</p>
            <div className="flex flex-wrap gap-2">
              {all.map((r) => (
                <label key={r.id} className="flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-2 text-sm">
                  <input type="checkbox" name="r" value={r.room} defaultChecked={picked.has(r.room)} className="size-5" />{r.room}
                </label>
              ))}
            </div>
            <div className="mt-2 flex gap-2">
              <button className="btn-primary min-h-10">{t("แสดงเฉพาะห้องที่เลือก", "Show chosen rooms")}</button>
              {picked.size > 0 && <Link href={`/doc/invoices?${new URLSearchParams({ month, lang, size, only: owingOnly ? "owing" : "all" })}`} className="btn min-h-10">{t("ทุกห้อง", "All rooms")}</Link>}
            </div>
          </form>
        )}
        <p className="w-full text-xs text-mute">{t("พิมพ์เฉพาะบิลที่ออกแล้ว (ไม่รวมบิลร่างและบิลที่ยกเลิก) ห้องละ 1 หน้า เรียงตามเลขห้อง",
          "Only issued bills (no drafts or void bills), one room per page, in room order.")}</p>
      </div>
      {list.length === 0 ? (
        <p className="card">{t("เดือนนี้ยังไม่มีบิลที่ออกแล้ว ออกบิลที่หน้า ออกบิลรายเดือน ก่อน", "No issued bills this month yet. Issue them on the Monthly bills page first.")}</p>
      ) : (
        <div className="space-y-6 print:space-y-0">
          {list.map((r, i) => (
            <div key={r.id} data-bill-room={r.room} className={i < list.length - 1 ? "break-after-page" : ""}>
              <InvoiceSheet inv={r} s={r.snapshot as Snap} qr={qrs[i]} ppName={pp?.promptpay_name} ppId={pp?.promptpay_confirmed_at ? pp.promptpay_id : null} payee={pp?.receipt_payee_name} size={size} lang={lang} />
            </div>
          ))}
        </div>
      )}
    </main>
  );
}

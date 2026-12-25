import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { can } from "@/lib/perm";
import { fmtMoney } from "@/lib/booking";
import { EXPENSE_CAT } from "@/lib/money";
import { appEnv } from "@/lib/env";
import { monthName, shiftMonth } from "@/lib/rent";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { incomeMonths } from "@/lib/income-docs";

const r2 = (n: number) => Math.round(n * 100) / 100;

function Row({ label, v, bold, neg }: { label: string; v: number; bold?: boolean; neg?: boolean }) {
  return <tr className={`border-b border-[#eee] ${bold ? "font-semibold" : ""}`}><td className="py-1.5">{label}</td><td className="text-right">{neg && v ? "-" : ""}{fmtMoney(v)}</td></tr>;
}

/** One-page monthly profit and loss (P&L) to print or save as PDF. Figures from HostFlow only; deposits are not income. */
export default async function Pnl({ searchParams }: PageProps<"/doc/pnl">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card m-4">ไม่มีสิทธิ์ดูข้อมูลการเงิน</p>;
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) && sp.month <= today.slice(0, 7) ? sp.month : today.slice(0, 7);
  const m0 = `${month}-01`, m1 = `${shiftMonth(month, 1)}-01`;
  const last = new Date(Date.parse(`${m1}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const [rows, { data: tx }, { data: p }] = await Promise.all([
    incomeMonths(supabase, prop.property_id, m0, last, prop.role === "owner"),
    supabase.from("transactions").select("category,amount").eq("property_id", prop.property_id).eq("type", "expense")
      .is("voided_at", null).gte("occurred_on", m0).lt("occurred_on", m1),
    supabase.from("properties").select("name,address").eq("id", prop.property_id).single(),
  ]);
  const r = rows[0] ?? { monthly: 0, legacy: 0, airbnb: 0, airbnbFee: 0, direct: 0, other: 0, refunds: 0, expenses: 0, total: 0 };
  const income: [string, number][] = [
    ["ค่าเช่ารายเดือน (รับจริง)", r.monthly],
    ...(r.legacy ? [["บิลเก่า Excel (ยืนยันชำระ)", r.legacy] as [string, number]] : []),
    ["Airbnb (ก่อนหักค่าธรรมเนียม)", r.airbnb],
    ["จองตรง (รับจริง)", r.direct],
    ["รายได้อื่น", r.other],
  ];
  const byCat = new Map<string, number>();
  for (const x of tx ?? []) byCat.set(x.category, (byCat.get(x.category) ?? 0) + Number(x.amount));
  const expenses: [string, number][] = [
    ...(r.airbnbFee ? [["ค่าธรรมเนียม Airbnb", r.airbnbFee] as [string, number]] : []),
    ...(r.refunds ? [["คืนเงินลูกค้า", r.refunds] as [string, number]] : []),
    ...[...byCat.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [EXPENSE_CAT[k]?.[0] ?? k, v] as [string, number]),
  ];
  const inc = r2(income.reduce((a, x) => a + x[1], 0));
  const exp = r2(expenses.reduce((a, x) => a + x[1], 0));
  const net = r2(inc - exp);
  const asOf = new Intl.DateTimeFormat("th-TH", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${today}T00:00:00Z`));

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-4 print:max-w-none print:p-0">
      <style>{"@page { size: A4; margin: 14mm; }"}</style>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/money?month=${month}`} className="text-sm text-sage">← กลับ</Link>
        <nav className="flex items-center gap-1" aria-label="เลือกเดือน">
          <Link href={`/doc/pnl?month=${shiftMonth(month, -1)}`} className="btn min-h-9 px-3 text-xs" aria-label="เดือนก่อน">‹</Link>
          <span className="px-2 text-sm font-semibold">{monthName(month, "th")}</span>
          {month < today.slice(0, 7) && <Link href={`/doc/pnl?month=${shiftMonth(month, 1)}`} className="btn min-h-9 px-3 text-xs" aria-label="เดือนถัดไป">›</Link>}
        </nav>
        <div className="ml-auto"><PrintButton label="พิมพ์ / บันทึกเป็น PDF" /></div>
      </div>
      <article className="paper relative overflow-hidden rounded-xl bg-white p-6 text-sm text-[#222] shadow-sm print:rounded-none print:p-0 print:shadow-none">
        {appEnv === "demo" && <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center"><span className="-rotate-12 text-5xl font-bold text-red-600/20">ตัวอย่าง (ทดลอง)</span></div>}
        <header className="border-b border-[#ddd] pb-3">
          <h1 className="text-lg font-semibold">สรุปกำไรขาดทุน (P&amp;L) เดือน{monthName(month, "th")}</h1>
          <div>{p?.name}{p?.address ? ` · ${p.address}` : ""}</div>
          <div className="text-[#666]">ข้อมูล ณ วันที่ {asOf}{month === today.slice(0, 7) ? " (เดือนยังไม่จบ ตัวเลขยังเปลี่ยนได้)" : ""}</div>
        </header>
        <table className="mt-3 w-full">
          <tbody>
            <tr><td colSpan={2} className="pt-2 font-semibold text-[#1e7a4c]">รายรับ</td></tr>
            {income.map(([k, v]) => <Row key={k} label={k} v={v} />)}
            <Row label="รวมรายรับ" v={inc} bold />
            <tr><td colSpan={2} className="pt-4 font-semibold text-[#b42318]">รายจ่าย</td></tr>
            {expenses.length === 0 && <tr><td colSpan={2} className="py-1.5 text-[#888]">ยังไม่มีรายจ่ายที่บันทึกในเดือนนี้</td></tr>}
            {expenses.map(([k, v]) => <Row key={k} label={k} v={v} neg />)}
            <Row label="รวมรายจ่าย" v={exp} bold neg />
          </tbody>
          <tfoot>
            <tr className="text-base font-semibold"><td className="pt-4">กำไรสุทธิ</td><td className={`pt-4 text-right ${net < 0 ? "text-[#b42318]" : "text-[#1e7a4c]"}`} data-pnl-net>{fmtMoney(net)}</td></tr>
          </tfoot>
        </table>
        <section className="mt-6 space-y-1 text-xs text-[#555]">
          <div className="font-semibold text-[#222]">หมายเหตุ</div>
          <p>1. ไม่รวมเงินประกันของผู้เช่า (ต้องคืน ไม่ใช่รายได้)</p>
          <p>2. ค่าเช่ารายเดือนและจองตรงนับตามวันที่ได้รับเงินจริง · Airbnb นับตามคืนที่เข้าพักในเดือนนี้ ก่อนหักค่าธรรมเนียม แล้วแสดงค่าธรรมเนียมในรายจ่าย</p>
          <p>3. รายจ่ายนับเฉพาะที่บันทึกในระบบ และไม่ถูกยกเลิก · ของเข้าสต๊อกถูกลงเป็นค่าใช้จ่ายตอนรับของ</p>
        </section>
      </article>
    </main>
  );
}

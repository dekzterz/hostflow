import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { fmtMoney } from "@/lib/booking";
import { bahtText } from "@/lib/money";
import { appEnv } from "@/lib/env";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { incomeMonths, sumBy } from "@/lib/income-docs";

/** Yearly income summary for the owner's own tax return. Figures only: it never works out the tax. Owner only. */
export default async function TaxSummary({ searchParams }: PageProps<"/doc/tax-summary">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card m-4">เฉพาะเจ้าของเท่านั้น</p>;
  const thisYear = Number(todayInBangkok().slice(0, 4));
  const year = typeof sp.year === "string" && /^\d{4}$/.test(sp.year) && Number(sp.year) >= 2000 && Number(sp.year) <= thisYear ? Number(sp.year) : thisYear;
  const [rows, { data: p }] = await Promise.all([
    incomeMonths(supabase, prop.property_id, `${year}-01-01`, `${year}-12-31`, true),
    supabase.from("properties").select("name,legal_name,address,tax_id").eq("id", prop.property_id).single(),
  ]);
  const total = sumBy(rows, "total");
  const mn = (m: string) => new Intl.DateTimeFormat("th-TH", { month: "short", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
  const today = todayInBangkok();
  const asOf = new Intl.DateTimeFormat("th-TH", { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${today}T00:00:00Z`));
  const partial = year === thisYear;

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-4 print:max-w-none print:p-0">
      <style>{"@page { size: A4; margin: 12mm; }"}</style>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href="/report" className="text-sm text-sage">← กลับ</Link>
        <nav className="flex gap-1" aria-label="เลือกปี">
          {[thisYear - 1, thisYear].map((y) => (
            <Link key={y} href={`/doc/tax-summary?year=${y}`} aria-current={y === year ? "page" : undefined}
              className={`btn min-h-9 px-3 text-xs ${y === year ? "border-sage bg-sage2 font-semibold text-sage-ink" : ""}`}>ปี {y + 543}</Link>
          ))}
        </nav>
        <div className="ml-auto"><PrintButton label="พิมพ์ / บันทึกเป็น PDF" /></div>
      </div>
      <article className="paper relative overflow-hidden rounded-xl bg-white p-6 text-sm text-[#222] shadow-sm print:rounded-none print:p-0 print:shadow-none">
        {appEnv === "demo" && <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center"><span className="-rotate-12 text-5xl font-bold text-red-600/20">ตัวอย่าง (ทดลอง)</span></div>}
        <header className="border-b border-[#ddd] pb-3">
          <h1 className="text-lg font-semibold">สรุปรายได้จากการให้เช่าที่พัก ประจำปี {year + 543}</h1>
          <div>ผู้ให้เช่า: {p?.legal_name ?? "-"} (บุคคลธรรมดา)</div>
          <div>ที่พัก: {p?.name}{p?.address ? ` · ${p.address}` : ""}</div>
          {p?.tax_id && <div>เลขประจำตัวผู้เสียภาษี: {p.tax_id}</div>}
          <div className="text-[#666]">ข้อมูล ณ วันที่ {asOf}{partial ? " (ปียังไม่จบ ตัวเลขยังเปลี่ยนได้)" : ""} · ไม่ได้จดทะเบียนภาษีมูลค่าเพิ่ม</div>
        </header>
        <table className="mt-3 w-full text-right text-xs">
          <thead><tr className="border-b border-[#ddd] text-[#555]">
            <th className="py-1.5 text-left">เดือน</th><th>ค่าเช่ารายเดือน (รับจริง)</th><th>บิลเก่า Excel (ยืนยันชำระ)</th><th>Airbnb (ก่อนหักค่าธรรมเนียม)</th><th>จองตรง (รับจริง)</th><th>อื่น ๆ</th><th>คืนเงิน</th><th>รวม</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.month} className="border-b border-[#eee]" data-tax-month={r.month}>
                <td className="py-1.5 text-left">{mn(r.month)}</td><td>{fmtMoney(r.monthly)}</td><td>{fmtMoney(r.legacy)}</td><td>{fmtMoney(r.airbnb)}</td>
                <td>{fmtMoney(r.direct)}</td><td>{fmtMoney(r.other)}</td><td>{r.refunds ? `-${fmtMoney(r.refunds)}` : "0.00"}</td><td className="font-semibold">{fmtMoney(r.total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="font-semibold">
            <td className="py-2 text-left">รวมทั้งปี</td><td>{fmtMoney(sumBy(rows, "monthly"))}</td><td>{fmtMoney(sumBy(rows, "legacy"))}</td><td>{fmtMoney(sumBy(rows, "airbnb"))}</td>
            <td>{fmtMoney(sumBy(rows, "direct"))}</td><td>{fmtMoney(sumBy(rows, "other"))}</td><td>-{fmtMoney(sumBy(rows, "refunds"))}</td><td data-tax-total>{fmtMoney(total)}</td>
          </tr></tfoot>
        </table>
        <p className="mt-1 text-right">({bahtText(total)})</p>
        <section className="mt-4 space-y-1 rounded-lg bg-[#f6f6f2] p-3 text-xs">
          <div className="font-semibold">ข้อมูลประกอบ (ไม่ได้หักออกจากยอดรวมข้างบน)</div>
          <div>ค่าธรรมเนียม Airbnb ทั้งปี: ฿{fmtMoney(sumBy(rows, "airbnbFee"))} · Airbnb หลังหักค่าธรรมเนียม: ฿{fmtMoney(sumBy(rows, "airbnb") - sumBy(rows, "airbnbFee"))}</div>
          <div>ค่าใช้จ่ายที่บันทึกในระบบทั้งปี: ฿{fmtMoney(sumBy(rows, "expenses"))}</div>
        </section>
        <section className="mt-4 space-y-1 text-xs text-[#555]">
          <div className="font-semibold text-[#222]">หมายเหตุ</div>
          <p>1. เอกสารนี้สรุปตัวเลขจากข้อมูลในระบบเท่านั้น ไม่ได้คำนวณภาษีที่ต้องชำระ การจัดประเภทเงินได้ (เช่น ค่าเช่ารายเดือนกับห้องพักรายวัน) และการหักค่าใช้จ่าย ควรให้นักบัญชีหรือกรมสรรพากรยืนยัน</p>
          <p>2. ไม่รวมเงินประกันของผู้เช่า (เป็นเงินที่ต้องคืน ไม่ใช่รายได้)</p>
          <p>3. ค่าเช่ารายเดือนและจองตรงนับตามวันที่ได้รับเงินจริง · Airbnb นับตามคืนที่เข้าพักในปีนั้น ใช้ราคาก่อนหักค่าธรรมเนียม</p>
          <p>4. บิลเก่าจาก Excel นับเฉพาะรายการที่เจ้าของยืนยันว่าชำระแล้ว รายการที่ยังไม่ยืนยันไม่นับ</p>
        </section>
      </article>
    </main>
  );
}

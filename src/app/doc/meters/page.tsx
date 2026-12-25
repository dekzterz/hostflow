import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { cycleMonth, pickMonth } from "@/lib/cycle";
import { meterSummary } from "@/lib/meter-summary";
import { monthName, shiftMonth } from "@/lib/rent";

/** One-page meter summary for a bill month, to print or save as PDF (e.g. for someone who keeps their own Excel). */
export default async function MeterSheet({ searchParams }: PageProps<"/doc/meters">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  const cycle = await cycleMonth(supabase, prop.property_id, todayInBangkok());
  const month = pickMonth(sp.month, cycle, cycle);
  const [lines, { data: p }] = await Promise.all([
    meterSummary(supabase, prop.property_id, month),
    supabase.from("properties").select("name").eq("id", prop.property_id).single(),
  ]);
  const total = lines.filter((l) => !l.noBill && l.units !== null).reduce((s, l) => s + (l.units as number), 0);
  const f = (n: number | null) => (n === null ? "–" : String(n));
  const read = new Intl.DateTimeFormat("th-TH", { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${shiftMonth(month, -1)}-01T00:00:00Z`));

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-4 print:max-w-none print:p-0">
      <style>{"@page { size: A4; margin: 12mm; }"}</style>
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/meters?month=${month}`} className="text-sm text-sage">← กลับ</Link>
        <a href={`/monthly/meters/export?month=${month}`} className="btn ml-auto min-h-9 px-3 text-sm">ดาวน์โหลด Excel</a>
        <PrintButton label="พิมพ์ / บันทึกเป็น PDF" />
      </div>
      <article className="paper rounded-xl bg-white p-6 text-sm text-[#222] shadow-sm print:rounded-none print:p-0 print:shadow-none" data-meter-sheet={month}>
        <h1 className="text-lg font-semibold">เลขมิเตอร์ไฟฟ้า บิลเดือน{monthName(month, "th")}</h1>
        <div className="text-[#555]">{p?.name} · จดวันที่ 24 {read}</div>
        <table className="mt-3 w-full border-collapse text-center tabular-nums">
          <thead><tr className="bg-[#e3ece3]">
            {["ห้อง", "ค่าไฟ (1) ครั้งก่อน", "ค่าไฟ (2) ครั้งนี้", "ใช้ไป (หน่วย)"].map((h) => <th key={h} className="border border-[#bbb] px-2 py-1.5">{h}</th>)}
          </tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.code} data-sheet-room={l.code}>
                <td className="border border-[#bbb] px-2 py-1 text-left">{l.code}{l.noBill && <span className="text-xs text-[#777]"> (ไม่ออกบิล)</span>}</td>
                <td className="border border-[#bbb] px-2 py-1">{l.prev === null ? "ยังไม่มี" : f(l.prev)}</td>
                <td className="border border-[#bbb] px-2 py-1">{l.cur === null ? "ยังไม่จด" : f(l.cur)}</td>
                <td className="border border-[#bbb] px-2 py-1">{l.units === null ? "ยังไม่ทราบ" : f(l.units)}</td>
              </tr>
            ))}
            <tr className="font-semibold"><td className="border border-[#bbb] px-2 py-1 text-left" colSpan={3}>รวม (ห้องที่ออกบิล)</td>
              <td className="border border-[#bbb] px-2 py-1" data-sheet-total>{Math.round(total * 100) / 100}</td></tr>
          </tbody>
        </table>
      </article>
    </main>
  );
}

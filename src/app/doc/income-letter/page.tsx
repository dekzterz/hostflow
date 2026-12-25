import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { fmtMoney } from "@/lib/booking";
import { bahtText } from "@/lib/money";
import { appEnv } from "@/lib/env";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";
import { incomeMonths, sumBy } from "@/lib/income-docs";

/** Owner's own letter certifying rental income over the last 6 or 12 full months, for a bank. Owner only; the owner signs it. */
export default async function IncomeLetter({ searchParams }: PageProps<"/doc/income-letter">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card m-4">เฉพาะเจ้าของเท่านั้น</p>;
  const n = sp.months === "12" ? 12 : 6;
  const to = typeof sp.to === "string" ? sp.to.replace(/[^\p{L}\p{N} .,()&-]/gu, "").slice(0, 80) : "";
  const today = todayInBangkok();
  const [y, m] = today.split("-").map(Number);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const end = iso(new Date(Date.UTC(y, m - 1, 0)));            // last day of last month
  const start = iso(new Date(Date.UTC(y, m - 1 - n, 1)));       // first day, n full months back
  const [rows, { data: p }] = await Promise.all([
    incomeMonths(supabase, prop.property_id, start, end, true),
    supabase.from("properties").select("name,legal_name,address,tax_id").eq("id", prop.property_id).single(),
  ]);
  const total = sumBy(rows, "total");
  const avg = Math.round((total / n) * 100) / 100;
  const th = (v: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("th-TH", { ...o, timeZone: "UTC" }).format(new Date(`${v}T00:00:00Z`));
  const q = (k: string, v: string) => { const s = new URLSearchParams({ months: String(n), to }); s.set(k, v); return `/doc/income-letter?${s}`; };

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 p-4 print:max-w-none print:p-0">
      <style>{"@page { size: A4; margin: 18mm; }"}</style>
      <div className="mb-4 space-y-2 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/report" className="text-sm text-sage">← กลับ</Link>
          {[6, 12].map((k) => (
            <Link key={k} href={q("months", String(k))} aria-current={k === n ? "page" : undefined}
              className={`btn min-h-9 px-3 text-xs ${k === n ? "border-sage bg-sage2 font-semibold text-sage-ink" : ""}`}>ย้อนหลัง {k} เดือน</Link>
          ))}
          <div className="ml-auto"><PrintButton label="พิมพ์ / บันทึกเป็น PDF" /></div>
        </div>
        <form method="get" className="flex items-center gap-2 text-sm">
          <input type="hidden" name="months" value={n} />
          <label htmlFor="to" className="shrink-0 text-mute">ยื่นต่อ</label>
          <input id="to" name="to" defaultValue={to} maxLength={80} className="field min-h-9" placeholder="เช่น ชื่อธนาคาร สาขา (ไม่ใส่ก็ได้)" />
          <button className="btn min-h-9">ใส่</button>
        </form>
      </div>
      <article className="paper relative overflow-hidden rounded-xl bg-white p-8 text-sm leading-relaxed text-[#222] shadow-sm print:rounded-none print:p-0 print:shadow-none">
        {appEnv === "demo" && <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center"><span className="-rotate-12 text-5xl font-bold text-red-600/20">ตัวอย่าง (ทดลอง)</span></div>}
        <p className="text-right">วันที่ {th(today, { dateStyle: "long" })}</p>
        <h1 className="my-4 text-center text-lg font-semibold">หนังสือรับรองรายได้</h1>
        {to && <p>เรียน {to}</p>}
        <p className="mt-3 indent-8">
          ข้าพเจ้า {p?.legal_name ?? "…………………………"} เป็นเจ้าของและผู้ให้เช่าที่พัก {p?.name}{p?.address ? ` ตั้งอยู่ที่ ${p.address}` : ""} ขอรับรองว่า
          ในช่วง {n} เดือน ตั้งแต่ {th(start, { month: "long", year: "numeric" })} ถึง {th(end, { month: "long", year: "numeric" })} ข้าพเจ้ามีรายได้จากการให้เช่าห้องพัก
          รวมทั้งสิ้น <b data-letter-total>{fmtMoney(total)}</b> บาท ({bahtText(total)}) เฉลี่ยเดือนละ <b>{fmtMoney(avg)}</b> บาท ({bahtText(avg)}) ตามรายละเอียดดังนี้
        </p>
        <table className="mx-auto mt-3 w-full max-w-md text-right">
          <thead><tr className="border-b border-[#ddd]"><th className="py-1 text-left">เดือน</th><th>รายได้ (บาท)</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.month} className="border-b border-[#eee]"><td className="py-1 text-left">{th(`${r.month}-01`, { month: "long", year: "numeric" })}</td><td>{fmtMoney(r.total)}</td></tr>)}</tbody>
          <tfoot><tr className="font-semibold"><td className="py-1 text-left">รวม</td><td>{fmtMoney(total)}</td></tr></tfoot>
        </table>
        <p className="mt-4 indent-8">รายได้ข้างต้นรวมค่าเช่าห้องรายเดือนที่ได้รับจริง และค่าที่พักรายวัน (รวม Airbnb ก่อนหักค่าธรรมเนียม) ไม่รวมเงินประกันของผู้เช่า ข้าพเจ้าขอรับรองว่าข้อความข้างต้นเป็นความจริงทุกประการ</p>
        <div className="mt-16 ml-auto w-64 space-y-1 text-center">
          <div>ลงชื่อ ......................................................</div>
          <div>({p?.legal_name ?? "......................................................"})</div>
          <div>เจ้าของที่พัก / ผู้ให้เช่า</div>
        </div>
        <p className="mt-10 text-xs text-[#888] print:hidden">ตัวเลขมาจากข้อมูลในระบบ บิลเก่าจาก Excel นับเฉพาะที่ยืนยันว่าชำระแล้ว ตรวจตัวเลขก่อนลงชื่อทุกครั้ง</p>
      </article>
    </main>
  );
}

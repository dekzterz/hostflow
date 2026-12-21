import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { monthName, shiftMonth } from "@/lib/rent";
import { saveReadingsAction } from "../actions";
import { can } from "@/lib/perm";
import { MeterGrid, type GridRow } from "./MeterGrid";
import { cycleMonth, pickMonth } from "@/lib/cycle";

type Reading = { meter_id: string; period_month: string; read_type: string; reading: number };

/** Walk-round screen: one row per room, type the meter numbers, save once. Housekeeping can use it too. */
export default async function Meters({ searchParams }: PageProps<"/monthly/meters">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const cycle = await cycleMonth(supabase, prop.property_id, today);
  const month = pickMonth(sp.month, cycle, cycle);
  const m0 = `${month}-01`;
  const money = can(prop, "finance_view");
  const [{ data: rooms }, { data: meters }, { data: readings }, { data: leases }, { data: pr }] = await Promise.all([
    supabase.from("rooms").select("id,code,electric_unit_price").eq("property_id", prop.property_id).in("rental_mode", ["monthly", "flex"]).eq("status", "active").order("code"),
    supabase.from("meters").select("id,room_id,kind").eq("property_id", prop.property_id).eq("active", true),
    supabase.from("meter_readings_current").select("meter_id,period_month,read_type,reading").eq("property_id", prop.property_id)
      .gte("period_month", `${shiftMonth(month, -3)}-01`).lte("period_month", m0),
    money ? supabase.from("leases").select("room_id,electric_unit_price").eq("property_id", prop.property_id).in("status", ["active", "notice"])
      : Promise.resolve({ data: [] as { room_id: string; electric_unit_price: number | null }[] }),
    money ? supabase.from("properties").select("electric_unit_price").eq("id", prop.property_id).single() : Promise.resolve({ data: null }),
  ]);
  const meterOf = new Map((meters ?? []).map((m) => [`${m.room_id}:${m.kind}`, m.id]));
  const rs = (readings ?? []) as Reading[];
  const cur = (mid?: string) => rs.find((r) => r.meter_id === mid && r.period_month === m0 && r.read_type === "regular")?.reading;
  const prev = (mid?: string) => rs.filter((r) => r.meter_id === mid && (r.period_month < m0 || (r.period_month === m0 && r.read_type === "move_in")))
    .sort((a, b) => (a.period_month + a.read_type < b.period_month + b.read_type ? 1 : -1))[0]?.reading;
  const leasePrice = new Map((leases ?? []).map((l) => [l.room_id, l.electric_unit_price]));
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const gridRows: GridRow[] = (rooms ?? []).map((r) => {
    const side = (k: "electric" | "water") => {
      const mid = meterOf.get(`${r.id}:${k}`);
      return { prev: num(prev(mid)), cur: num(cur(mid)), has: true };
    };
    const price = money ? num(leasePrice.get(r.id) ?? r.electric_unit_price ?? (pr as { electric_unit_price: number | null } | null)?.electric_unit_price) : null;
    return { id: r.id, code: r.code, electric: side("electric"), water: side("water"), price };
  });

  return (
    <form action={saveReadingsAction} className="mx-auto w-full max-w-5xl space-y-4">
      <Link href="/monthly/rent" className="text-sm text-sage">← {t("จัดการค่าเช่าประจำเดือน", "Monthly rent")}</Link>
      <h1 className="text-2xl font-semibold">{t("จดมิเตอร์", "Meter readings")}</h1>
      <Link href={`/monthly/meters/round?month=${month}`} className="block rounded-xl bg-sage2 p-3 text-sm"><Icon name="camera" className="inline size-[1.1em] align-[-0.15em]" /> {t("จดทีละห้องบนมือถือ (ถ่ายรูป เตือนค่าผิดปกติ เปลี่ยนมิเตอร์) ›", "Room-by-room on the phone (photo, warnings, meter replacement) ›")}</Link>
      <Notice sp={sp} lang={lang} />
      <nav className="flex items-center justify-between rounded-xl bg-soft p-1">
        <Link href={`/monthly/meters?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{monthName(month, lang)}</span>
        {month < cycle ? <Link href={`/monthly/meters?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link> : <span className="size-11" />}
      </nav>
      <input type="hidden" name="month" value={month} />
      <MeterGrid rows={gridRows} lang={lang} />
      <p className="text-xs text-mute">{t("เลขเดิมจะไม่ถูกลบ การแก้ไขจะเก็บประวัติพร้อมเหตุผล ถ้าเลขน้อยกว่าเดือนก่อน (เปลี่ยนมิเตอร์) ให้ใส่เหตุผล", "Old numbers are never deleted. Changes keep history with a reason. If lower than last month (new meter), give a reason.")}</p>
      <button className="btn-primary w-full">{t("บันทึกเลขมิเตอร์", "Save readings")}</button>
    </form>
  );
}

import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { monthName, shiftMonth } from "@/lib/rent";
import { normalizeRound } from "@/lib/meter";
import { MeterSheet } from "./MeterSheet";
import { cycleMonth, pickMonth } from "@/lib/cycle";

/** Desktop / tablet sheet: type every room's electric number in one table, with the same checks as the phone screen. */
export default async function MeterSheetPage({ searchParams }: PageProps<"/monthly/meters/sheet">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const cycle = await cycleMonth(supabase, prop.property_id, today);
  const month = pickMonth(sp.month, cycle, cycle);
  const { data, error } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" });
  if (error || !data) return <p className="err">{error?.message ?? "error"}</p>;
  const r = normalizeRound(data as Record<string, unknown>);

  return (
    <div className="space-y-4">
      <Link href={`/monthly/meters/round?month=${month}`} className="text-sm text-sage">← {t("จดมิเตอร์ไฟทั้งอาคาร", "Electric meter round")}</Link>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{t("จดมิเตอร์แบบตาราง", "Meter sheet")}</h1>
          <p className="text-sm text-mute">{t("พิมพ์เลขแล้วกด Enter เพื่อไปห้องถัดไป ระบบคิดหน่วยและเตือนค่าผิดปกติให้ทันที", "Type a number and press Enter for the next room. Units and warnings show as you type.")}</p>
        </div>
        <nav className="flex items-center gap-1 rounded-xl bg-soft p-1">
          <Link href={`/monthly/meters/sheet?month=${shiftMonth(month, -1)}`} className="grid size-10 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
          <span className="px-2 font-semibold">{monthName(month, lang)}</span>
          {month < cycle ? <Link href={`/monthly/meters/sheet?month=${shiftMonth(month, 1)}`} className="grid size-10 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link> : <span className="size-10" />}
        </nav>
      </div>
      <MeterSheet key={month} month={month} lang={lang} rooms={r.rooms.map((x) => ({
        room_id: x.room_id, code: x.code, mode: x.mode, required: x.required, state: x.state, prev: x.prev, avg3: x.avg3,
        reading: x.reading, replaced: !!x.replaced,
      }))} aiOn={Boolean(process.env.ANTHROPIC_API_KEY) && (prop.role === "owner" || prop.role === "admin")} limits={{ high_factor: r.high_factor, low_factor: r.low_factor, max_units: r.max_units }} />
    </div>
  );
}

import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { monthName, shiftMonth } from "@/lib/rent";
import { normalizeRound } from "@/lib/meter";
import { MeterSheet } from "./MeterSheet";
import { cycleMonth, pickMonth } from "@/lib/cycle";
import { can } from "@/lib/perm";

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
  const fin = can(prop, "finance_view");
  // Extra columns for the sheet: room type, current tenant, and the electric price.
  // Daily (Airbnb) and storage rooms get no monthly bill: their electricity is shown as an internal running cost.
  const [roomsQ, typesQ, propQ, leasesQ] = await Promise.all([
    supabase.from("rooms").select("id,room_type_id,electric_unit_price").eq("property_id", prop.property_id),
    supabase.from("room_types").select("id,name").eq("property_id", prop.property_id),
    fin ? supabase.from("properties").select("electric_unit_price").eq("id", prop.property_id).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("leases").select("room_id,lease_occupants(is_primary,guests(full_name))").eq("property_id", prop.property_id).eq("status", "active"),
  ]);
  const typeName = new Map((typesQ.data ?? []).map((x) => [x.id as string, x.name as string]));
  const roomInfo = new Map((roomsQ.data ?? []).map((x) => [x.id as string, x]));
  const propPrice = (propQ.data as { electric_unit_price: number | null } | null)?.electric_unit_price ?? null;
  const tenant = new Map<string, string>();
  for (const l of (leasesQ.data ?? []) as unknown as { room_id: string; lease_occupants: { is_primary: boolean; guests: { full_name: string } | null }[] }[]) {
    const occ = [...(l.lease_occupants ?? [])].sort((a, b) => Number(b.is_primary) - Number(a.is_primary));
    const name = occ[0]?.guests?.full_name;
    if (name && !tenant.has(l.room_id)) tenant.set(l.room_id, occ.length > 1 ? `${name} +${occ.length - 1}` : name);
  }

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
        type: typeName.get(String(roomInfo.get(x.room_id)?.room_type_id ?? "")) ?? null,
        tenant: tenant.get(x.room_id) ?? null,
        billable: x.billable,
        price: !fin ? null : x.billable ? x.price : (roomInfo.get(x.room_id)?.electric_unit_price ?? propPrice),
      }))} aiOn={Boolean(process.env.ANTHROPIC_API_KEY) && (prop.role === "owner" || prop.role === "admin")} limits={{ high_factor: r.high_factor, low_factor: r.low_factor, max_units: r.max_units }} />
    </div>
  );
}

import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { normalizeRound } from "@/lib/meter";
import { FILTERS, boardRoom, type BoardInput, type Filter } from "@/lib/rooms-board";
import { RoomsBoard } from "@/components/RoomsBoard";
import { cycleMonth } from "@/lib/cycle";

type Lease = {
  id: string; room_id: string; status: string; end_date: string | null;
  lease_occupants: { is_primary: boolean; guests: { full_name: string } | null }[];
};
type Stay = { room_code: string; check_in_date: string; check_out_date: string; guests_count: number; status: string };

/** Room overview: every room on one screen, in cards, by floor or as a table. Reads only; every button opens an existing page. */
export default async function Rooms({ searchParams }: PageProps<"/rooms">) {
  const sp = await searchParams;
  const start: Filter = (FILTERS as readonly string[]).includes(String(sp.f)) ? (sp.f as Filter) : "all";
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const cycle = await cycleMonth(supabase, prop.property_id, today);
  const names = can(prop, "guests");
  const money = can(prop, "finance_view");

  const [{ data: rooms, error }, { data: leases }, { data: bal }, { data: slips }, { data: rd }, { data: board }] = await Promise.all([
    supabase.from("rooms").select("id,code,floor,rental_mode,status").eq("property_id", prop.property_id).order("code"),
    names || money
      ? supabase.from("leases").select("id,room_id,status,end_date,lease_occupants(is_primary,guests(full_name))")
          .eq("property_id", prop.property_id).in("status", ["active", "notice"])
      : Promise.resolve({ data: [] as Lease[] }),
    money ? supabase.from("invoice_balances").select("lease_id,balance,overdue").eq("property_id", prop.property_id).in("status", ["issued", "partial"]).not("lease_id", "is", null)
      : Promise.resolve({ data: [] as { lease_id: string; balance: number; overdue: boolean }[] }),
    money ? supabase.from("payment_slips").select("lease_id").eq("property_id", prop.property_id).eq("status", "pending")
      : Promise.resolve({ data: [] as { lease_id: string | null }[] }),
    supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${cycle}-01`, p_kind: "electric" }),
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: today, p_to: today }),
  ]);
  if (error) return <p className="err">{error.message}</p>;

  const leaseBy = new Map(((leases ?? []) as unknown as Lease[]).map((l) => [l.room_id, l]));
  const owed = new Map<string, { sum: number; late: boolean }>();
  for (const b of bal ?? []) {
    const o = owed.get(b.lease_id) ?? { sum: 0, late: false };
    owed.set(b.lease_id, { sum: o.sum + Number(b.balance), late: o.late || !!b.overdue });
  }
  const slipBy = new Map<string, number>();
  for (const s of slips ?? []) if (s.lease_id) slipBy.set(s.lease_id, (slipBy.get(s.lease_id) ?? 0) + 1);
  const round = rd ? normalizeRound(rd as Record<string, unknown>) : null;
  const meterBy = new Map((round?.rooms ?? []).map((m) => [m.room_id, m]));
  const stays = (board ?? []) as Stay[];

  const input: BoardInput[] = (rooms ?? []).map((r) => {
    const l = leaseBy.get(r.id);
    const primary = l?.lease_occupants.find((o) => o.is_primary) ?? l?.lease_occupants[0];
    const m = meterBy.get(r.id);
    return {
      id: r.id, code: r.code, floor: r.floor, rental_mode: r.rental_mode, status: r.status,
      lease: l ? { id: l.id, status: l.status, tenant: names ? primary?.guests?.full_name ?? null : null, end_date: l.end_date } : null,
      owed: l ? owed.get(l.id) ?? null : null,
      slipsPending: l ? slipBy.get(l.id) ?? 0 : 0,
      meter: m ? { required: m.required, state: m.state, units: m.units } : null,
      stays: stays.filter((s) => s.room_code === r.code),
    };
  });
  const list = input.map((r) => boardRoom(r, today));

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">{t("ผังห้อง", "Room overview")}</h1>
        <p className="text-sm text-mute">{t("ทุกห้องในหน้าเดียว แตะห้องเพื่อดูปุ่มลัด", "Every room on one screen. Tap a room for shortcuts.")}</p>
      </div>
      <RoomsBoard key={start} start={start} rooms={list} lang={lang} today={today} month={cycle} money={money}
        perms={{ guests: names, money, bookings: can(prop, "bookings"), tm30: can(prop, "tm30"), settings: can(prop, "settings") }} />
    </div>
  );
}

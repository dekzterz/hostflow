import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtMoney } from "@/lib/booking";
import { DEPOSIT_KIND, LEASE_STATUS, pick } from "@/lib/rent";

/** All deposits held, per tenant. A deposit is money owed back to the tenant, never income. */
export default async function Deposits() {
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลการเงิน", "You don't have permission to see money")}</p>;
  const [{ data: bal }, { data: leases }] = await Promise.all([
    supabase.from("deposit_balances").select("lease_id,kind,balance,received,deducted,refunded").eq("property_id", prop.property_id),
    supabase.from("leases").select("id,lease_no,status,deposit_amount,rooms(code)").eq("property_id", prop.property_id).in("status", ["active", "notice", "ended"]),
  ]);
  const byLease = new Map<string, NonNullable<typeof bal>>();
  for (const b of bal ?? []) byLease.set(b.lease_id, [...(byLease.get(b.lease_id) ?? []), b]);
  const rows = (leases ?? []).map((l) => {
    const bs = byLease.get(l.id) ?? [];
    return { ...l, room: (l.rooms as unknown as { code: string } | null)?.code ?? "?", held: bs.reduce((a, b) => a + Number(b.balance), 0), bs };
  }).filter((r) => r.status !== "ended" || r.held > 0).sort((a, b) => a.room.localeCompare(b.room));
  const total = rows.reduce((a, r) => a + r.held, 0);
  const short = rows.filter((r) => r.status !== "ended" && r.held < Number(r.deposit_amount));

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("เงินประกัน", "Deposits")}</h1>
      <div className="card text-center"><div className="text-sm text-mute">{t("ถือไว้ทั้งหมด (ต้องคืนผู้เช่า ไม่ใช่รายได้)", "Held in total (owed back to tenants, not income)")}</div><div className="text-3xl font-semibold">฿{fmtMoney(total)}</div></div>
      {short.length > 0 && <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">{t(`${short.length} ห้องได้รับเงินประกันไม่ครบตามสัญญา`, `${short.length} room(s) hold less than the agreed deposit`)}</p>}
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.id}>
            <Link href={`/monthly/lease/${r.id}#deposit`} className="card flex items-center gap-3 p-3 text-sm">
              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-soft font-semibold">{r.room}</span>
              <span className="flex-1">
                <span className="block">{r.lease_no} · <span className={`rounded-full px-2 ${LEASE_STATUS[r.status][2]}`}>{pick(LEASE_STATUS, r.status, lang)}</span></span>
                <span className="block text-xs text-mute">{t("ตามสัญญา", "agreed")} ฿{fmtMoney(r.deposit_amount)}{r.bs.map((b) => ` · ${pick(DEPOSIT_KIND, b.kind, lang)} ${fmtMoney(b.balance)}`).join("")}</span>
              </span>
              <b className={r.status === "ended" && r.held > 0 ? "text-warn" : ""}>฿{fmtMoney(r.held)}</b>
            </Link>
          </li>
        ))}
      </ul>
      {rows.length === 0 && <p className="card text-sm text-mute">{t("ยังไม่มีเงินประกัน", "No deposits yet")}</p>}
      <p className="text-xs text-mute">{t("ห้องที่ย้ายออกแล้วแต่ยังมียอดค้าง แสดงเป็นสีส้ม ให้หักชำระหรือคืนผู้เช่าให้เรียบร้อย", "Moved-out tenants with money still held are shown in orange: deduct or refund it.")}</p>
    </div>
  );
}

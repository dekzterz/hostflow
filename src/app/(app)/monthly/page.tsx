import Link from "next/link";
import { Icon } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { LEASE_STATUS, pick } from "@/lib/rent";

type Lease = {
  id: string; room_id: string; lease_no: string; status: string; start_date: string; end_date: string | null; move_out_date: string | null;
  monthly_rent: number; pending_fields: string[] | null; lease_occupants: { is_primary: boolean; guests: { full_name: string } | null }[];
};

export default async function Monthly({ searchParams }: PageProps<"/monthly">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "guests") && !can(prop, "finance_view"))
    return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูลผู้เช่า", "You don't have permission to see tenants")}</p>;
  const money = can(prop, "finance_view");
  const today = todayInBangkok();
  const month = today.slice(0, 7);

  const [{ data: rooms }, { data: leases }, { data: bal }, { data: slips }, { data: roll }, { data: storage }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode,monthly_rent,status").eq("property_id", prop.property_id)
      .in("rental_mode", ["monthly", "flex"]).order("code"),
    supabase.from("leases").select("id,room_id,lease_no,status,start_date,end_date,move_out_date,monthly_rent,pending_fields,lease_occupants(is_primary,guests(full_name))")
      .eq("property_id", prop.property_id).in("status", ["active", "notice"]),
    money ? supabase.from("invoice_balances").select("lease_id,balance,overdue").eq("property_id", prop.property_id).in("status", ["issued", "partial"]).not("lease_id", "is", null)
      : Promise.resolve({ data: [] as { lease_id: string; balance: number; overdue: boolean }[] }),
    money ? supabase.from("payment_slips").select("id").eq("property_id", prop.property_id).eq("status", "pending") : Promise.resolve({ data: [] }),
    money ? supabase.rpc("rent_roll", { p_property: prop.property_id }) : Promise.resolve({ data: null }),
    supabase.from("rooms").select("code").eq("property_id", prop.property_id).eq("rental_mode", "storage").order("code"),
  ]);
  const rr = roll as { monthly_rent_total: number; rentable: number } | null;
  const byRoom = new Map(((leases ?? []) as unknown as Lease[]).map((l) => [l.room_id, l]));
  const owed = new Map<string, { sum: number; late: boolean }>();
  for (const b of bal ?? []) {
    const o = owed.get(b.lease_id) ?? { sum: 0, late: false };
    owed.set(b.lease_id, { sum: o.sum + Number(b.balance), late: o.late || b.overdue });
  }
  const totalOwed = [...owed.values()].reduce((a, b) => a + b.sum, 0);
  const vacant = (rooms ?? []).filter((r) => !byRoom.has(r.id) && r.status === "active").length;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("ห้องรายเดือน", "Monthly rooms")}</h1>
        {can(prop, "settings") && <Link href="/monthly/settings" className="btn min-h-9 text-sm"><Icon name="settings" className="inline size-[1.1em] align-[-0.15em]" /> {t("ตั้งค่าบิล", "Billing settings")}</Link>}
      </div>
      <Notice sp={sp} lang={lang} />

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="card p-3"><div className="text-xs text-mute">{t("มีผู้เช่า", "Occupied")}</div><div className="text-2xl font-semibold">{byRoom.size}</div></div>
        <div className="card p-3"><div className="text-xs text-mute">{t("ห้องว่าง", "Vacant")}</div><div className="text-2xl font-semibold">{vacant}</div></div>
        {money && <div className={`card p-3 ${totalOwed > 0 ? "text-warn" : ""}`}><div className="text-xs text-mute">{t("ค้างชำระ", "Owed")}</div><div className="text-lg font-semibold">฿{fmtMoney(totalOwed)}</div></div>}
      </div>

      {(rr || (storage ?? []).length > 0) && (
        <p className="text-xs text-mute">
          {rr && t(`ค่าเช่าต่อเดือนปัจจุบัน ฿${fmtMoney(rr.monthly_rent_total)} จากห้องให้เช่า ${rr.rentable} ห้อง`, `Current rent ฿${fmtMoney(rr.monthly_rent_total)}/month from ${rr.rentable} rentable rooms`)}
          {rr && (storage ?? []).length > 0 && " · "}
          {(storage ?? []).length > 0 && t(`ห้องเก็บของ ${(storage ?? []).map((r) => r.code).join(", ")} (ไม่ออกบิล ไม่นับเป็นห้องว่างหรือรายได้)`, `Storage ${(storage ?? []).map((r) => r.code).join(", ")} (not billed, not counted as vacant or income)`)}
        </p>
      )}

      {money && (
        <nav className="grid grid-cols-3 gap-2 text-sm">
          <Link href={`/monthly/meters/round?month=${month}`} className="btn flex-col gap-0 py-2"><Icon name="camera" className="size-5" /><span>{t("จดมิเตอร์", "Meters")}</span></Link>
          <Link href={`/monthly/bills?month=${month}`} className="btn flex-col gap-0 py-2"><Icon name="bill" className="size-5" /><span>{t("ออกบิล", "Bills")}</span></Link>
          <Link href="/monthly/slips" className="btn relative flex-col gap-0 py-2"><Icon name="card" className="size-5" /><span>{t("สลิปรอตรวจ", "Slips")}</span>
            {(slips ?? []).length > 0 && <span className="absolute right-2 top-1 rounded-full bg-[#b42318] px-1.5 text-xs font-semibold text-white">{(slips ?? []).length}</span>}
          </Link>
        </nav>
      )}
      {prop.role === "owner" && (
        <nav className="grid grid-cols-2 gap-2 text-sm">
          <Link href="/monthly/reconcile" className="btn"><Icon name="search" className="inline size-[1.1em] align-[-0.15em]" /> {t("ตรวจทานข้อมูลรายห้อง", "Check data by room")}</Link>
          <Link href="/monthly/history" className="btn"><Icon name="folder" className="inline size-[1.1em] align-[-0.15em]" /> {t("ประวัติบิลจาก Excel", "Excel bill history")}</Link>
        </nav>
      )}

      <ul className="space-y-2">
        {(rooms ?? []).map((r) => {
          const l = byRoom.get(r.id);
          const who = l?.lease_occupants.find((o) => o.is_primary)?.guests?.full_name;
          const o = l ? owed.get(l.id) : undefined;
          return (
            <li key={r.id}>
              <Link href={l ? `/monthly/lease/${l.id}` : `/monthly/new?room=${r.id}`} className="card flex items-center gap-3 p-3">
                <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-soft text-lg font-semibold">{r.code}</span>
                <span className="min-w-0 flex-1">
                  {l ? (
                    <>
                      <span className="block truncate font-medium">{who ?? t("(ไม่มีสิทธิ์ดูชื่อ)", "(name hidden)")}</span>
                      <span className="block text-xs text-mute">
                        ฿{fmtMoney(l.monthly_rent)}/{t("เดือน", "mo")} · {t("ตั้งแต่", "since")} {(l.pending_fields ?? []).includes("start_date") ? t("รอยืนยัน", "to confirm") : fmtDate(l.start_date, lang, { dateStyle: "medium" })}
                        {l.status === "notice" && l.move_out_date ? ` · ${t("ย้ายออก", "out")} ${fmtDate(l.move_out_date, lang)}` : ""}
                      </span>
                    </>
                  ) : (
                    <span className="block text-mute">{r.status !== "active" ? t("ปิดใช้งาน", "Inactive") : t("ห้องว่าง · แตะเพื่อเพิ่มผู้เช่า", "Vacant · tap to add a tenant")}</span>
                  )}
                </span>
                <span className="text-right text-xs">
                  {l && <span className={`block rounded-full px-2 py-0.5 ${LEASE_STATUS[l.status][2]}`}>{pick(LEASE_STATUS, l.status, lang)}</span>}
                  {o && o.sum > 0 && <b className={`mt-1 block ${o.late ? "text-bad" : "text-warn"}`}>{o.late ? t("เลยกำหนด ", "Late ") : t("ค้าง ", "Owes ")}฿{fmtMoney(o.sum)}</b>}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {(rooms ?? []).length === 0 && (
        <p className="card text-sm text-mute">
          {t("ยังไม่มีห้องรายเดือน ไปที่ ตั้งค่าบิล เพื่อเปลี่ยนประเภทห้อง หรือ นำเข้าข้อมูล จากระบบเดิม", "No monthly rooms yet. Change room types in Billing settings, or import from the old system.")}
        </p>
      )}
    </div>
  );
}

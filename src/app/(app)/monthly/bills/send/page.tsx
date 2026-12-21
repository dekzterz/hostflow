import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtMoney } from "@/lib/booking";
import { monthName } from "@/lib/rent";
import { BillPicture } from "@/components/BillPicture";

/** Send every unpaid bill of the month as a picture, room after room, from the owner's own LINE. Nothing is sent by HostFlow. */
export default async function SendBills({ searchParams }: PageProps<"/monthly/bills/send">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูบิล", "You don't have permission to see bills")}</p>;
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : today.slice(0, 7);
  const { data: rows } = await supabase.from("invoices")
    .select("id,invoice_no,status,total,paid,leases(rooms(code))")
    .eq("property_id", prop.property_id).eq("kind", "monthly").eq("period_month", `${month}-01`).in("status", ["issued", "partial"]);
  const list = (rows ?? [])
    .map((r) => ({ ...r, room: (r.leases as unknown as { rooms: { code: string } | null } | null)?.rooms?.code ?? "?", balance: Number(r.total) - Number(r.paid) }))
    .filter((r) => r.balance > 0)
    .sort((a, b) => a.room.localeCompare(b.room, "th", { numeric: true }));

  return (
    <div className="space-y-4">
      <Link href={`/monthly/bills?month=${month}`} className="text-sm text-sage">← {t("บิลรายเดือน", "Monthly bills")}</Link>
      <div>
        <h1 className="text-2xl font-semibold">{t("ส่งบิลเป็นรูปทาง LINE", "Send bills as pictures on LINE")}</h1>
        <p className="text-sm text-mute">{monthName(month, lang)} · {t(`ค้างจ่าย ${list.length} ห้อง`, `${list.length} unpaid`)}</p>
      </div>
      <ol className="card list-decimal space-y-1 pl-8 text-sm">
        <li>{t("กด สร้างรูปบิล ของห้องนั้น แล้วตรวจรูป", "Press Make bill picture for a room and check it")}</li>
        <li>{t("กด แชร์รูปเข้า LINE แล้วเลือกแชตของผู้เช่าห้องนั้น (บนคอมพิวเตอร์: บันทึกรูป แล้วแนบในแชต)", "Press Share to LINE and pick that tenant's chat (on a computer: save it, then attach it)")}</li>
        <li>{t("ทำต่อห้องถัดไป ผู้เช่าไม่ต้องแอด LINE ของหอ", "Go on to the next room. Tenants don't need to add the building's LINE.")}</li>
      </ol>
      {list.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีบิลค้างจ่ายที่ออกแล้วในเดือนนี้ (ต้องออกบิลก่อน)", "No issued unpaid bills this month (issue them first)")}</p>}
      <ul className="space-y-3">
        {list.map((b) => (
          <li key={b.id} className="card space-y-2" data-send-room={b.room}>
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-3">
                <span className="grid size-11 place-items-center rounded-xl bg-soft font-semibold">{b.room}</span>
                <Link href={`/monthly/bill/${b.id}`} className="text-sm underline">{b.invoice_no}</Link>
              </span>
              <b>฿{fmtMoney(b.balance)}</b>
            </div>
            <BillPicture invoiceId={b.id} room={b.room} uiLang={lang} compact />
          </li>
        ))}
      </ul>
    </div>
  );
}

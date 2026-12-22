import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate, fmtMoney } from "@/lib/booking";
import { ViewPhoto } from "../tm30/ViewPhoto";
import { RepairForm } from "./RepairForm";
import { ShareText } from "@/components/ShareText";
import { announcementSaveAction, doorCodesAction, parcelAddAction, parcelPickupAction, repairCostAction, repairUpdateAction } from "./actions";

const REPAIR: Record<string, [string, string, string]> = {
  new: ["ใหม่", "New", "bg-warn-bg text-warn"],
  in_progress: ["กำลังซ่อม", "In progress", "bg-sage2 text-ink"],
  done: ["เสร็จแล้ว", "Done", "bg-soft text-mute"],
  cancelled: ["ยกเลิก", "Cancelled", "bg-soft text-mute"],
};
const SOURCE: Record<string, [string, string]> = {
  staff: ["ทีมงาน", "Staff"], tenant: ["ผู้เช่า (ยืนยันตัวแล้ว)", "Tenant (verified link)"], door: ["QR หน้าห้อง (ไม่ได้ยืนยันตัว)", "Door QR (not verified)"],
};
type Repair = { id: string; title: string; detail: string | null; status: string; source: string; cost: number | null; expense_txn_id: string | null;
  staff_note: string | null; created_at: string; photo_file_id: string | null; rooms: { code: string } | null };
type Parcel = { id: string; carrier: string | null; note: string | null; arrived_at: string; picked_up_at: string | null; rooms: { code: string } | null };
type News = { id: string; title: string; body: string; starts_on: string; ends_on: string | null; published: boolean };

/** Repairs, parcels and announcements in one place (Phase C). */
export default async function Requests({ searchParams }: PageProps<"/requests">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const tab = ["repairs", "parcels", "news", "door"].includes(String(sp.tab)) ? String(sp.tab) : "repairs";
  const money = can(prop, "finance_edit"), settings = can(prop, "settings");
  const since = `${addDays(today, -14)}T00:00:00+07:00`;
  const [{ data: rooms }, { data: rep }, { data: par }, { data: news }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode,door_code").eq("property_id", prop.property_id).neq("rental_mode", "storage").order("sort_order").order("code"),
    supabase.from("maintenance_requests").select("id,title,detail,status,source,cost,expense_txn_id,staff_note,created_at,photo_file_id,rooms(code)")
      .eq("property_id", prop.property_id).order("created_at", { ascending: false }).limit(100),
    supabase.from("parcels").select("id,carrier,note,arrived_at,picked_up_at,rooms(code)").eq("property_id", prop.property_id)
      .or(`picked_up_at.is.null,arrived_at.gte.${since}`).order("arrived_at", { ascending: false }).limit(100),
    supabase.from("announcements").select("id,title,body,starts_on,ends_on,published").eq("property_id", prop.property_id).order("starts_on", { ascending: false }).limit(50),
  ]);
  const roomList = (rooms ?? []) as { id: string; code: string; rental_mode: string; door_code: string | null }[];
  const repairs = (rep ?? []) as unknown as Repair[];
  const parcels = (par ?? []) as unknown as Parcel[];
  const items = (news ?? []) as News[];
  const openRepairs = repairs.filter((r) => r.status === "new" || r.status === "in_progress");
  const waiting = parcels.filter((p) => !p.picked_up_at);
  const tabs: [string, string, string, number | null][] = [
    ["repairs", "แจ้งซ่อม", "Repairs", openRepairs.length], ["parcels", "พัสดุ", "Parcels", waiting.length], ["news", "ประกาศ", "Announcements", null],
    ...(settings ? [["door", "QR หน้าห้อง", "Door QR", null] as [string, string, string, number | null]] : []),
  ];
  const active = (n: News) => n.published && n.starts_on <= today && (!n.ends_on || n.ends_on >= today);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">{t("งานหอ", "Building work")}</h1>
      <nav className="flex gap-1 rounded-xl bg-soft p-1 text-sm" aria-label={t("แท็บ", "Tabs")}>
        {tabs.map(([k, th, en, n]) => (
          <Link key={k} href={`/requests?tab=${k}`} aria-current={tab === k ? "page" : undefined}
            className={`flex-1 rounded-lg px-2 py-2 text-center ${tab === k ? "bg-white font-semibold shadow-sm dark:bg-card" : ""}`}>
            {t(th, en)}{n ? ` (${n})` : ""}
          </Link>
        ))}
      </nav>
      <Notice sp={sp} lang={lang} />

      {tab === "repairs" && (
        <>
          <RepairForm rooms={roomList.map(({ id, code }) => ({ id, code }))} lang={lang} />
          {repairs.length === 0 && <p className="card text-sm text-mute">{t("ยังไม่มีงานซ่อม", "No repairs yet")}</p>}
          <ul className="space-y-2">
            {repairs.map((r) => (
              <li key={r.id} className="card space-y-2 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium">{r.rooms ? `${t("ห้อง", "Room")} ${r.rooms.code}` : t("ส่วนกลาง", "Common area")} · {r.title}</div>
                    <div className="text-xs text-mute">{fmtDate(r.created_at.slice(0, 10), lang)} · {t(...SOURCE[r.source])}</div>
                  </div>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${REPAIR[r.status][2]}`}>{t(REPAIR[r.status][0], REPAIR[r.status][1])}</span>
                </div>
                {r.detail && <p className="whitespace-pre-line text-mute">{r.detail}</p>}
                {r.photo_file_id && <ViewPhoto file={r.photo_file_id} lang={lang} label={["ดูรูป", "View photo"]} />}
                {r.staff_note && <p className="text-xs">{t("บันทึก", "Note")}: {r.staff_note}</p>}
                {r.cost !== null && <p className="text-xs">{t("ค่าซ่อม", "Cost")} ฿{fmtMoney(r.cost)} · {t("บันทึกเป็นรายจ่ายหมวดซ่อมแซมแล้ว", "recorded as a repair expense")}</p>}
                <form action={repairUpdateAction} className="grid grid-cols-3 gap-2">
                  <input type="hidden" name="id" value={r.id} />
                  <select name="status" className="field min-h-9" defaultValue={r.status} aria-label={t("สถานะ", "Status")}>
                    {Object.entries(REPAIR).map(([k, v]) => <option key={k} value={k}>{t(v[0], v[1])}</option>)}
                  </select>
                  <input name="staff_note" className="field min-h-9" defaultValue={r.staff_note ?? ""} maxLength={500} placeholder={t("บันทึก", "Note")} aria-label={t("บันทึก", "Note")} />
                  <button className="btn min-h-9">{t("บันทึก", "Save")}</button>
                </form>
                {money && r.cost === null && r.status !== "cancelled" && (
                  <details className="text-xs">
                  <summary className="cursor-pointer text-sage">{t("บันทึกค่าซ่อม (เข้ารายจ่ายอัตโนมัติ)", "Record repair cost (goes to expenses)")}</summary>
                  <form action={repairCostAction} className="mt-1 grid grid-cols-2 gap-2">
                    <input type="hidden" name="id" value={r.id} />
                    <input name="amount" inputMode="decimal" required className="field min-h-9" placeholder={t("ค่าซ่อม ฿", "Cost ฿")} aria-label={t("ค่าซ่อม", "Repair cost")} />
                    <input name="date" type="date" required max={today} defaultValue={today} className="field min-h-9" aria-label={t("วันที่จ่าย", "Paid on")} />
                    <button className="btn col-span-2 min-h-9">{t("บันทึกค่าซ่อม", "Record cost")}</button>
                  </form>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === "parcels" && (
        <>
          <form action={parcelAddAction} className="card grid grid-cols-2 gap-2 text-sm">
            <h2 className="col-span-2 font-semibold">{t("รับพัสดุเข้า", "Log a parcel")}</h2>
            <select name="room_id" required className="field" aria-label={t("ห้อง", "Room")} defaultValue="">
              <option value="" disabled>{t("ห้อง", "Room")}</option>
              {roomList.map((r) => <option key={r.id} value={r.id}>{r.code}</option>)}
            </select>
            <input name="carrier" maxLength={60} className="field" placeholder={t("ขนส่ง เช่น Kerry", "Carrier, e.g. Kerry")} aria-label={t("ขนส่ง", "Carrier")} />
            <input name="note" maxLength={200} className="field col-span-2" placeholder={t("หมายเหตุ เช่น กล่องใหญ่ (ไม่ใส่ชื่อ/เบอร์)", "Note, e.g. big box (no names/phones)")} aria-label={t("หมายเหตุ", "Note")} />
            <button className="btn-primary col-span-2">{t("บันทึกพัสดุ", "Save parcel")}</button>
            <p className="col-span-2 text-xs text-mute">{t("ผู้เช่าเห็น \"มีพัสดุรอรับ\" ในหน้าผู้เช่าของตัวเอง ระบบไม่ส่งข้อความเอง", "The tenant sees \"parcel waiting\" on their own page. The system does not send messages.")}</p>
          </form>
          {parcels.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีพัสดุ", "No parcels")}</p>}
          <ul className="space-y-2">
            {parcels.map((p) => (
              <li key={p.id} className="card flex items-center justify-between gap-2 text-sm">
                <div>
                  <div className="font-medium">{t("ห้อง", "Room")} {p.rooms?.code}{p.carrier ? ` · ${p.carrier}` : ""}</div>
                  <div className="text-xs text-mute">{t("มาถึง", "Arrived")} {fmtDate(p.arrived_at.slice(0, 10), lang)}{p.note ? ` · ${p.note}` : ""}
                    {p.picked_up_at ? ` · ${t("รับแล้ว", "Picked up")} ${fmtDate(p.picked_up_at.slice(0, 10), lang)}` : ""}</div>
                </div>
                <form action={parcelPickupAction}>
                  <input type="hidden" name="id" value={p.id} />{p.picked_up_at && <input type="hidden" name="undo" value="1" />}
                  <button className={p.picked_up_at ? "text-xs text-mute underline" : "btn min-h-9"}>{p.picked_up_at ? t("ยกเลิกการรับ", "Undo") : t("รับแล้ว", "Picked up")}</button>
                </form>
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === "news" && (
        <>
          {settings && (
            <form action={announcementSaveAction} className="card space-y-2 text-sm">
              <input type="hidden" name="tab" value="news" />
              <h2 className="font-semibold">{t("ประกาศใหม่", "New announcement")}</h2>
              <input name="title" required maxLength={120} className="field" placeholder={t("หัวข้อ เช่น ปิดน้ำซ่อมท่อ", "Title, e.g. Water off for repairs")} aria-label={t("หัวข้อ", "Title")} />
              <textarea name="body" required maxLength={2000} rows={3} className="field" placeholder={t("ข้อความ", "Message")} aria-label={t("ข้อความ", "Message")} />
              <div className="grid grid-cols-2 gap-2">
                <label className="text-xs text-mute">{t("เริ่มแสดง", "Show from")}<input name="starts_on" type="date" defaultValue={today} className="field" /></label>
                <label className="text-xs text-mute">{t("แสดงถึง (ไม่บังคับ)", "Until (optional)")}<input name="ends_on" type="date" className="field" /></label>
              </div>
              <button className="btn-primary w-full">{t("ประกาศ", "Publish")}</button>
              <p className="text-xs text-mute">{t("ผู้เช่าเห็นประกาศในหน้าผู้เช่า (ลิงก์ส่วนตัว) ระบบไม่ส่งข้อความหาใครเอง", "Tenants see it on their private page. The system does not send messages.")}</p>
            </form>
          )}
          {items.length === 0 && <p className="card text-sm text-mute">{t("ยังไม่มีประกาศ", "No announcements yet")}</p>}
          <ul className="space-y-2">
            {items.map((n) => (
              <li key={n.id} className="card space-y-1 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <b>{n.title}</b>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${active(n) ? "bg-sage2 text-ink" : "bg-soft text-mute"}`}>{active(n) ? t("กำลังแสดง", "Showing") : t("ไม่แสดง", "Hidden")}</span>
                </div>
                <p className="whitespace-pre-line text-mute">{n.body}</p>
                <p className="text-xs text-mute">{fmtDate(n.starts_on, lang)}{n.ends_on ? ` → ${fmtDate(n.ends_on, lang)}` : ""}</p>
                <ShareText text={`📢 ${n.title}\n${n.body}`} lang={lang} />
                {settings && (
                  <form action={announcementSaveAction}>
                    <input type="hidden" name="tab" value="news" /><input type="hidden" name="id" value={n.id} />
                    <input type="hidden" name="title" value={n.title} /><input type="hidden" name="body" value={n.body} />
                    <input type="hidden" name="starts_on" value={n.starts_on} /><input type="hidden" name="ends_on" value={n.ends_on ?? ""} />
                    <input type="hidden" name="published" value={n.published ? "0" : "1"} />
                    <button className="text-xs text-sage underline">{n.published ? t("ซ่อนประกาศนี้", "Hide") : t("แสดงอีกครั้ง", "Show again")}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {tab === "door" && settings && (
        <section className="space-y-2 text-sm">
          <div className="card space-y-2">
            <p>{t("QR หน้าห้องใช้แจ้งซ่อมได้อย่างเดียว คนที่สแกนจะเห็นแค่ชื่อหอและเลขห้อง ไม่เห็นชื่อผู้เช่า ยอดเงิน สัญญา หรือรหัสใด ๆ ส่วนบิลและสัญญาต้องเปิดจากลิงก์ส่วนตัวที่เจ้าของส่งให้เท่านั้น",
              "The door QR only lets people report a repair. Scanning it shows the property name and room number only: no tenant name, amount, contract or code. Bills and contracts open only from the private link the owner sends.")}</p>
            <p className="text-xs text-mute">{t("ค่าใช้จ่าย: ค่าพิมพ์สติกเกอร์เท่านั้น (พิมพ์เองได้จากหน้าพิมพ์)", "Cost: sticker printing only (print it yourself from the print page)")}</p>
            <form action={doorCodesAction}><button className="btn-primary w-full">{t("สร้างรหัส QR ให้ห้องรายเดือนที่ยังไม่มี", "Make door codes for monthly rooms without one")}</button></form>
            {roomList.some((r) => r.door_code) && <Link href="/doc/door-qr" className="btn block w-full text-center" target="_blank">{t("เปิดหน้าพิมพ์สติกเกอร์ QR", "Open the sticker print page")}</Link>}
          </div>
          <ul className="card divide-y divide-line">
            {roomList.filter((r) => r.rental_mode !== "daily").map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-2">
                <span>{t("ห้อง", "Room")} {r.code} · <span className="text-mute">{r.door_code ? t("มี QR แล้ว", "has a QR") : t("ยังไม่มี", "none yet")}</span></span>
                {r.door_code && (
                  <form action={doorCodesAction}>
                    <input type="hidden" name="room" value={r.id} /><input type="hidden" name="rotate" value="1" />
                    <button className="text-xs text-sage underline">{t("เปลี่ยน QR (อันเก่าใช้ไม่ได้ทันที)", "New QR (old one stops working)")}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

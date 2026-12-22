import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { STATUS, CHANNEL, fmtDate, fmtMoney, nights, bookingWarnings } from "@/lib/booking";
import { BOOKING_COLS, guestsFor, type BookingRow } from "../data";
import { addGuestAction, removeGuestAction, statusAction } from "../actions";
import { Operations } from "./Operations";
import { Payments } from "./Payments";
import { NewLink } from "@/components/NewLink";
import { NationalityEdit } from "../../tm30/NationalityEdit";
import { LinkList, type LinkRow } from "@/components/LinkList";
import { bookingInvoiceAction, checkinLinkAction, revokeCheckinLinkAction } from "../../monthly/actions";
import { nowMs } from "@/lib/rent";
import { GuestMessages } from "./GuestMessages";
import { suggestMessage, type MsgBike } from "@/lib/guest-messages";

export default async function BookingDetail({ params, searchParams }: PageProps<"/bookings/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "bookings")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูการจอง", "You don't have booking permission")}</p>;
  const { data } = await supabase.from("reservations").select(BOOKING_COLS).eq("id", id).eq("property_id", prop.property_id).maybeSingle();
  const b = data as unknown as BookingRow | null;
  if (!b) notFound();
  const guests = await guestsFor(supabase, [b.id]);
  const primary = guests.find((g) => g.is_primary)?.guests ?? null;
  const canGuests = can(prop, "guests");
  const canTm30 = can(prop, "tm30");
  const today = todayInBangkok();
  const st = STATUS[b.status];
  const warn = bookingWarnings({ ...b, primary_name: primary?.full_name ?? null }, lang);
  const open = b.status === "confirmed" || b.status === "checked_in";
  const dt = (v: string) => new Date(v).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });
  const hm = (v: string | null) => (v ? v.slice(0, 5) : "-");
  const canEdit = can(prop, "finance_edit");
  const back = `/bookings/${b.id}`;
  const now = nowMs();
  const roomId = b.reservation_rooms[0]?.room_id ?? null;
  const [{ data: clinks }, { data: inv }, { data: pr }, { data: room }, { data: lockA }, { data: bikeRows }, { data: sentRows }, { data: threadRows }] = await Promise.all([
    canTm30 ? supabase.from("checkin_links").select("id,expires_at,revoked_at,submissions,max_submissions,created_at").eq("reservation_id", b.id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
    can(prop, "finance_view") ? supabase.from("invoices").select("id,invoice_no,status").eq("reservation_id", b.id).neq("status", "void").maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("properties").select("check_in_time,check_out_time").eq("id", prop.property_id).single(),
    roomId ? supabase.from("rooms").select("code,floor").eq("id", roomId).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("locker_assignments").select("locker_id,code_reset_confirmed_at").eq("reservation_id", b.id).eq("active", true).maybeSingle(),
    supabase.from("bicycles").select("id,name,status,room_id,parking,how_to,code_set_at").eq("property_id", prop.property_id).neq("status", "inactive").order("name"),
    supabase.from("guest_message_log").select("id,template,sent_at").eq("reservation_id", b.id).order("sent_at", { ascending: false }),
    supabase.from("guest_thread").select("id,direction,body,created_at").eq("reservation_id", b.id).order("created_at"),
  ]);
  // a locker is always given with a code (assign_locker); the code itself is never read here
  const la = lockA as { locker_id: string; code_reset_confirmed_at: string | null } | null;
  const lockerCode = la ? (await supabase.from("lockers").select("code").eq("id", la.locker_id).maybeSingle()).data?.code ?? null : null;
  const bikesAll: MsgBike[] = (bikeRows ?? []).map((x) => ({ id: x.id, name: x.name, status: x.status, parking: x.parking, how_to: x.how_to, hasCode: !!x.code_set_at }));
  const roomBikes = (bikeRows ?? []).filter((x) => x.room_id && x.room_id === roomId).map((x) => x.id);
  const msgInput = {
    guestName: primary?.full_name ?? null, people: Math.max(1, b.adults + b.children), peopleConfirmed: !!b.guest_count_confirmed,
    room: room?.code ?? b.reservation_rooms[0]?.rooms?.code ?? "", streetLevel: room?.floor === 1,
    checkIn: b.check_in_date, checkOut: b.check_out_date,
    checkInTime: (b.early_check_in_time ?? String(pr?.check_in_time ?? "14:00")).slice(0, 5),
    checkOutTime: (b.late_check_out_time ?? String(pr?.check_out_time ?? "12:00")).slice(0, 5),
    arrival: b.expected_arrival_time ? b.expected_arrival_time.slice(0, 5) : null,
    locker: la && lockerCode ? { code: lockerCode, hasPin: !la.code_reset_confirmed_at } : null, today,
  };

  return (
    <div className="space-y-4">
      <Link href="/bookings" className="text-sm text-sage">← {t("การจอง", "Bookings")}</Link>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{t("ห้อง", "Room")} {b.reservation_rooms.map((x) => x.rooms?.code).join(", ")}</h1>
          <p className="text-sm text-mute">{primary?.full_name ?? t("(ยังไม่มีชื่อแขก)", "(no guest name yet)")}</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-sm ${st[2]}`}>{lang === "en" ? st[1] : st[0]}</span>
      </div>
      <Notice sp={sp} lang={lang} />
      <NewLink lang={lang} />
      {warn.length > 0 && (
        <div className="rounded-xl bg-warn-bg p-3 text-sm text-warn">
          ⚠ {warn.join(" · ")}
          {b.channel === "airbnb" && <div className="text-xs">{t("ปฏิทิน Airbnb (iCal) ไม่ส่งชื่อ ราคา และจำนวนแขกมา ให้กรอกจากแอป Airbnb ที่ปุ่ม แก้ไข", "Airbnb iCal has no name, price or guest count. Fill them in from the Airbnb app via Edit.")}</div>}
        </div>
      )}

      {open && (
        <section className="card space-y-2">
          <h2 className="font-semibold">{t("สถานะการเข้าพัก", "Stay status")}</h2>
          {b.status === "confirmed" && b.check_in_date <= today && <Act id={b.id} action="check_in" label={t("✓ เช็กอินแล้ว (บันทึกเวลาจริง)", "✓ Checked in (record actual time)")} cls="btn-primary" />}
          {b.status === "confirmed" && b.check_in_date > today && <p className="text-sm text-mute">{t(`เช็กอินได้ตั้งแต่ ${fmtDate(b.check_in_date, lang)}`, `Check-in opens on ${fmtDate(b.check_in_date, lang)}`)}</p>}
          {b.status === "checked_in" && <Act id={b.id} action="check_out" label={t("เช็กเอาต์แล้ว", "Checked out")} cls="btn-primary" />}
          {b.status === "checked_in" && <Act id={b.id} action="undo_check_in" label={t("ยกเลิกการเช็กอิน (กดผิด)", "Undo check-in (pressed by mistake)")} />}
          {b.status === "confirmed" && b.check_in_date <= today && <Act id={b.id} action="no_show" label={t("แขกไม่มา (No-show)", "No-show")} />}
          {b.status === "confirmed" && (
            <details className="rounded-xl border border-line p-3">
              <summary className="cursor-pointer text-bad">{t("ยกเลิกการจอง", "Cancel booking")}</summary>
              <form action={statusAction} className="mt-2 space-y-2">
                <input type="hidden" name="id" value={b.id} /><input type="hidden" name="action" value="cancel" />
                <label className="label" htmlFor="reason">{t("เหตุผล (จำเป็น)", "Reason (required)")}</label>
                <input id="reason" name="reason" className="field" required />
                <button className="btn w-full text-bad">{t("ยืนยันยกเลิก", "Confirm cancellation")}</button>
              </form>
            </details>
          )}
        </section>
      )}

      <section className="card text-sm">
        <div className="mb-1 flex items-center justify-between">
          <h2 className="font-semibold">{t("รายละเอียด", "Details")}</h2>
          {open && <Link href={`/bookings/${b.id}/edit`} className="text-sage">{t("แก้ไข", "Edit")}</Link>}
        </div>
        <dl className="divide-y divide-line">
          <Row k={t("ช่องทาง", "Channel")} v={lang === "en" ? CHANNEL[b.channel][1] : CHANNEL[b.channel][0]} />
          <Row k={t("วันที่", "Dates")} v={`${fmtDate(b.check_in_date, lang, { dateStyle: "medium" })} → ${fmtDate(b.check_out_date, lang, { dateStyle: "medium" })} (${nights(b.check_in_date, b.check_out_date)} ${t("คืน", "nights")})`} />
          <Row k={t("แขก", "Guests")} v={`${t("ผู้ใหญ่", "adults")} ${b.adults} · ${t("เด็ก", "children")} ${b.children}${b.guest_count_confirmed ? "" : t(" (ยังไม่ยืนยัน)", " (unconfirmed)")}`} />
          <Row k={t("คาดว่าจะมาถึง", "Expected arrival")} v={hm(b.expected_arrival_time)} />
          <Row k={t("เช็กอินจริง", "Actual check-in")} v={b.actual_check_in_at ? dt(b.actual_check_in_at) : "-"} />
          <Row k={t("เช็กเอาต์จริง", "Actual check-out")} v={b.actual_check_out_at ? dt(b.actual_check_out_at) : "-"} />
          <Row k="Early check-in" v={hm(b.early_check_in_time)} />
          <Row k="Late check-out" v={hm(b.late_check_out_time)} />
          <Row k={t("ฝากกระเป๋า", "Luggage storage")} v={b.luggage_storage ? t("ใช่", "Yes") : t("ไม่", "No")} />
          <Row k={t("จักรยาน", "Bicycles")} v={b.bikes_requested} />
          <Row k={t("ราคาที่แขกจ่าย", "Guest pays")} v={`฿${fmtMoney(b.gross_amount)}`} />
          {b.channel === "airbnb" && <Row k={t("ค่าธรรมเนียม Airbnb", "Airbnb fee")} v={`฿${fmtMoney(b.channel_fee)}`} />}
          <Row k={t("คาดว่าจะได้รับ", "Expected to receive")} v={`฿${fmtMoney(b.expected_net)}`} />
          {b.notes && <Row k={t("หมายเหตุ", "Notes")} v={b.notes} />}
          {b.cancel_reason && <Row k={t("เหตุผลยกเลิก", "Cancel reason")} v={b.cancel_reason} />}
        </dl>
      </section>

      {canTm30 && open && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">{t("เช็กอินออนไลน์", "Online check-in")}</h2>
          <p className="text-xs text-mute">{t("ส่งลิงก์ให้แขกกรอกชื่อและข้อมูลบัตร/พาสปอร์ตเอง (ไทย/อังกฤษ) ข้อมูลจะมารอตรวจที่หน้า ตม.30 ลิงก์ไม่แสดงข้อมูลของการจองอื่น", "Send a link so guests type their own name and ID/passport details (TH/EN). It arrives on the TM.30 page for review. The link shows no other booking.")}</p>
          <form action={checkinLinkAction} className="flex flex-wrap items-end gap-2">
            <input type="hidden" name="back" value={back} /><input type="hidden" name="stay" value={b.id} /><input type="hidden" name="kind" value="daily" />
            <div><label className="label" htmlFor="ci_guests">{t("จำนวนคน", "People")}</label><input id="ci_guests" name="guests" type="number" min={1} max={10} defaultValue={Math.max(1, b.adults + b.children)} className="field w-20" /></div>
            <div><label className="label" htmlFor="ci_days">{t("ใช้ได้กี่วัน", "Valid days")}</label><input id="ci_days" name="days" type="number" min={1} max={60} defaultValue={7} className="field w-20" /></div>
            <button className="btn">{t("สร้างลิงก์เช็กอิน", "Create check-in link")}</button>
          </form>
          <LinkList now={now} rows={(clinks ?? []) as LinkRow[]} back={back} action={revokeCheckinLinkAction} t={t} lang={lang} extra={(r) => `${r.submissions}/${r.max_submissions} ${t("ครั้ง", "sent")}`} />
        </section>
      )}

      {(inv || (canEdit && b.status !== "cancelled" && b.status !== "no_show")) && (
        <section className="card flex items-center justify-between gap-2 text-sm">
          <div>
            <h2 className="font-semibold">{t("ใบแจ้งหนี้", "Invoice")}</h2>
            <p className="text-xs text-mute">{inv ? (inv.invoice_no ?? t("ฉบับร่าง", "Draft")) : t("ยังไม่มี สร้างจากราคาการจองนี้", "None yet. Made from this booking's price.")}</p>
          </div>
          {inv
            ? <Link href={`/monthly/bill/${inv.id}`} className="btn">{t("เปิด", "Open")}</Link>
            : <form action={bookingInvoiceAction}><input type="hidden" name="res" value={b.id} /><button className="btn">{t("สร้างใบแจ้งหนี้", "Make invoice")}</button></form>}
        </section>
      )}

      <Payments supabase={supabase} prop={prop} b={b} lang={lang} dupError={sp.error === "possible duplicate payment"} />

      {b.status !== "cancelled" && b.status !== "no_show" && (
        <GuestMessages res={b.id} input={msgInput} bikes={bikesAll} roomBikes={roomBikes} suggest={suggestMessage(b.status, b.check_in_date, b.check_out_date, today)}
          sent={(sentRows ?? []) as { id: string; template: string; sent_at: string }[]}
          thread={(threadRows ?? []) as { id: string; direction: "guest" | "host"; body: string; created_at: string }[]}
          canCodes={can(prop, "locker_pin")} aiOn={!!process.env.ANTHROPIC_API_KEY && (prop.role === "owner" || prop.role === "admin")} lang={lang} />
      )}

      <Operations supabase={supabase} prop={prop} b={b} lang={lang} />

      {canGuests && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">{t("ผู้เข้าพัก", "Guests staying")} ({guests.length})</h2>
          <ul className="divide-y divide-line">
            {guests.map((g) => g.guests && (
              <li key={g.guests.id} className="flex items-center justify-between gap-2 py-2">
                <span>{g.guests.full_name} <span className="text-mute">{g.guests.nationality ?? ""}{g.is_primary ? t(" · ผู้จองหลัก", " · primary") : ""}</span>
                  {canTm30 && g.guests.nationality !== "THA" && b.status !== "cancelled" && b.status !== "no_show" && (
                    <Link href={`/tm30/${b.id}/${g.guests.id}`} className="ml-2 text-xs text-sage underline">{t("ตม.30 ›", "TM.30 ›")}</Link>
                  )}
                  <NationalityEdit guestId={g.guests.id} current={g.guests.nationality} back={`/bookings/${b.id}`} lang={lang} /></span>
                {!g.is_primary && open && (
                  <form action={removeGuestAction}>
                    <input type="hidden" name="id" value={b.id} /><input type="hidden" name="guest_id" value={g.guests.id} />
                    <button className="text-bad" aria-label={t(`ลบ ${g.guests.full_name}`, `Remove ${g.guests.full_name}`)}>{t("ลบ", "Remove")}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          {open && (
            <form action={addGuestAction} className="space-y-2">
              <input type="hidden" name="id" value={b.id} />
              <div className="grid grid-cols-[1fr_6rem] gap-2">
                <input name="full_name" className="field" placeholder={t("ชื่อผู้เข้าพักเพิ่ม", "Additional guest name")} aria-label={t("ชื่อผู้เข้าพักเพิ่ม", "Additional guest name")} required />
                <input name="nationality" className="field uppercase" maxLength={3} placeholder="THA" aria-label={t("สัญชาติ", "Nationality")} />
              </div>
              <button className="btn w-full">+ {t("เพิ่มผู้เข้าพัก", "Add guest")}</button>
              <p className="text-xs text-mute">{t("แขกต่างชาติทุกคนต้องแจ้ง ตม.30 แยกรายคน ภายใน 24 ชม. หลังเช็กอินจริง", "Each foreign guest needs their own TM.30 within 24 hours of the actual check-in")}</p>
            </form>
          )}
        </section>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-3 py-1.5"><dt className="text-mute">{k}</dt><dd className="text-right">{v}</dd></div>;
}
function Act({ id, action, label, cls = "btn" }: { id: string; action: string; label: string; cls?: string }) {
  return (
    <form action={statusAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="action" value={action} />
      <button className={`${cls} w-full`}>{label}</button></form>
  );
}

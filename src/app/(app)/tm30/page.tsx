import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate } from "@/lib/booking";
import { purgePhotosAction, reviewCheckinAction, setNationalityAction, setPortalAction } from "./actions";
import { NATIONALITIES } from "@/lib/nationalities";
import { TM30_STATUS, dt, dueText, missingText, type Tm30Person } from "./lib";
import { ViewPhoto } from "./ViewPhoto";
import { CheckAll } from "./CheckAll";
import { nowMs } from "@/lib/rent";
import { NationalityEdit } from "./NationalityEdit";

type SubGuest = {
  id: string; is_primary: boolean; first_name: string; middle_name: string | null; last_name: string; nationality: string; gender: string | null;
  birth_date: string | null; phone: string | null; id_kind: string; id_last4: string; entry_date: string | null; visa_type: string | null;
  point_of_entry: string | null; arrival_card_no: string | null; stay_permitted_until: string | null; has_photo: boolean; doc_file_id: string | null; issuing_country?: string | null;
};
type Submission = {
  id: string; status: "submitted" | "approved" | "rejected"; submitted_at: string; arrival_date: string | null; arrival_time: string | null;
  kind: "daily" | "monthly"; reservation_id: string | null; lease_id: string | null; room: string | null; reject_reason: string | null; guests: SubGuest[];
};

type PhotoStatus = { results: number; photo_days: number; result_days: number; total: number; overdue: number; next_on: string | null; auto: boolean };

export default async function Tm30({ searchParams }: PageProps<"/tm30">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "tm30")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30", "You don't have TM.30 permission")}</p>;
  const today = todayInBangkok();
  const [{ data, error }, { data: inbox }, { data: p }, { data: photoData }] = await Promise.all([
    supabase.rpc("tm30_people", { p_property: prop.property_id, p_from: addDays(today, -14) }),
    supabase.rpc("checkin_inbox", { p_property: prop.property_id }),
    supabase.from("properties").select("tm30_portal_url").eq("id", prop.property_id).single(),
    supabase.rpc("id_photo_status", { p_property: prop.property_id }),
  ]);
  const photos = photoData as PhotoStatus | null;
  if (error) return <p className="err">{error.message}</p>;
  const rows = (data ?? []) as Tm30Person[];
  const unknown = rows.filter((r) => r.status === "need_nationality");
  // people whose nationality was set in the last 7 days, so a wrong tick is easy to find and fix
  const { data: recentLog } = await supabase.from("audit_logs").select("entity_id,created_at").eq("property_id", prop.property_id)
    .eq("action", "set_guest_nationality").gte("created_at", new Date(nowMs() - 7 * 86400000).toISOString()).order("created_at", { ascending: false }).limit(200);
  const recentIds = [...new Set((recentLog ?? []).map((x) => x.entity_id as string))];
  const { data: recentPeople } = recentIds.length
    ? await supabase.from("guests").select("id,full_name,nationality").in("id", recentIds)
    : { data: [] as { id: string; full_name: string; nationality: string | null }[] };
  const open = rows.filter((r) => !["reported", "need_nationality", "awaiting_result"].includes(r.status));
  const waiting = rows.filter((r) => r.status === "awaiting_result");
  const done = rows.filter((r) => r.status === "reported");
  const { data: files } = done.length
    ? await supabase.from("stay_documents").select("reservation_id,lease_id,guest_id").eq("property_id", prop.property_id).eq("kind", "tm30").is("removed_at", null)
    : { data: [] as { reservation_id: string | null; lease_id: string | null; guest_id: string }[] };
  const withFile = new Set((files ?? []).map((x) => `${x.reservation_id ?? x.lease_id}/${x.guest_id}`));
  const subs = ((inbox ?? []) as Submission[]);
  const pending = subs.filter((s) => s.status === "submitted");

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t("ตม.30 แจ้งที่พักคนต่างชาติ", "TM.30 foreign guest reports")}</h1>
      <Notice sp={sp} lang={lang} />
      <div className="rounded-xl bg-soft p-3 text-sm">
        {t("ต้องแจ้งภายใน 24 ชั่วโมงหลังแขกต่างชาติเข้าพัก แยกรายคน ทั้งแขกรายวันและผู้เช่ารายเดือน ระบบไม่ได้ส่งข้อมูลให้ ตม. เอง ให้แจ้งในระบบของ ตม. แล้วกลับมาแนบหลักฐานที่นี่",
          "Report each foreign guest or tenant within 24 hours of arrival. The system does not submit to Immigration: report on the official system, then attach the result here.")}
        {p?.tm30_portal_url
          ? <a href={p.tm30_portal_url} target="_blank" rel="noopener noreferrer" className="mt-2 block font-medium text-sage underline">{t("เปิดเว็บไซต์แจ้ง ตม.30 ›", "Open the TM.30 website ›")}</a>
          : <span className="mt-1 block text-xs text-mute">{t("ยังไม่ได้ใส่ลิงก์เว็บไซต์ที่ใช้แจ้ง (ใส่ได้ด้านล่าง)", "No reporting website link yet (add it below)")}</span>}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Link href="/tm30/attach" className="btn-primary text-center">{t("แนบหลักฐาน ตม.30", "Attach a TM.30 result")}</Link>
        <Link href="/tm30/documents" className="btn text-center">{t("แฟ้มเอกสารแขก", "Guest documents")}</Link>
      </div>

      <section id="inbox" className="space-y-2">
        <h2 className="font-semibold">{t("ข้อมูลเช็กอินออนไลน์รอตรวจ", "Online check-ins to review")} ({pending.length})</h2>
        {pending.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีข้อมูลรอตรวจ ส่งลิงก์เช็กอินได้จากหน้าการจองหรือหน้าสัญญาเช่า", "Nothing to review. Send a check-in link from a booking or a lease.")}</p>}
        {pending.map((s) => <Sub key={s.id} s={s} lang={lang} />)}
      </section>

      {unknown.length > 0 && (
        <form id="nationality" action={setNationalityAction} className="space-y-2">
          <h2 className="font-semibold">{t("รอระบุสัญชาติ", "Nationality needed")} ({unknown.length})</h2>
          <p className="rounded-xl bg-soft p-3 text-sm">{t("คนกลุ่มนี้ยังไม่มีสัญชาติในระบบ ระบบจะไม่เดาให้ และยังไม่นับเป็นรายการ ตม.30 เลือกคนที่ถูกต้องแล้วกดยืนยันสัญชาติ คนไทยจะหายจากหน้านี้ ส่วนคนต่างชาติจะย้ายไปอยู่ในรายการต้องแจ้ง ตม.30",
            "These people have no nationality yet. The system does not guess it and does not count them as TM.30 reports. Tick the right people and confirm: Thai people leave this page, foreigners move to the TM.30 list.")}</p>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" id="nat-all" className="size-5 accent-[var(--sage)]" data-check-all="nat" />{t("เลือกทั้งหมด", "Select all")}</label>
          {unknown.map((r) => <Item key={r.stay_id + r.guest_id} r={r} lang={lang} pick group="nat" />)}
          <div className="card grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <select name="nat" className="field" defaultValue="THA" aria-label={t("สัญชาติ", "Nationality")}>
              {NATIONALITIES.map(([code, th, en]) => <option key={code} value={code}>{lang === "en" ? en : th} ({code})</option>)}
              <option value="other">{t("อื่น ๆ (พิมพ์รหัส 3 ตัว)", "Other (type 3-letter code)")}</option>
            </select>
            <input name="other" maxLength={3} className="field uppercase" placeholder={t("รหัส 3 ตัว เช่น LAO", "3 letters, e.g. LAO")} aria-label={t("รหัสสัญชาติอื่น", "Other nationality code")} />
            <button className="btn-primary">{t("ยืนยันสัญชาติคนที่เลือก", "Confirm for selected")}</button>
          </div>
          <CheckAll />
        </form>
      )}

      {(recentPeople ?? []).length > 0 && (
        <details id="recent-nationality" className="card text-sm">
          <summary className="cursor-pointer font-medium">{t("สัญชาติที่ตั้งไว้ใน 7 วันล่าสุด (แก้ได้ถ้าติ๊กผิด)", "Nationalities set in the last 7 days (fix a wrong tick)")} ({(recentPeople ?? []).length})</summary>
          <ul className="mt-2 divide-y divide-line">
            {(recentPeople ?? []).sort((a, b) => a.full_name.localeCompare(b.full_name)).map((g) => (
              <li key={g.id} className="space-y-1 py-2">
                <div className="flex justify-between gap-2"><span>{g.full_name}</span><b>{g.nationality ?? "-"}</b></div>
                <NationalityEdit guestId={g.id} current={g.nationality} back="/tm30" lang={lang} />
              </li>
            ))}
          </ul>
        </details>
      )}

      <form action="/tm30/export" method="get" className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-semibold">{t("ต้องแจ้ง", "To report")} ({open.length})</h2>
          {open.some((r) => r.status !== "waiting_info") && <button className="btn text-sm">{t("คัดลอกข้อมูลคนที่เลือก", "Copy selected")}</button>}
        </div>
        {open.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีรายการค้าง", "Nothing pending")}</p>}
        {open.map((r) => <Item key={r.stay_id + r.guest_id} r={r} lang={lang} pick />)}
      </form>

      {waiting.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("แจ้งแล้ว รอแนบหลักฐาน", "Reported, file needed")} ({waiting.length})</h2>
          {waiting.map((r) => <Item key={r.stay_id + r.guest_id} r={r} lang={lang} />)}
        </section>
      )}

      {done.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("แจ้งแล้ว (14 วันล่าสุด)", "Reported (last 14 days)")}</h2>
          {done.map((r) => <Item key={r.stay_id + r.guest_id} r={r} lang={lang} file={!!r.evidence_path || withFile.has(`${r.stay_id}/${r.guest_id}`)} />)}
        </section>
      )}

      {subs.some((s) => s.status !== "submitted") && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-medium">{t("ข้อมูลเช็กอินที่ตรวจแล้ว", "Reviewed check-ins")}</summary>
          <ul className="mt-2 divide-y divide-line">
            {subs.filter((s) => s.status !== "submitted").map((s) => (
              <li key={s.id} className="flex justify-between gap-2 py-1.5">
                <span>{t("ห้อง", "Room")} {s.room} · {s.guests.length} {t("คน", "people")} · {dt(s.submitted_at, lang)}</span>
                <span className={s.status === "approved" ? "text-sage" : "text-bad"}>{s.status === "approved" ? t("ยืนยันแล้ว", "Approved") : `${t("ไม่ผ่าน", "Rejected")}: ${s.reject_reason ?? ""}`}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {photos && (
        <section data-photo-status className="card space-y-2 text-sm">
          <h2 className="font-semibold">{t("รูปพาสปอร์ตที่เก็บไว้", "Passport photos kept")} ({photos.total})</h2>
          <p className="text-mute">{t(`หลักฐาน ตม.30 ที่เก็บไว้ ${photos.results} ไฟล์ รูปพาสปอร์ตลบเอง ${photos.photo_days} วันหลังเช็กเอาต์ หลักฐานลบเอง ${photos.result_days} วันหลังเช็กเอาต์`, `TM.30 results kept: ${photos.results}. Passport photos are deleted ${photos.photo_days} days after check-out, results after ${photos.result_days} days.`)}
            {photos.next_on ? ` ${t("ไฟล์ถัดไปครบกำหนด", "Next one due")} ${fmtDate(photos.next_on, lang, { dateStyle: "medium" })}` : ""}</p>
          {!photos.auto && <p className="text-warn">{t("การลบอัตโนมัติยังไม่ได้เปิดในฐานข้อมูลนี้ เจ้าของต้องกดลบเองเมื่อครบกำหนด", "Automatic deletion is not switched on in this database. The owner must delete due photos by hand.")}</p>}
          {photos.overdue > 0 && <p className="text-bad">{t(`มีไฟล์เลยกำหนดลบ ${photos.overdue} ไฟล์`, `${photos.overdue} file(s) past the delete date`)}</p>}
          {prop.role === "owner" && (photos.overdue > 0 || (photos.next_on !== null && photos.next_on <= today)) && (
            <form action={purgePhotosAction}><button className="btn w-full">{t("ลบไฟล์ที่ครบกำหนดตอนนี้", "Delete due files now")}</button></form>
          )}
        </section>
      )}

      {can(prop, "settings") && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-medium">{t("ลิงก์เว็บไซต์ที่ใช้แจ้ง ตม.30", "TM.30 reporting website link")}</summary>
          <form action={setPortalAction} className="mt-2 space-y-2">
            <p className="text-xs text-mute">{t("วางลิงก์ของระบบที่คุณใช้แจ้งจริง (คัดลอกจากเบราว์เซอร์) ระบบจะไม่เดาลิงก์ให้", "Paste the link of the official system you actually use. The system does not guess it.")}</p>
            <input name="url" type="url" className="field" placeholder="https://" defaultValue={p?.tm30_portal_url ?? ""} aria-label={t("ลิงก์เว็บไซต์แจ้ง ตม.30", "TM.30 website link")} />
            <button className="btn w-full">{t("บันทึกลิงก์", "Save link")}</button>
          </form>
        </details>
      )}
    </div>
  );
}

function Sub({ s, lang }: { s: Submission; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const idk = (k: string) => k === "thai_id" ? t("บัตรประชาชน", "Thai ID") : t("พาสปอร์ต", "Passport");
  return (
    <div className="card space-y-2 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-medium">{t("ห้อง", "Room")} {s.room} · {s.kind === "monthly" ? t("รายเดือน", "Monthly") : t("รายวัน", "Daily")}</div>
          <div className="text-xs text-mute">{t("ส่งเมื่อ", "Sent")} {dt(s.submitted_at, lang)}{s.arrival_date ? ` · ${t("มาถึง", "Arriving")} ${fmtDate(s.arrival_date, lang)} ${s.arrival_time ?? ""}` : ""}</div>
        </div>
        <Link href={s.lease_id ? `/monthly/lease/${s.lease_id}` : `/bookings/${s.reservation_id}`} className="shrink-0 text-xs text-sage">{t("ดูการจอง ›", "Open ›")}</Link>
      </div>
      <ul className="space-y-2">
        {s.guests.map((g) => (
          <li key={g.id} className="rounded-xl border border-line p-2">
            <div className="font-medium">{[g.first_name, g.middle_name, g.last_name].filter(Boolean).join(" ")} {g.is_primary && <span className="text-xs text-mute">({t("ผู้เข้าพักหลัก", "main guest")})</span>}</div>
            <div className="text-xs text-mute">
              {g.nationality} · {idk(g.id_kind)} •••{g.id_last4}
              {g.birth_date ? ` · ${t("เกิด", "Born")} ${fmtDate(g.birth_date, lang)}` : ""}
              {g.entry_date ? ` · ${t("เข้าไทย", "Entered")} ${fmtDate(g.entry_date, lang)}` : ""}
              {g.issuing_country ? ` · ${t("ออกโดย", "Issued by")} ${g.issuing_country}` : ""}{g.visa_type ? ` · ${g.visa_type}` : ""}{g.arrival_card_no ? ` · TDAC ${g.arrival_card_no}` : ""}
            </div>
            {g.doc_file_id && <ViewPhoto file={g.doc_file_id} lang={lang} />}
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-2 gap-2">
        <form action={reviewCheckinAction}>
          <input type="hidden" name="submission" value={s.id} /><input type="hidden" name="approve" value="1" />
          <button className="btn-primary w-full">{t("ข้อมูลถูกต้อง ยืนยัน", "Looks right, approve")}</button>
        </form>
        <details>
          <summary className="btn w-full cursor-pointer list-none text-center">{t("ไม่ผ่าน", "Reject")}</summary>
          <form action={reviewCheckinAction} className="mt-2 space-y-2">
            <input type="hidden" name="submission" value={s.id} /><input type="hidden" name="approve" value="0" />
            <input name="reason" required className="field" placeholder={t("เหตุผล เช่น รูปไม่ชัด", "Reason, e.g. photo unclear")} aria-label={t("เหตุผล", "Reason")} />
            <button className="btn w-full">{t("ยืนยันไม่ผ่าน", "Confirm reject")}</button>
          </form>
        </details>
      </div>
      <p className="text-xs text-mute">{t("เมื่อยืนยัน ระบบจะเพิ่มทุกคนเข้าการจอง และเตรียมข้อมูล ตม.30 ให้โดยไม่ต้องพิมพ์ซ้ำ", "Approving adds everyone to the stay and prepares TM.30 data without re-typing.")}</p>
    </div>
  );
}

function Item({ r, lang, pick, group, file }: { r: Tm30Person; lang: "th" | "en"; pick?: boolean; group?: string; file?: boolean }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const st = TM30_STATUS[r.status];
  return (
    <div className="card flex gap-3 text-sm">
      {pick && <input type="checkbox" name="g" value={r.guest_id} data-group={group} disabled={r.status === "waiting_info"} className="mt-1 size-5 shrink-0 accent-[var(--sage)]" aria-label={t("เลือก", "Select")} />}
      <Link href={`/tm30/${r.stay_id}/${r.guest_id}`} className="block min-w-0 flex-1 space-y-1">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="font-medium">{r.full_name} <span className="text-mute">{r.nationality ?? t("(ยังไม่ทราบสัญชาติ)", "(nationality unknown)")}</span></div>
            <div className="text-xs text-mute">{r.kind === "monthly" ? t("รายเดือน", "Monthly") : t("รายวัน", "Daily")} · {t("ห้อง", "Room")} {r.room} · {fmtDate(r.check_in, lang)}{r.check_out ? ` → ${fmtDate(r.check_out, lang)}` : ""}</div>
          </div>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${st[2]}`}>{lang === "en" ? st[1] : st[0]}</span>
        </div>
        {r.status === "need_nationality"
          ? <div className="text-mute">{t("ยังไม่ทราบว่าต้องแจ้ง ตม.30 หรือไม่", "Not known yet whether TM.30 applies")}</div>
          : r.status === "awaiting_result"
          ? <div className="text-warn">{t("แตะเพื่อแนบผลการแจ้ง", "Tap to attach the result")}</div>
          : r.status !== "reported"
          ? <div className={r.status === "overdue" ? "text-bad" : "text-mute"}>⏱ {dueText(r.due_at, lang)}</div>
          : <div className="text-mute">{r.reference_no ? `${t("เลขอ้างอิง", "Reference")} ${r.reference_no}` : r.reported_at ? dt(r.reported_at, lang) : ""}{!file && <span className="text-warn"> · {t("ยังไม่มีไฟล์หลักฐาน", "no evidence file")}</span>}</div>}
        {!["reported", "need_nationality", "awaiting_result"].includes(r.status) && (r.missing ?? []).length > 0 && (
          <div className="text-xs text-warn">{t("ขาด", "Missing")}: {missingText(r.missing, lang)}</div>
        )}
      </Link>
    </div>
  );
}

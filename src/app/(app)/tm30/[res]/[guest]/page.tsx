import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate } from "@/lib/booking";
import { markReportedAction, removeDocAction, saveInfoAction } from "../../actions";
import { AddDoc } from "../../AddDoc";
import { DocPair } from "../../DocPair";
import { ViewPhoto } from "../../ViewPhoto";
import { RevealPassport } from "../../RevealPassport";
import { DOC_STATUS, TM30_STATUS, dt, dueText, missingText, who, type DocDetail } from "../../lib";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function Tm30Guest({ params, searchParams }: PageProps<"/tm30/[res]/[guest]">) {
  const { res, guest } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "tm30")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30", "You don't have TM.30 permission")}</p>;
  if (!UUID.test(res) || !UUID.test(guest)) notFound();
  const { data } = await supabase.rpc("guest_doc_detail", { p_stay: res, p_guest: guest });
  if (!data) notFound();
  const r = data as DocDetail;
  const thai = r.nationality === "THA";
  const ds = DOC_STATUS[r.doc_status];
  const passport = r.docs.find((d) => d.kind === "passport"), result = r.docs.find((d) => d.kind === "tm30"), others = r.docs.filter((d) => d.kind === "other");
  const day = (v: string) => fmtDate(v, lang, { dateStyle: "medium" });
  const st = TM30_STATUS[r.status];
  const { data: p } = await supabase.from("properties").select("tm30_portal_url").eq("id", prop.property_id).single();
  const evidenceUrl = r.evidence_path ? (await supabase.storage.from("tm30").createSignedUrl(r.evidence_path, 300)).data?.signedUrl : null;
  const nowLocal = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" }).format(new Date()).replace(" ", "T");
  const today = todayInBangkok();
  const missing = r.missing ?? [];
  const sex = r.gender === "M" ? t("ชาย", "Male") : r.gender === "F" ? t("หญิง", "Female") : r.gender === "X" ? t("ไม่ระบุ", "Unspecified") : "-";

  return (
    <div className="space-y-4">
      <Link href="/tm30" className="text-sm text-sage">← {t("ตม.30", "TM.30")}</Link>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{r.full_name}</h1>
          <p className="text-sm text-mute">{r.kind === "monthly" ? t("รายเดือน", "Monthly") : t("รายวัน", "Daily")} · {t("ห้อง", "Room")} {r.room} · {fmtDate(r.check_in, lang, { dateStyle: "medium" })}{r.check_out ? ` → ${fmtDate(r.check_out, lang, { dateStyle: "medium" })}` : ""}</p>
        </div>
        <span data-doc-status={r.doc_status} className={`shrink-0 rounded-full px-3 py-1 text-sm ${ds[2]}`}>{lang === "en" ? ds[1] : ds[0]}</span>
      </div>
      <Notice sp={sp} lang={lang} />

      {!thai && (
        <section className="card space-y-3 text-sm" id="docs">
          <h2 className="font-semibold">{t("เอกสารของรอบการพักนี้", "Documents of this stay")}</h2>
          <dl className="divide-y divide-line">
            <Row k={t("สัญชาติ", "Nationality")} v={r.reported_as?.nationality ?? r.nationality ?? "-"} />
            <Row k={t("เลขพาสปอร์ต", "Passport no.")} v={(r.reported_as?.passport_last4 ?? r.passport_last4) ? <span className="font-mono">•••••{r.reported_as?.passport_last4 ?? r.passport_last4}</span> : "-"} />
            {r.booking_ref && <Row k={r.kind === "monthly" ? t("เลขที่สัญญา", "Lease no.") : t("รหัสการจอง", "Booking code")} v={r.booking_ref} />}
            <Row k={t("รูปพาสปอร์ต", "Passport photo")} v={passport ? (passport.has_file ? `✓ ${dt(passport.created_at, lang)}` : t(`ลบตามกำหนดแล้ว ${passport.purged_at ? day(passport.purged_at.slice(0, 10)) : ""}`, `Deleted on schedule ${passport.purged_at ? day(passport.purged_at.slice(0, 10)) : ""}`)) : t("ยังไม่มี", "None yet")} />
            <Row k={t("หลักฐาน ตม.30", "TM.30 result")} v={result ? (result.has_file ? `✓ ${dt(result.created_at, lang)}` : t("ลบตามกำหนดแล้ว", "Deleted on schedule"))
              : evidenceUrl ? <a href={evidenceUrl} target="_blank" rel="noopener noreferrer" className="text-sage underline">{t("เปิดไฟล์เดิม", "Open the earlier file")}</a> : t("ยังไม่มี", "None yet")} />
            <Row k={t("แจ้งสำเร็จเมื่อ", "Reported at")} v={r.reported_at ? dt(r.reported_at, lang) : "-"} />
            <Row k={t("เลขอ้างอิง", "Reference")} v={r.reference_no ?? "-"} />
            <Row k={t("ผู้ดำเนินการ", "Recorded by")} v={r.reported_at ? who(r.operator, lang) : "-"} />
          </dl>
          {r.doc_status === "review" && (
            <p data-review className="rounded-xl bg-bad-bg p-3 text-bad">{!r.nationality ? t("ยังไม่ทราบสัญชาติ ระบุในข้อ 1 ก่อน", "The nationality is not known yet. Set it in part 1.")
              : r.pending ? <Link href="/tm30#inbox" className="underline">{t("แขกส่งข้อมูลเช็กอินออนไลน์มาแล้ว รอตรวจที่หน้า ตม.30", "The guest sent an online check-in. Review it on the TM.30 page.")}</Link>
              : t("วันที่แจ้งอยู่ก่อนวันเข้าพัก ตรวจว่าหลักฐานเป็นของรอบนี้หรือไม่", "The report is dated before check-in. Check that the result is for this stay.")}</p>
          )}
          <DocPair stay={r.stay_id} guest={r.guest_id} lang={lang}
            passport={passport?.has_file ? { id: passport.id, mask: [], shared: false } : null}
            result={result?.has_file ? { id: result.id, mask: result.mask, shared: result.shared } : null}
            caption={`${r.full_name} · ${t("ห้อง", "Room")} ${r.room ?? "-"} · ${day(r.check_in)}${r.check_out ? ` – ${day(r.check_out)}` : ""}`}
            fileName={`${r.check_in}_${r.room ?? ""}_${r.full_name.replace(/[^\p{L}\p{N}]+/gu, "-")}_Passport-TM30.pdf`} />
          {r.nationality && <Link href={`/tm30/attach?stay=${r.stay_id}&guest=${r.guest_id}`} className={r.confirmed_at && result ? "btn w-full" : "btn-primary w-full"}>
            {result ? t("เปลี่ยนหลักฐาน ตม.30", "Replace the TM.30 result") : t("แนบหลักฐาน ตม.30", "Attach the TM.30 result")}</Link>}
          <details className="rounded-xl border border-line p-3" open={!passport}>
            <summary className="cursor-pointer font-medium">{t("เพิ่มหรือเปลี่ยนเอกสาร", "Add or change documents")}</summary>
            <div className="mt-2 space-y-3">
              <AddDoc stay={r.stay_id} guest={r.guest_id} kind="passport" has={passport?.has_file} lang={lang} />
              <details><summary className="cursor-pointer text-sage">{t("เพิ่มเอกสารอื่นเฉพาะที่จำเป็น", "Add another document, only if needed")}</summary><div className="mt-2"><AddDoc stay={r.stay_id} guest={r.guest_id} kind="other" lang={lang} /></div></details>
              {prop.role === "owner" && r.docs.some((d) => d.has_file) && (
                <details><summary className="cursor-pointer text-sage">{t("ลบไฟล์ที่แนบผิด (เจ้าของเท่านั้น)", "Remove a wrong file (owner only)")}</summary>
                  <form action={removeDocAction} className="mt-2 space-y-2">
                    <input type="hidden" name="res" value={r.stay_id} /><input type="hidden" name="guest" value={r.guest_id} />
                    <select name="doc" className="field" aria-label={t("ไฟล์ที่จะลบ", "File to remove")}>{r.docs.filter((d) => d.has_file).map((d) => <option key={d.id} value={d.id}>{d.kind === "passport" ? t("รูปพาสปอร์ต", "Passport photo") : d.kind === "tm30" ? t("หลักฐาน ตม.30", "TM.30 result") : d.label}</option>)}</select>
                    <input name="reason" required maxLength={200} className="field" placeholder={t("เหตุผล เช่น แนบผิดคน", "Reason, e.g. wrong person")} aria-label={t("เหตุผล", "Reason")} />
                    <p className="text-xs text-warn">{t("ลบถาวร กู้คืนในระบบไม่ได้ ถ้าลบหลักฐาน ตม.30 สถานะจะกลับเป็นรอแนบหลักฐาน", "Deleted for good. Removing a TM.30 result sets the status back to file needed.")}</p>
                    <button className="btn w-full text-bad">{t("ลบไฟล์นี้", "Remove this file")}</button>
                  </form></details>
              )}
            </div>
          </details>
          {others.length > 0 && <ul className="divide-y divide-line">{others.map((d) => <li key={d.id} className="flex justify-between gap-2 py-1.5"><span>{d.label}</span>{d.has_file ? <ViewPhoto doc={d.id} lang={lang} /> : <span className="text-mute">{t("ลบตามกำหนดแล้ว", "Deleted on schedule")}</span>}</li>)}</ul>}
          {passport?.delete_on && <p className="text-xs text-mute">{t(`รูปพาสปอร์ตจะถูกลบเอง ${day(passport.delete_on)}`, `The passport photo is deleted on ${day(passport.delete_on)}`)}</p>}
        </section>
      )}
      {r.other_stays.length > 0 && (
        <details className="card text-sm" data-other-stays>
          <summary className="cursor-pointer font-medium">{t("การพักรอบอื่นของคนนี้", "Other stays of this person")} ({r.other_stays.length})</summary>
          <ul className="mt-2 divide-y divide-line">{r.other_stays.map((o) => <li key={o.stay_id + o.guest_id}><Link href={`/tm30/${o.stay_id}/${o.guest_id}`} className="flex justify-between gap-2 py-2">
            <span>{t("ห้อง", "Room")} {o.room ?? "-"} · {day(o.check_in)}</span><span className="text-mute">{DOC_STATUS[o.doc_status][lang === "en" ? 1 : 0]} ›</span></Link></li>)}</ul>
        </details>
      )}

      <section className="card space-y-1 text-sm">
        <div className="flex justify-between"><span className="text-mute">{r.kind === "monthly" ? t("วันรับกุญแจ", "Key hand-over") : t("เช็กอินจริง", "Actual check-in")}</span><span>{r.arrived_at ? dt(r.arrived_at, lang) : t("ยังไม่เข้าพัก", "Not arrived yet")}</span></div>
        <div className="flex justify-between"><span className="text-mute">{t("สถานะ ตม.30", "TM.30 status")}</span><span>{thai ? t("ไม่ต้องแจ้ง", "Not needed") : lang === "en" ? st[1] : st[0]}</span></div>
        <div className="flex justify-between"><span className="text-mute">{t("ต้องแจ้งภายใน", "Report by")}</span><span>{r.due_at ? dt(r.due_at, lang) : "-"}</span></div>
        {r.status !== "reported" && r.status !== "awaiting_result" && !thai && <p className={r.status === "overdue" ? "font-medium text-bad" : "text-mute"}>⏱ {dueText(r.due_at, lang)}</p>}
        <Link href={r.kind === "monthly" ? `/monthly/lease/${r.stay_id}` : `/bookings/${r.stay_id}`} className="text-sage">{r.kind === "monthly" ? t("ดูสัญญาเช่า ›", "Open lease ›") : t("ดูการจอง ›", "Open booking ›")}</Link>
      </section>

      <section className="card space-y-3 text-sm">
        <h2 className="font-semibold">{t("1. ข้อมูลสำหรับแจ้ง", "1. Details to report")}</h2>
        {missing.length > 0 && r.status !== "reported" && (
          <p data-missing className="rounded-xl bg-warn-bg p-3 text-warn">{t("ยังขาด", "Still missing")}: {missingText(missing, lang)}</p>
        )}
        <dl className="divide-y divide-line">
          <Row k={t("ชื่อ", "First name")} v={r.first_name ?? "-"} />
          {r.middle_name && <Row k={t("ชื่อกลาง", "Middle name")} v={r.middle_name} />}
          <Row k={t("นามสกุล", "Last name")} v={r.last_name ?? (r.no_last_name ? t("ไม่มีในพาสปอร์ต", "None in passport") : "-")} />
          <Row k={t("เพศ", "Gender")} v={sex} />
          <Row k={t("วันเกิด", "Birth date")} v={r.birth_date ? fmtDate(r.birth_date, lang, { dateStyle: "medium" }) : "-"} />
          <Row k={t("เลขหนังสือเดินทาง", "Passport no.")} v={<RevealPassport guest={r.guest_id} last4={r.passport_last4} lang={lang} />} />
          <Row k={t("สัญชาติ", "Nationality")} v={r.nationality ?? "-"} />
          <Row k={t("ประเภทวีซ่า", "Visa type")} v={r.visa_type ?? "-"} />
          <Row k={t("วันที่เดินทางเข้า", "Entry date")} v={r.entry_date ? fmtDate(r.entry_date, lang, { dateStyle: "medium" }) : "-"} />
          <Row k={t("ด่านที่เข้า", "Point of entry")} v={r.point_of_entry ?? "-"} />
          <Row k={t("เลข TDAC / ตม.6", "TDAC / TM.6 no.")} v={r.arrival_card_no ?? "-"} />
          <Row k={t("อยู่ได้ถึง", "Permitted until")} v={r.stay_permitted_until ? fmtDate(r.stay_permitted_until, lang, { dateStyle: "medium" }) : "-"} />
        </dl>
        <details open={missing.length > 0 && r.status !== "reported"} className="rounded-xl border border-line p-3">
          <summary className="cursor-pointer font-medium">{t("แก้ไขข้อมูล", "Edit details")}</summary>
          <form action={saveInfoAction} className="mt-2 space-y-2">
            <input type="hidden" name="res" value={r.stay_id} /><input type="hidden" name="kind" value={r.kind} /><input type="hidden" name="guest" value={r.guest_id} />
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="first_name">{t("ชื่อ (ตามพาสปอร์ต)", "First name (as in passport)")}</label>
                <input id="first_name" name="first_name" maxLength={80} className="field" autoComplete="off" defaultValue={r.first_name ?? ""} /></div>
              <div><label className="label" htmlFor="middle_name">{t("ชื่อกลาง (ถ้ามี)", "Middle name (if any)")}</label>
                <input id="middle_name" name="middle_name" maxLength={80} className="field" autoComplete="off" defaultValue={r.middle_name ?? ""} /></div>
              <div className="col-span-2"><label className="label" htmlFor="last_name">{t("นามสกุล", "Last name")}</label>
                <input id="last_name" name="last_name" maxLength={80} className="field" autoComplete="off" defaultValue={r.last_name ?? ""} />
                <label className="mt-1 flex items-center gap-2 text-xs"><input type="checkbox" name="no_last_name" value="1" className="size-5 accent-[var(--sage)]" defaultChecked={r.no_last_name ?? false} />
                  {t("พาสปอร์ตไม่มีนามสกุล (เว้นช่องนามสกุลว่างไว้)", "The passport has no last name (leave the box empty)")}</label></div>
              <div><label className="label" htmlFor="gender">{t("เพศ", "Gender")}</label>
                <select id="gender" name="gender" className="field" defaultValue={r.gender ?? ""}>
                  <option value="">-</option><option value="M">{t("ชาย", "Male")}</option><option value="F">{t("หญิง", "Female")}</option><option value="X">{t("ไม่ระบุ", "Unspecified")}</option>
                </select></div>
              <div><label className="label" htmlFor="birth_date">{t("วันเกิด", "Birth date")}</label>
                <input id="birth_date" name="birth_date" type="date" min="1900-01-01" max={today} className="field" defaultValue={r.birth_date ?? ""} /></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="nationality">{t("สัญชาติ (3 ตัวอักษร)", "Nationality (3 letters)")}</label>
                <input id="nationality" name="nationality" maxLength={3} className="field uppercase" placeholder="DEU" defaultValue={r.nationality ?? ""} /></div>
              <div><label className="label" htmlFor="issuing_country">{t("ประเทศที่ออกพาสปอร์ต", "Issuing country")}</label>
                <input id="issuing_country" name="issuing_country" maxLength={3} className="field uppercase" placeholder="DEU" defaultValue={r.issuing_country ?? ""} /></div>
            </div>
            <div><label className="label" htmlFor="passport_no">{t("เลขหนังสือเดินทาง", "Passport number")}</label>
              <input id="passport_no" name="passport_no" className="field uppercase" autoComplete="off"
                placeholder={r.passport_last4 ? t(`บันทึกแล้ว •••${r.passport_last4} (เว้นว่าง = ใช้เลขเดิม)`, `Saved •••${r.passport_last4} (blank = keep)`) : ""} />
              <p className="text-xs text-mute">{t("เก็บแบบเข้ารหัส แสดงเฉพาะ 4 ตัวท้าย", "Stored encrypted; only the last 4 are shown")}</p></div>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="visa_type">{t("ประเภทวีซ่า", "Visa type")}</label>
                <input id="visa_type" name="visa_type" className="field" placeholder={t("เช่น ยกเว้นวีซ่า", "e.g. Visa exempt")} defaultValue={r.visa_type ?? ""} /></div>
              <div><label className="label" htmlFor="entry_date">{t("วันที่เดินทางเข้า", "Entry date")}</label>
                <input id="entry_date" name="entry_date" type="date" max={today} className="field" defaultValue={r.entry_date ?? ""} /></div>
              <div><label className="label" htmlFor="point_of_entry">{t("ด่านที่เข้า", "Point of entry")}</label>
                <input id="point_of_entry" name="point_of_entry" className="field" placeholder={t("เช่น สุวรรณภูมิ", "e.g. Suvarnabhumi")} defaultValue={r.point_of_entry ?? ""} /></div>
              <div><label className="label" htmlFor="arrival_card_no">{t("เลข TDAC / ตม.6", "TDAC / TM.6 no.")}</label>
                <input id="arrival_card_no" name="arrival_card_no" className="field uppercase" defaultValue={r.arrival_card_no ?? ""} /></div>
              <div><label className="label" htmlFor="stay_permitted_until">{t("อยู่ได้ถึง", "Permitted until")}</label>
                <input id="stay_permitted_until" name="stay_permitted_until" type="date" min={addDays(today, -400)} className="field" defaultValue={r.stay_permitted_until ?? ""} /></div>
            </div>
            <button className="btn-primary w-full">{t("บันทึกข้อมูล", "Save details")}</button>
          </form>
        </details>
      </section>

      <section className="card space-y-3 text-sm">
        <h2 className="font-semibold">{t("2. แจ้งในระบบของ ตม.", "2. Report on the official system")}</h2>
        <p className="text-mute">{t("กรอกข้อมูลด้านบนในเว็บไซต์ของ ตม. ด้วยตัวเอง เมื่อแจ้งสำเร็จจะได้เลขอ้างอิงหรือใบตอบรับ", "Enter the details above on the Immigration website yourself. You get a reference number or receipt when done.")}</p>
        {p?.tm30_portal_url
          ? <a href={p.tm30_portal_url} target="_blank" rel="noopener noreferrer" className="btn w-full">{t("เปิดเว็บไซต์แจ้ง ตม.30 ›", "Open the TM.30 website ›")}</a>
          : <Link href="/tm30" className="text-sage">{t("ยังไม่ได้ใส่ลิงก์เว็บไซต์ ใส่ได้ที่หน้า ตม.30", "Add the website link on the TM.30 page")}</Link>}
      </section>

      {!thai && r.nationality && <section className="card space-y-3 text-sm">
        <h2 className="font-semibold">{t("3. บันทึกผลการแจ้ง", "3. Record the result")}</h2>
        <Link href={`/tm30/attach?stay=${r.stay_id}&guest=${r.guest_id}`} className="btn w-full">{t("มีหลักฐานแล้ว แนบไฟล์", "I have the result: attach it")}</Link>
        <details className="rounded-xl border border-line p-3">
          <summary className="cursor-pointer font-medium">{r.reported_at ? t("แก้วันเวลาหรือเลขอ้างอิง", "Correct the time or reference") : t("แจ้งแล้ว แต่ยังไม่มีไฟล์", "Reported, but no file yet")}</summary>
          <form action={markReportedAction} className="mt-2 space-y-2">
            <input type="hidden" name="res" value={r.stay_id} /><input type="hidden" name="guest" value={r.guest_id} />
            <div><label className="label" htmlFor="reported_at">{t("วันเวลาที่แจ้ง", "Reported at")}</label>
              <input id="reported_at" name="reported_at" type="datetime-local" className="field" required max={nowLocal}
                defaultValue={r.reported_at ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" }).format(new Date(r.reported_at)).replace(" ", "T") : nowLocal} /></div>
            <div><label className="label" htmlFor="reference">{t("เลขอ้างอิง (ถ้ามี)", "Reference number (if any)")}</label>
              <input id="reference" name="reference" maxLength={100} className="field" defaultValue={r.reference_no ?? ""} autoComplete="off" /></div>
            {!r.confirmed_at && <p className="text-xs text-mute">{t("สถานะจะเป็น \"แจ้งแล้ว รอแนบหลักฐาน\" จนกว่าจะแนบผลการแจ้งจริง", "The status stays “Reported, file needed” until the official result is attached")}</p>}
            <button className="btn w-full">{t("บันทึก", "Save")}</button>
          </form>
        </details>
      </section>}
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-3 py-1.5"><dt className="text-mute">{k}</dt><dd className="text-right">{v}</dd></div>;
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate } from "@/lib/booking";
import { confirmAction, saveInfoAction } from "../../actions";
import { RevealPassport } from "../../RevealPassport";
import { TM30_STATUS, dt, dueText, missingText, type Tm30Person } from "../../lib";

export default async function Tm30Guest({ params, searchParams }: PageProps<"/tm30/[res]/[guest]">) {
  const { res, guest } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "tm30")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30", "You don't have TM.30 permission")}</p>;
  const { data } = await supabase.rpc("tm30_people", { p_property: prop.property_id, p_from: "2000-01-01" });
  const r = ((data ?? []) as Tm30Person[]).find((x) => x.stay_id === res && x.guest_id === guest);
  if (!r) notFound();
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
        <span className={`shrink-0 rounded-full px-3 py-1 text-sm ${st[2]}`}>{lang === "en" ? st[1] : st[0]}</span>
      </div>
      <Notice sp={sp} lang={lang} />

      <section className="card space-y-1 text-sm">
        <div className="flex justify-between"><span className="text-mute">{r.kind === "monthly" ? t("วันรับกุญแจ", "Key hand-over") : t("เช็กอินจริง", "Actual check-in")}</span><span>{r.arrived_at ? dt(r.arrived_at, lang) : t("ยังไม่เข้าพัก", "Not arrived yet")}</span></div>
        <div className="flex justify-between"><span className="text-mute">{t("ต้องแจ้งภายใน", "Report by")}</span><span>{r.due_at ? dt(r.due_at, lang) : "-"}</span></div>
        {r.status !== "reported" && <p className={r.status === "overdue" ? "font-medium text-bad" : "text-mute"}>⏱ {dueText(r.due_at, lang)}</p>}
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

      <section className="card space-y-3 text-sm">
        <h2 className="font-semibold">{t("3. บันทึกผลการแจ้ง", "3. Record the result")}</h2>
        {r.confirmed_at && (
          <div className="rounded-xl bg-sage2 p-3">
            ✓ {t("แจ้งแล้ว เลขอ้างอิง", "Reported, reference")} <b>{r.reference_no}</b> · {r.reported_at ? dt(r.reported_at, lang) : ""}
            {evidenceUrl && <a href={evidenceUrl} target="_blank" rel="noopener noreferrer" className="ml-2 text-sage underline">{t("ดูหลักฐาน", "View evidence")}</a>}
            {!r.evidence_path && <p className="mt-1 text-warn">{t("รายการนี้บันทึกไว้โดยยังไม่มีไฟล์หลักฐาน แนบเพิ่มได้ที่ \"แก้ไขผลการแจ้ง\"", "Recorded without an evidence file. Add it under “Correct the record”.")}</p>}
          </div>
        )}
        <details open={!r.confirmed_at} className="rounded-xl border border-line p-3">
          <summary className="cursor-pointer font-medium">{r.confirmed_at ? t("แก้ไขผลการแจ้ง", "Correct the record") : t("ยืนยันว่าแจ้งแล้ว", "Confirm reported")}</summary>
          <form action={confirmAction} className="mt-2 space-y-2">
            <input type="hidden" name="res" value={r.stay_id} /><input type="hidden" name="kind" value={r.kind} /><input type="hidden" name="guest" value={r.guest_id} />
            <div><label className="label" htmlFor="reference">{t("เลขอ้างอิงจากระบบ ตม. (จำเป็น)", "Official reference number (required)")}</label>
              <input id="reference" name="reference" className="field" required defaultValue={r.reference_no ?? ""} autoComplete="off" /></div>
            <div><label className="label" htmlFor="reported_at">{t("วันเวลาที่แจ้ง", "Reported at")}</label>
              <input id="reported_at" name="reported_at" type="datetime-local" className="field" required max={nowLocal}
                defaultValue={r.reported_at ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" }).format(new Date(r.reported_at)).replace(" ", "T") : nowLocal} /></div>
            <div><label className="label" htmlFor="evidence">{r.evidence_path
              ? t("ภาพหน้าจอหรือ PDF ใบตอบรับ (เว้นว่าง = ใช้ไฟล์เดิม)", "Screenshot or PDF of the confirmation (blank = keep the current file)")
              : t("ภาพหน้าจอหรือ PDF ใบตอบรับ (จำเป็น)", "Screenshot or PDF of the confirmation (required)")}</label>
              <input id="evidence" name="evidence" type="file" accept="image/*,application/pdf" className="field py-2" required={!r.evidence_path} />
              <p className="text-xs text-mute">{t("ระบบจะขึ้น \"แจ้งแล้ว\" เมื่อมีทั้งเลขอ้างอิงและไฟล์หลักฐานเท่านั้น", "Shown as reported only with both the reference number and the evidence file")}</p></div>
            <button className="btn-primary w-full">{t("บันทึกว่าแจ้งแล้ว", "Save as reported")}</button>
          </form>
        </details>
      </section>
    </div>
  );
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-3 py-1.5"><dt className="text-mute">{k}</dt><dd className="text-right">{v}</dd></div>;
}

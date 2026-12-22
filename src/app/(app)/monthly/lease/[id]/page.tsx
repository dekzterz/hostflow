import Link from "next/link";
import { Icon } from "@/components/Icon";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { NewLink } from "@/components/NewLink";
import { DOC_COLS, RoomDocuments, type RoomDoc } from "@/components/RoomDocuments";
import { NationalityEdit } from "../../../tm30/NationalityEdit";
import { LinkList } from "@/components/LinkList";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { PAY_KIND, PAY_METHOD, label } from "@/lib/money";
import { BILL_STATUS, DEPOSIT_ENTRY, DEPOSIT_KIND, LEASE_STATUS, monthName, nowMs, pick } from "@/lib/rent";
import {
  billLinkAction, checkinLinkAction, depositAction, depositReverseAction, leasePaymentAction, moveOutAction, noticeAction,
  receiptAction, renewLeaseAction, revokeBillLinkAction, revokeCheckinLinkAction, voidLeasePaymentAction,
} from "../../actions";
import { attachContractAction, leaseFactsAction, leaseRulesAction, removeContractAction, tenantAddressAction } from "../../actions2b";

export default async function LeasePage({ params, searchParams }: PageProps<"/monthly/lease/[id]">) {
  const { id } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const now = nowMs();
  const back = `/monthly/lease/${id}`;
  const fin = can(prop, "finance_view"), edit = can(prop, "finance_edit"), ppl = can(prop, "guests"), tm = can(prop, "tm30");

  const { data: l } = await supabase.from("leases")
    .select("id,lease_no,status,start_date,end_date,move_out_date,monthly_rent,deposit_amount,due_day,water_mode,water_flat,water_per_person,electric_unit_price,common_fee,prorate_mode,prorate_daily_rate,occupants,pending_fields,note,moved_in_at,rooms(code),lease_occupants(is_primary,guests(id,full_name,phone,nationality))")
    .eq("id", id).maybeSingle();
  if (!l) notFound();
  const [{ data: bills }, { data: pays }, { data: dep }, { data: ledger }, { data: blinks }, { data: clinks }] = await Promise.all([
    fin ? supabase.from("invoice_balances").select("invoice_id,invoice_no,period_month,kind,status,total,paid,balance,due_date,overdue,source").eq("lease_id", id).order("period_month", { ascending: false }) : Promise.resolve({ data: [] }),
    fin ? supabase.from("payments").select("id,kind,method,amount,received_on,reference,note,voided_at,void_reason,deposit_offset").eq("lease_id", id).order("received_on", { ascending: false }) : Promise.resolve({ data: [] }),
    fin ? supabase.from("deposit_balances").select("kind,balance,received,deducted,refunded,forfeited").eq("lease_id", id) : Promise.resolve({ data: [] }),
    fin ? supabase.from("deposit_ledger").select("id,kind,entry,delta,entry_date,note,reverses_id").eq("lease_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
    fin ? supabase.from("bill_links").select("id,expires_at,revoked_at,opened_at,created_at").eq("lease_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
    tm ? supabase.from("checkin_links").select("id,expires_at,revoked_at,submissions,max_submissions,created_at").eq("lease_id", id).order("created_at", { ascending: false }) : Promise.resolve({ data: [] }),
  ]);
  const contracts = can(prop, "contracts");
  const [{ data: rules }, { data: terms }, { data: files }, { data: presets }, { data: propRow }] = await Promise.all([
    supabase.rpc("lease_rules", { p_lease: id }),
    supabase.from("lease_terms").select("id,term_no,kind,start_date,end_date,monthly_rent,deposit_amount,note").eq("lease_id", id).order("term_no", { ascending: false }),
    contracts ? supabase.from("lease_files").select("id,term_id,file_id,file_name,uploaded_at,removed_at,removed_reason").eq("lease_id", id).order("uploaded_at", { ascending: false }) : Promise.resolve({ data: [] }),
    fin ? supabase.from("deposit_deduction_presets").select("id,name_th,name_en,amount").eq("active", true).order("sort") : Promise.resolve({ data: [] }),
    supabase.from("properties").select("early_exit_forfeit").eq("id", prop.property_id).single(),
  ]);
  const ru = (rules ?? {}) as Record<string, string | number | null>;
  const pending = new Set((l.pending_fields ?? []) as string[]);
  const termEnd = (terms ?? [])[0]?.end_date ?? l.end_date;
  const early = !!propRow?.early_exit_forfeit && !!termEnd && termEnd > today;
  const SRC: Record<string, [string, string]> = { lease: ["สัญญานี้", "this lease"], room: ["ห้อง", "room"], property: ["อาคาร", "building"] };
  const WM: Record<string, [string, string]> = { flat: ["เหมาจ่าย", "flat"], per_person: ["ต่อคน", "per person"], metered: ["ตามมิเตอร์", "metered"], none: ["ไม่คิด", "none"] };
  const PM: Record<string, [string, string]> = { days: ["ตามสัดส่วนวัน", "by days"], daily_rate: ["อัตรารายวัน", "daily rate"], none: ["เต็มเดือน", "full month"] };
  const pend = <span className="rounded-full bg-warn-bg px-2 py-0.5 text-xs text-warn">{t("รอยืนยัน", "To confirm")}</span>;
  // no evidence for this money yet: say so plainly, never show 0
  const unknown = <span className="rounded-full bg-warn-bg px-2 py-0.5 text-xs text-warn">{t("ยังไม่ทราบ", "Unknown")}</span>;
  const payIds = (pays ?? []).map((p) => p.id);
  const { data: rcpts } = payIds.length
    ? await supabase.from("receipts").select("id,payment_id,number,language").is("voided_at", null).in("payment_id", payIds)
    : { data: [] as { id: string; payment_id: string; number: string; language: string }[] };
  const room = (l.rooms as unknown as { code: string } | null)?.code;
  const { data: roomDocs } = contracts && room
    ? await supabase.from("room_documents").select(DOC_COLS).eq("property_id", prop.property_id).eq("room_code", room).is("removed_at", null)
    : { data: [] };
  const occ = (l.lease_occupants as unknown as { is_primary: boolean; guests: { id: string; full_name: string; phone: string | null; nationality: string | null } | null }[]) ?? [];
  const open = (bills ?? []).filter((b) => b.status === "issued" || b.status === "partial");
  const owed = open.reduce((a, b) => a + Number(b.balance), 0);
  const reversed = new Set((ledger ?? []).map((e) => e.reverses_id).filter(Boolean));
  const rcpt = new Map((rcpts ?? []).map((r) => [r.payment_id, r]));
  const active = l.status === "active" || l.status === "notice";
  const idem = crypto.randomUUID();
  const depTotal = (dep ?? []).reduce((a, d) => a + Number(d.balance), 0);

  return (
    <div className="space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ผังห้องพักและจัดการบิล", "Room board and bills")}</Link>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{t("ห้อง", "Room")} {room}</h1>
          <p className="text-sm text-mute">{l.lease_no} · ฿{fmtMoney(l.monthly_rent)}/{t("เดือน", "month")} · {t("ครบกำหนดวันที่", "due day")} {l.due_day}</p>
        </div>
        <span className={`rounded-full px-2 py-1 text-xs ${LEASE_STATUS[l.status][2]}`}>{pick(LEASE_STATUS, l.status, lang)}</span>
      </div>
      <Notice sp={sp} lang={lang} />
      <NewLink lang={lang} />

      <section className="card space-y-1 text-sm">
        {ppl && occ.map((o) => o.guests && (
          <div key={o.guests.id} className="space-y-1">
            <div className="flex justify-between gap-2">
              <span><b>{o.guests.full_name}</b>{o.is_primary ? "" : ` (${t("ผู้พักร่วม", "co-tenant")})`}</span>
              <span className="text-mute">{o.guests.nationality ?? t("ยังไม่ระบุสัญชาติ", "nationality not set")}{o.guests.phone ? ` · ${o.guests.phone}` : ""}</span>
            </div>
            <NationalityEdit guestId={o.guests.id} current={o.guests.nationality} back={`/monthly/lease/${l.id}`} lang={lang} />
          </div>
        ))}
        <div className="text-mute">
          {pending.has("start_date") ? <>{t("วันเริ่ม", "Start")} {pend}</> : fmtDate(l.start_date, lang, { dateStyle: "medium" })} → {l.move_out_date ? fmtDate(l.move_out_date, lang, { dateStyle: "medium" }) : l.end_date ? fmtDate(l.end_date, lang, { dateStyle: "medium" }) : t("รายเดือนต่อเนื่อง", "rolling")}
          {l.end_date && l.end_date < today && active ? <> · <span className="rounded-full bg-warn-bg px-2 py-0.5 text-xs text-warn" data-expired-occupied>{t("มีผู้พัก รอยืนยันการต่อสัญญา", "Occupied, renewal to confirm")}</span></> : ""}
        </div>
        <div className="text-mute">
          {t("ผู้พัก", "People")}: {pending.has("occupants") || l.occupants == null ? pend : l.occupants} · {t("เงินประกันตามสัญญา", "Agreed deposit")}: {pending.has("deposit_amount") ? unknown : `฿${fmtMoney(l.deposit_amount)}`}
          {" · "}{t("ได้รับจริง", "Received")}: {pending.has("deposit_received") ? unknown : t("ดูหัวข้อเงินประกัน", "see Deposit")}
        </div>
        {l.note && <div className="text-mute">{l.note}</div>}
      </section>

      {contracts && room && (
        <section className="card space-y-2" id="documents">
          <h2 className="font-semibold"><Icon name="clip" className="inline size-[1.1em] align-[-0.15em]" /> {t(`เอกสารสัญญาเช่า ห้อง ${room}`, `Rental contracts, room ${room}`)}</h2>
          <RoomDocuments room={room} docs={(roomDocs ?? []) as RoomDoc[]} back={back} leaseId={id} />
        </section>
      )}


      <section className="card space-y-2 text-sm" id="rules">
        <h2 className="font-semibold">{t("กฎคิดเงินของสัญญานี้", "Billing rules for this lease")}</h2>
        <ul className="space-y-0.5 text-mute">
          <li>{t("ค่าน้ำ", "Water")}: {pick(WM, String(ru.water_mode ?? "flat"), lang)}
            {ru.water_mode === "per_person" ? ` ${ru.water_per_person ?? "?"} × ${ru.occupants ?? "?"} ${t("คน", "people")}` : ru.water_mode === "flat" ? ` ฿${ru.water_flat ?? "?"}` : ""} ({pick(SRC, String(ru.water_mode_src), lang)})</li>
          <li>{t("ค่าไฟ", "Electricity")}: ฿{ru.electric_unit_price ?? "?"}/{t("หน่วย", "unit")} ({pick(SRC, String(ru.electric_src), lang)}) · {t("ส่วนกลาง", "Common")}: ฿{ru.common_fee ?? 0} ({pick(SRC, String(ru.common_src), lang)})</li>
          <li>{t("เศษเดือน", "Part month")}: {pick(PM, String(ru.prorate_mode ?? "days"), lang)}{ru.prorate_mode === "daily_rate" ? ` ฿${ru.prorate_daily_rate ?? "?"}/${t("วัน", "day")}` : ""} ({pick(SRC, String(ru.prorate_src), lang)}) · {t("ครบกำหนดวันที่", "Due day")} {l.due_day}</li>
        </ul>
        {ppl && edit && (
          <details>
            <summary className="cursor-pointer text-sage">{t("แก้กฎเฉพาะสัญญานี้ / จำนวนผู้พัก", "Change this lease's rules / people")}</summary>
            <form action={leaseRulesAction} className="mt-2 grid grid-cols-2 gap-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
              <div><label className="label" htmlFor="occupants">{t("จำนวนผู้พัก", "People")}</label><input id="occupants" name="occupants" type="number" min={1} max={20} className="field" defaultValue={l.occupants ?? ""} /></div>
              <div><label className="label" htmlFor="due_day">{t("ครบกำหนดวันที่", "Due day")}</label><input id="due_day" name="due_day" type="number" min={1} max={28} className="field" defaultValue={l.due_day} /></div>
              <div><label className="label" htmlFor="water_mode">{t("ค่าน้ำ", "Water")}</label>
                <select id="water_mode" name="water_mode" className="field" defaultValue={l.water_mode ?? ""}>
                  <option value="">{t("ตามห้อง/อาคาร", "Room / building")}</option>{Object.keys(WM).map((k) => <option key={k} value={k}>{pick(WM, k, lang)}</option>)}</select></div>
              <div><label className="label" htmlFor="water_per_person">{t("ค่าน้ำต่อคน", "Per person")}</label><input id="water_per_person" name="water_per_person" inputMode="decimal" className="field" defaultValue={l.water_per_person ?? ""} placeholder={t("ว่าง = ตามห้อง/อาคาร", "blank = default")} /></div>
              <div><label className="label" htmlFor="water_flat">{t("ค่าน้ำเหมาจ่าย", "Water flat")}</label><input id="water_flat" name="water_flat" inputMode="decimal" className="field" defaultValue={l.water_flat ?? ""} placeholder={t("ว่าง = ตามห้อง/อาคาร", "blank = default")} /></div>
              <div><label className="label" htmlFor="electric_unit_price">{t("ค่าไฟ/หน่วย", "Electricity / unit")}</label><input id="electric_unit_price" name="electric_unit_price" inputMode="decimal" className="field" defaultValue={l.electric_unit_price ?? ""} placeholder={t("ว่าง = ตามห้อง/อาคาร", "blank = default")} /></div>
              <div><label className="label" htmlFor="common_fee">{t("ส่วนกลาง", "Common fee")}</label><input id="common_fee" name="common_fee" inputMode="decimal" className="field" defaultValue={l.common_fee ?? ""} placeholder={t("ว่าง = ตามห้อง/อาคาร", "blank = default")} /></div>
              <div><label className="label" htmlFor="prorate_mode">{t("เศษเดือน", "Part month")}</label>
                <select id="prorate_mode" name="prorate_mode" className="field" defaultValue={l.prorate_mode ?? ""}>
                  <option value="">{t("ตามห้อง/อาคาร", "Room / building")}</option>{Object.keys(PM).map((k) => <option key={k} value={k}>{pick(PM, k, lang)}</option>)}</select></div>
              <div className="col-span-2"><label className="label" htmlFor="prorate_daily_rate">{t("อัตรารายวัน (เศษเดือน)", "Daily rate (part month)")}</label><input id="prorate_daily_rate" name="prorate_daily_rate" inputMode="decimal" className="field" defaultValue={l.prorate_daily_rate ?? ""} placeholder={t("ว่าง = ตามห้อง/อาคาร", "blank = default")} /></div>
              <button className="btn-primary col-span-2">{t("บันทึก (มีผลกับบิลร่างที่คำนวณใหม่และบิลเดือนต่อไป)", "Save (applies to recalculated drafts and next bills)")}</button>
            </form>
          </details>
        )}
        {prop.role === "owner" && active && (
          <details>
            <summary className="cursor-pointer text-sage">{t("แก้ข้อเท็จจริงตามหลักฐาน (วันเริ่ม ค่าเช่า เงินประกัน)", "Correct facts from evidence (start, rent, deposit)")}</summary>
            <form action={leaseFactsAction} className="mt-2 grid grid-cols-2 gap-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
              <input type="hidden" name="start_date_was" value={l.start_date} /><input type="hidden" name="end_date_was" value={l.end_date ?? ""} />
              <input type="hidden" name="monthly_rent_was" value={String(Number(l.monthly_rent))} /><input type="hidden" name="deposit_amount_was" value={String(Number(l.deposit_amount))} />
              <div><label className="label" htmlFor="f_start">{t("วันเริ่มสัญญา", "Start date")}</label><input id="f_start" name="start_date" type="date" className="field" defaultValue={l.start_date} /></div>
              <div><label className="label" htmlFor="f_end">{t("วันสิ้นสุด", "End date")}</label><input id="f_end" name="end_date" type="date" className="field" defaultValue={l.end_date ?? ""} /></div>
              <div><label className="label" htmlFor="f_rent">{t("ค่าเช่า", "Rent")}</label><input id="f_rent" name="monthly_rent" inputMode="decimal" className="field" defaultValue={String(Number(l.monthly_rent))} /></div>
              <div><label className="label" htmlFor="f_dep">{t("เงินประกันตามสัญญา", "Agreed deposit")}</label><input id="f_dep" name="deposit_amount" inputMode="decimal" className="field" defaultValue={String(Number(l.deposit_amount))} /></div>
              {pending.has("start_date") && <label className="col-span-2 flex items-center gap-2"><input type="checkbox" name="confirm" value="start_date" className="size-5" />{t("ยืนยันวันเริ่มนี้ตามหลักฐาน", "Confirm this start date")}</label>}
              {pending.has("deposit_amount") && <label className="col-span-2 flex items-center gap-2"><input type="checkbox" name="confirm" value="deposit_amount" className="size-5" />{t("ยืนยันเงินประกันนี้ตามหลักฐาน", "Confirm this deposit")}</label>}
              <input name="reason" className="field col-span-2" required placeholder={t("หลักฐาน เช่น สัญญาลงนาม 1 ต.ค. 69", "Evidence, e.g. signed contract")} aria-label={t("หลักฐาน", "Evidence")} />
              <button className="btn col-span-2">{t("บันทึก (เก็บประวัติเดิมไว้ใน Audit Log)", "Save (old values kept in the audit log)")}</button>
            </form>
          </details>
        )}
      </section>

      {(ppl || fin) && (
        <section className="card space-y-2 text-sm" id="contract-docs">
          <h2 className="font-semibold">{t("สัญญาและเอกสาร", "Contracts and documents")}</h2>
          <ul className="divide-y divide-line">
            {(terms ?? []).map((tm2) => (
              <li key={tm2.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{tm2.kind === "renewal" ? t("ต่อสัญญา", "Renewal") : t("สัญญาเช่า", "Lease")} #{tm2.term_no} · {pending.has("start_date") && tm2.kind === "original" ? t("วันเริ่มรอยืนยัน", "start to confirm") : fmtDate(tm2.start_date, lang, { dateStyle: "medium" })} – {tm2.end_date ? fmtDate(tm2.end_date, lang, { dateStyle: "medium" }) : t("ต่อเนื่อง", "rolling")} · ฿{fmtMoney(tm2.monthly_rent)}</span>
                  {ppl && <span className="flex gap-2 text-xs">
                    <Link className="text-sage underline" href={`/doc/lease/${tm2.id}?lang=th`}>PDF ไทย</Link>
                    <Link className="text-sage underline" href={`/doc/lease/${tm2.id}?lang=en`}>PDF EN</Link></span>}
                </div>
                {(files ?? []).filter((f2) => f2.term_id === tm2.id).map((f2) => (
                  <div key={f2.id} className={`flex flex-wrap items-center gap-2 text-xs ${f2.removed_at ? "opacity-50" : ""}`}>
                    <Icon name="clip" className="inline size-[1.1em] align-[-0.15em]" /> {f2.removed_at ? <span className="line-through">{f2.file_name ?? t("ไฟล์สัญญา", "contract file")}</span> : <a className="text-sage underline" href={`/api/file/${f2.file_id}`} target="_blank" rel="noopener">{f2.file_name ?? t("ไฟล์สัญญา", "contract file")}</a>}
                    <span className="text-mute">{fmtDate(f2.uploaded_at.slice(0, 10), lang)}</span>
                    {f2.removed_at ? <span className="text-mute">{t("ซ่อนแล้ว", "hidden")}: {f2.removed_reason}</span> : prop.role === "owner" && (
                      <details><summary className="cursor-pointer text-bad">{t("ซ่อนไฟล์", "Hide")}</summary>
                        <form action={removeContractAction} className="mt-1 flex gap-1"><input type="hidden" name="back" value={back} /><input type="hidden" name="file" value={f2.id} />
                          <input name="reason" className="field min-h-8" required placeholder={t("เหตุผล", "Reason")} aria-label={t("เหตุผล", "Reason")} /><button className="btn min-h-8">OK</button></form></details>
                    )}
                  </div>
                ))}
                {contracts && (
                  <form action={attachContractAction} className="flex flex-wrap items-center gap-2 text-xs">
                    <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} /><input type="hidden" name="term" value={tm2.id} />
                    <input type="file" name="file" accept="application/pdf,image/jpeg,image/png,image/webp" required className="max-w-56 text-xs" aria-label={t("ไฟล์สัญญาที่ลงนาม", "Signed contract file")} />
                    <button className="btn min-h-8 px-2">{t("แนบสัญญาที่ลงนามแล้ว", "Attach signed copy")}</button>
                  </form>
                )}
              </li>
            ))}
          </ul>
          {contracts && <p className="text-xs text-mute">{t("ไฟล์เข้ารหัสเก็บในฐานข้อมูล เปิดได้เฉพาะเจ้าของหรือผู้ที่ได้รับสิทธิ์ สัญญา ทุกการเปิดถูกบันทึก (PDF/รูป ไม่เกิน 10 MB)", "Files are encrypted in the database; only the owner or people with the contracts permission can open them. Every open is logged. PDF/image up to 10 MB.")}</p>}
          {fin && <div className="flex gap-3 text-xs"><Link className="text-sage underline" href={`/doc/deposit/${id}?lang=th`}>{t("ใบคืนเงินประกัน (ไทย)", "Deposit refund (Thai)")}</Link><Link className="text-sage underline" href={`/doc/deposit/${id}?lang=en`}>{t("ใบคืนเงินประกัน (EN)", "Deposit refund (EN)")}</Link></div>}
          {ppl && occ.filter((o) => o.is_primary && o.guests).map((o) => (
            <details key={o.guests!.id}>
              <summary className="cursor-pointer text-xs text-sage">{t("ที่อยู่ผู้เช่า (พิมพ์ในสัญญา เก็บแบบเข้ารหัส)", "Tenant address (printed on the contract, stored encrypted)")}</summary>
              <form action={tenantAddressAction} className="mt-1 flex gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="guest" value={o.guests!.id} />
                <input name="address" className="field" maxLength={400} placeholder={t("ที่อยู่ตามบัตร (ว่าง = ลบ)", "Address (blank = remove)")} aria-label={t("ที่อยู่", "Address")} />
                <button className="btn shrink-0">{t("บันทึก", "Save")}</button>
              </form>
            </details>
          ))}
        </section>
      )}
      {fin && (
        <section className="card space-y-2 text-sm" id="bills">
          <div className="flex justify-between"><h2 className="font-semibold">{t("บิล", "Bills")}</h2>{owed > 0 && <b className="text-warn">{t("ค้างรวม", "Owed")} ฿{fmtMoney(owed)}</b>}</div>
          {prop.role === "owner" && room && <Link href={`/monthly/history?room=${encodeURIComponent(room)}`} className="block text-xs text-sage underline">{t(`ดูบิลเก่าของห้อง ${room} (จาก Excel)`, `Old bills of room ${room} (from Excel)`)}</Link>}
          {(bills ?? []).length === 0 ? <p className="text-mute">{t("ยังไม่มีบิล ออกบิลได้ที่ จัดการค่าเช่าประจำเดือน", "No bills yet. Make them in Monthly rent.")}</p> : (
            <ul className="divide-y divide-line">
              {(bills ?? []).map((b) => (
                <li key={b.invoice_id}>
                  <Link href={`/monthly/bill/${b.invoice_id}`} className="flex items-center justify-between gap-2 py-2">
                    <span>{b.period_month ? monthName(b.period_month.slice(0, 7), lang) : b.kind}{b.invoice_no ? ` · ${b.invoice_no}` : ""}{b.source === "import" ? ` · ${t("นำเข้า", "imported")}` : ""}</span>
                    <span className="text-right">
                      <span className={`rounded-full px-2 py-0.5 text-xs ${BILL_STATUS[b.status][2]}`}>{b.overdue ? t("เลยกำหนด", "Overdue") : pick(BILL_STATUS, b.status, lang)}</span>
                      <span className="block">฿{fmtMoney(b.total)}{Number(b.balance) > 0 && b.status !== "draft" && b.status !== "void" ? ` · ${t("ค้าง", "owes")} ฿${fmtMoney(b.balance)}` : ""}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {edit && open.length > 0 && (
        <form action={leasePaymentAction} className="card space-y-3 text-sm" id="pay">
          <h2 className="font-semibold">{t("รับเงินค่าเช่า", "Record a payment")}</h2>
          <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} /><input type="hidden" name="idem" value={idem} />
          <fieldset className="space-y-1">
            <legend className="label">{t("ชำระบิลไหน (ไม่เลือก = บิลเก่าสุดก่อน)", "Which bills (none = oldest first)")}</legend>
            {open.map((b) => (
              <label key={b.invoice_id} className="flex items-center gap-2"><input type="checkbox" name="invoice_ids" value={b.invoice_id} className="size-5" />
                {b.period_month ? monthName(b.period_month.slice(0, 7), lang) : b.invoice_no} · {t("ค้าง", "owes")} ฿{fmtMoney(b.balance)}</label>
            ))}
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label" htmlFor="amount">{t("จำนวนเงิน", "Amount")}</label><input id="amount" name="amount" inputMode="decimal" className="field" defaultValue={owed.toFixed(2)} required /></div>
            <div><label className="label" htmlFor="received_on">{t("วันที่ได้รับ", "Received on")}</label><input id="received_on" name="received_on" type="date" className="field" defaultValue={today} max={today} required /></div>
            <div><label className="label" htmlFor="method">{t("ช่องทาง", "Method")}</label>
              <select id="method" name="method" className="field">{["transfer", "promptpay", "cash", "other"].map((m) => <option key={m} value={m}>{label(PAY_METHOD, m, lang)}</option>)}</select></div>
            <div><label className="label" htmlFor="reference">{t("อ้างอิง", "Reference")}</label><input id="reference" name="reference" className="field" /></div>
          </div>
          <p className="text-xs text-mute">{t("รับเงินบางส่วนได้ ยอดที่เหลือจะยังค้างอยู่ในบิล รับเกินยอดค้างไม่ได้", "Part payments are fine; the rest stays owed. You can't take more than is owed.")}</p>
          <button className="btn-primary w-full">{t("บันทึกการรับเงิน", "Save payment")}</button>
        </form>
      )}

      {fin && (pays ?? []).length > 0 && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">{t("ประวัติเงินเข้า-ออก", "Money history")}</h2>
          <ul className="divide-y divide-line">
            {(pays ?? []).map((p) => {
              const r = rcpt.get(p.id);
              return (
                <li key={p.id} className={`py-2 ${p.voided_at ? "opacity-60" : ""}`}>
                  <div className="flex justify-between gap-2">
                    <span className={p.voided_at ? "line-through" : ""}>
                      {p.deposit_offset ? t("หักจากเงินประกัน", "From deposit") : p.kind === "deposit" ? t("รับเงินประกัน", "Deposit received") : p.kind === "refund" ? t("คืนเงิน", "Refund") : label(PAY_KIND, p.kind, lang)}
                      {" · "}{fmtDate(p.received_on, lang)}{p.deposit_offset ? "" : ` · ${label(PAY_METHOD, p.method, lang)}`}
                    </span>
                    <b>{p.kind === "refund" ? "−" : ""}฿{fmtMoney(p.amount)}</b>
                  </div>
                  {p.voided_at && <div className="text-xs text-bad">{t("ยกเลิก", "Voided")}: {p.void_reason}</div>}
                  {!p.voided_at && edit && !p.deposit_offset && p.kind !== "refund" && (
                    <div className="mt-1 flex flex-wrap items-center gap-2">
                      {r ? <Link className="text-xs text-sage underline" href={`/receipt/${r.id}?lang=${r.language}`}>{t("ใบเสร็จ", "Receipt")} {r.number}</Link> : (
                        <details>
                          <summary className="cursor-pointer text-xs text-sage">{t("ออกใบเสร็จ", "Issue receipt")}</summary>
                          <form action={receiptAction} className="mt-1 grid grid-cols-2 gap-2">
                            <input type="hidden" name="back" value={back} /><input type="hidden" name="payment" value={p.id} />
                            <input name="issued_on" type="date" className="field min-h-9" defaultValue={today} max={today} aria-label={t("วันที่ใบเสร็จ", "Receipt date")} />
                            <select name="lang" className="field min-h-9" aria-label={t("ภาษา", "Language")}><option value="th">ไทย</option><option value="en">English</option></select>
                            <input name="reason" className="field col-span-2 min-h-9" placeholder={t("เหตุผล (ถ้าลงวันที่ย้อนหลัง)", "Reason (if backdated)")} />
                            <button className="btn col-span-2 min-h-9">{t("ออกใบเสร็จ", "Issue")}</button>
                          </form>
                        </details>
                      )}
                      {p.kind === "payment" && (
                        <details>
                          <summary className="cursor-pointer text-xs text-bad">{t("ยกเลิกรายการ", "Void")}</summary>
                          <form action={voidLeasePaymentAction} className="mt-1 flex gap-2">
                            <input type="hidden" name="back" value={back} /><input type="hidden" name="payment" value={p.id} />
                            <input name="reason" className="field min-h-9" placeholder={t("เหตุผล", "Reason")} required aria-label={t("เหตุผล", "Reason")} />
                            <button className="btn min-h-9 text-bad">{t("ยกเลิก", "Void")}</button>
                          </form>
                        </details>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {fin && (
        <section className="card space-y-2 text-sm" id="deposit">
          <div className="flex justify-between"><h2 className="font-semibold">{t("เงินประกัน (ไม่ใช่รายได้)", "Deposit (not income)")}</h2>{pending.has("deposit_received") && (dep ?? []).length === 0 ? unknown : <b>฿{fmtMoney(depTotal)}</b>}</div>
          <p className="text-xs text-mute">{t("ตามสัญญา", "Agreed")} {pending.has("deposit_amount") ? unknown : `฿${fmtMoney(l.deposit_amount)}`}{pending.has("deposit_received") && (dep ?? []).length === 0 ? <> · {t("ได้รับจริง", "Received")} {unknown}</> : null}{(dep ?? []).map((d) => ` · ${pick(DEPOSIT_KIND, d.kind, lang)} ${t("รับ", "in")} ${fmtMoney(d.received)} ${t("หัก", "ded.")} ${fmtMoney(Number(d.deducted) + Number(d.forfeited ?? 0))} ${t("คืน", "ref.")} ${fmtMoney(d.refunded)}`).join("")}</p>
          {(ledger ?? []).length > 0 && (
            <ul className="divide-y divide-line">
              {(ledger ?? []).map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span>{pick(DEPOSIT_ENTRY, e.entry, lang)} · {pick(DEPOSIT_KIND, e.kind, lang)} · {fmtDate(e.entry_date, lang)}{e.note ? ` · ${e.note}` : ""}</span>
                  <span className="flex items-center gap-2">
                    <b className={Number(e.delta) < 0 ? "text-warn" : ""}>{Number(e.delta) > 0 ? "+" : "−"}฿{fmtMoney(Math.abs(Number(e.delta)))}</b>
                    {edit && e.entry !== "reversal" && e.entry !== "forfeit" && !reversed.has(e.id) && (
                      <details className="text-xs">
                        <summary className="cursor-pointer text-bad">{t("ยกเลิก", "Undo")}</summary>
                        <form action={depositReverseAction} className="mt-1 flex gap-1">
                          <input type="hidden" name="back" value={back} /><input type="hidden" name="entry" value={e.id} />
                          <input name="reason" className="field min-h-9" placeholder={t("เหตุผล", "Reason")} required aria-label={t("เหตุผล", "Reason")} />
                          <button className="btn min-h-9">OK</button>
                        </form>
                      </details>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {edit && (
            <details>
              <summary className="cursor-pointer text-sage">{t("รับ / หัก / คืน เงินประกัน", "Receive / deduct / refund")}</summary>
              <form action={depositAction} className="mt-2 grid grid-cols-2 gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} /><input type="hidden" name="idem" value={idem} />
                <select name="op" className="field" aria-label={t("รายการ", "Action")}>
                  <option value="receive">{t("รับเงินประกัน", "Receive")}</option>
                  <option value="charge">{t("หักค่าทำความสะอาด/ค่าเสียหาย (ไม่ต้องมีบิล)", "Cleaning / damage charge (no bill)")}</option>
                  <option value="deduct">{t("หักชำระบิล (ต้องเลือกบิล)", "Deduct to a bill (choose bill)")}</option>
                  <option value="refund">{t("คืนผู้เช่า", "Refund")}</option>
                  <option value="forfeit">{t("ยึดเป็นรายได้", "Keep as income")}</option>
                </select>
                <select name="kind" className="field" aria-label={t("ประเภท", "Type")}>{Object.keys(DEPOSIT_KIND).map((k) => <option key={k} value={k}>{pick(DEPOSIT_KIND, k, lang)}</option>)}</select>
                <input name="amount" inputMode="decimal" className="field" placeholder={t("จำนวนเงิน", "Amount")} required aria-label={t("จำนวนเงิน", "Amount")} />
                <input name="date" type="date" className="field" defaultValue={today} max={today} aria-label={t("วันที่", "Date")} />
                <select name="method" className="field" aria-label={t("ช่องทาง", "Method")}>{["transfer", "cash", "promptpay", "other"].map((m) => <option key={m} value={m}>{label(PAY_METHOD, m, lang)}</option>)}</select>
                <select name="invoice_id" className="field" aria-label={t("บิล (เมื่อหักชำระ)", "Bill (for a deduction)")}>
                  <option value="">{t("บิล (เมื่อหักชำระ)", "Bill (for deduction)")}</option>
                  {open.map((b) => <option key={b.invoice_id} value={b.invoice_id}>{b.invoice_no} · ฿{fmtMoney(b.balance)}</option>)}
                </select>
                <input name="note" list="ded-presets" className="field col-span-2" placeholder={t("หมายเหตุ / เหตุผล", "Note / reason")} />
                <datalist id="ded-presets">{(presets ?? []).map((x) => <option key={x.id} value={`${lang === "en" && x.name_en ? x.name_en : x.name_th} ${x.amount}`} />)}</datalist>
                {(presets ?? []).length > 0 && <p className="col-span-2 text-xs text-mute">{t("รายการหักที่ใช้บ่อย", "Usual deductions")}: {(presets ?? []).map((x) => `${lang === "en" && x.name_en ? x.name_en : x.name_th} ฿${x.amount}`).join(" · ")} — {t("ระบบไม่หักเอง ต้องบันทึกทีละรายการ", "nothing is deducted by itself")}</p>}
                <button className="btn-primary col-span-2">{t("บันทึก", "Save")}</button>
              </form>
            </details>
          )}
        </section>
      )}

      {(tm || edit) && active && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">{t("ลิงก์สำหรับผู้เช่า", "Links for the tenant")}</h2>
          {tm && (
            <div className="space-y-2">
              <form action={checkinLinkAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="stay" value={id} /><input type="hidden" name="kind" value="monthly" />
                <div><label className="label" htmlFor="guests">{t("จำนวนคน", "People")}</label><input id="guests" name="guests" type="number" min={1} max={10} defaultValue={Math.max(1, occ.length)} className="field w-20" /></div>
                <div><label className="label" htmlFor="days">{t("ใช้ได้กี่วัน", "Valid days")}</label><input id="days" name="days" type="number" min={1} max={60} defaultValue={7} className="field w-20" /></div>
                <button className="btn">{t("สร้างลิงก์เช็กอิน (กรอกข้อมูลบัตร/พาสปอร์ต)", "Create check-in link")}</button>
              </form>
              <LinkList now={now} rows={clinks ?? []} back={back} action={revokeCheckinLinkAction} t={t} lang={lang} extra={(r) => `${r.submissions}/${r.max_submissions} ${t("ครั้ง", "sent")}`} />
            </div>
          )}
          {edit && (
            <div className="space-y-2 border-t border-line pt-3">
              <form action={billLinkAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
                <div><label className="label" htmlFor="bdays">{t("ใช้ได้กี่วัน", "Valid days")}</label><input id="bdays" name="days" type="number" min={1} max={365} defaultValue={120} className="field w-24" /></div>
                <button className="btn">{t("สร้างลิงก์ดูบิล + แนบสลิป", "Create bill link")}</button>
              </form>
              <p className="text-xs text-mute">{t("สร้างใหม่แล้วลิงก์เก่าของห้องนี้จะถูกยกเลิกอัตโนมัติ ผู้เช่าเห็นเฉพาะบิลของห้องตัวเอง", "A new link revokes the old one. The tenant sees only this room's bills.")}</p>
              <LinkList now={now} rows={blinks ?? []} back={back} action={revokeBillLinkAction} t={t} lang={lang} />
            </div>
          )}
        </section>
      )}

      {ppl && edit && active && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">{t("สัญญา", "Contract")}</h2>
          <details>
            <summary className="cursor-pointer text-sage">{t("ต่อสัญญา / ปรับค่าเช่า", "Renew / change rent")}</summary>
            <form action={renewLeaseAction} className="mt-2 grid grid-cols-2 gap-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
              <div><label className="label" htmlFor="r_end">{t("สิ้นสุดใหม่ (ว่าง = ต่อเนื่อง)", "New end (blank = rolling)")}</label><input id="r_end" name="end_date" type="date" className="field" /></div>
              <div><label className="label" htmlFor="r_rent">{t("ค่าเช่าใหม่ (ว่าง = เท่าเดิม)", "New rent (blank = same)")}</label><input id="r_rent" name="monthly_rent" inputMode="decimal" className="field" /></div>
              <input name="note" className="field col-span-2" placeholder={t("หมายเหตุ", "Note")} aria-label={t("หมายเหตุ", "Note")} />
              <button className="btn col-span-2">{t("บันทึกการต่อสัญญา", "Save renewal")}</button>
            </form>
          </details>
          {l.status === "active" && (
            <details>
              <summary className="cursor-pointer text-sage">{t("ผู้เช่าแจ้งย้ายออก", "Tenant gives notice")}</summary>
              <form action={noticeAction} className="mt-2 flex gap-2">
                <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
                <input name="move_out_date" type="date" className="field" required aria-label={t("วันที่จะย้ายออก", "Planned move-out")} />
                <button className="btn shrink-0">{t("บันทึก", "Save")}</button>
              </form>
            </details>
          )}
          <details>
            <summary className="cursor-pointer text-bad">{t("ย้ายออก (คืนห้อง)", "Move out")}</summary>
            <form action={moveOutAction} className="mt-2 grid grid-cols-2 gap-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="lease" value={id} />
              <div className="col-span-2"><label className="label" htmlFor="mo_date">{t("วันที่ย้ายออกจริง", "Actual move-out date")}</label><input id="mo_date" name="move_out_date" type="date" className="field" defaultValue={l.move_out_date ?? today} required /></div>
              <div><label className="label" htmlFor="mo_e">{t("มิเตอร์ไฟวันออก", "Electric meter")}</label><input id="mo_e" name="read_electric" inputMode="decimal" className="field" /></div>
              <div><label className="label" htmlFor="mo_w">{t("มิเตอร์น้ำ", "Water meter")}</label><input id="mo_w" name="read_water" inputMode="decimal" className="field" /></div>
              <textarea name="inspection_note" className="field col-span-2 py-2" rows={2} placeholder={t("ผลตรวจห้อง (ความเสียหาย ของหาย)", "Room check (damage, missing items)")} aria-label={t("ผลตรวจห้อง", "Room check")} />
              {early && <p className="col-span-2 rounded-xl bg-warn-bg p-2 text-xs text-warn">{t("ยังไม่ครบกำหนดสัญญา: ตามสัญญา ผู้เช่าจะไม่ได้รับเงินประกันคืน ระบบไม่ยึดเงินเอง ให้เจ้าของตัดสินใจในหัวข้อเงินประกัน", "Before the term ends: by the contract the deposit is not returned. The system keeps nothing by itself; decide in the Deposit section.")}</p>}
              <button className="btn col-span-2 text-bad">{t("ยืนยันย้ายออก", "Confirm move-out")}</button>
              <p className="col-span-2 text-xs text-mute">{t("หลังย้ายออก: ออกบิลเดือนสุดท้าย (คิดค่าเช่าตามวัน) แล้วหัก/คืนเงินประกันในหัวข้อเงินประกัน", "After move-out: make the last bill (rent by days), then deduct/refund the deposit above.")}</p>
            </form>
          </details>
        </section>
      )}
    </div>
  );
}

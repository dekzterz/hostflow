import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { appEnv } from "@/lib/env";
import { contractClauses, enDate, thaiDate } from "@/lib/contract-template";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";

type Doc = {
  term: { id: string; lease_id: string; term_no: number; kind: string; start_date: string; end_date: string | null; monthly_rent: number; deposit_amount: number; signed_on: string | null; created_at: string };
  lease_no: string; room: string; floor: number | null;
  tenant: { full_name: string | null; address: string | null; nationality: string | null }; co_tenants: string[];
  rules: Record<string, string | number | null>;
  property: { name: string; legal_name: string | null; address: string | null; phone: string | null; landlord_name: string | null; landlord_address: string | null;
    place: string | null; notice_days: number; utility_notice_day: number | null; early_exit_forfeit: boolean; house_rules_th: string | null; house_rules_en: string | null };
};
const num = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number(v));

/** Lease contract or renewal for one term, Thai or English. Print → Save as PDF. Opening it is logged. */
export default async function LeaseDoc({ params, searchParams }: PageProps<"/doc/lease/[term]">) {
  const { term } = await params;
  const sp = await searchParams;
  const lang = sp.lang === "en" ? "en" : "th";
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const { supabase } = await requireUser();
  const { data, error } = await supabase.rpc("lease_doc", { p_term: term });
  if (error || !data) notFound();
  const d = data as Doc;
  const renewal = d.term.kind === "renewal";
  // facts imported without proof stay blank on the first contract until the owner confirms them
  const { data: lp } = await supabase.from("leases").select("pending_fields").eq("id", d.term.lease_id).maybeSingle();
  const pend = new Set<string>(!renewal && d.term.term_no === 1 ? (lp?.pending_fields ?? []) : []);
  const start = pend.has("start_date") ? null : d.term.start_date;
  const deposit = pend.has("deposit_amount") ? null : Number(d.term.deposit_amount);
  const signedOn = d.term.signed_on ?? start;
  const clauses = contractClauses({
    lang, renewal, room: d.room, floor: d.floor, tenant: d.tenant.full_name ?? "", tenantAddress: d.tenant.address, coTenants: d.co_tenants ?? [],
    landlord: d.property.landlord_name, landlordAddress: d.property.landlord_address, buildingName: d.property.legal_name ?? d.property.name,
    buildingAddress: d.property.address, place: d.property.place, termMonths: null, start, end: d.term.end_date,
    rent: Number(d.term.monthly_rent), deposit, dueDay: Number(d.rules.due_day ?? 5),
    waterMode: String(d.rules.water_mode ?? "flat"), waterFlat: num(d.rules.water_flat), waterPerPerson: num(d.rules.water_per_person),
    electric: num(d.rules.electric_unit_price), common: num(d.rules.common_fee), utilityNoticeDay: d.property.utility_notice_day,
    noticeDays: d.property.notice_days, earlyExitForfeit: d.property.early_exit_forfeit, signedOn,
  });
  const date = lang === "en" ? enDate : thaiDate;
  const blank = "………………………………………";
  const missing = [!d.property.landlord_name && t("ชื่อผู้ให้เช่า", "landlord name"), !d.tenant.address && t("ที่อยู่ผู้เช่า", "tenant address"),
    !d.rules.electric_unit_price && t("ค่าไฟ/หน่วย", "electricity rate"), !d.property.utility_notice_day && t("วันแจ้งค่าน้ำไฟ", "utility notice day"),
    !start && t("วันเริ่มสัญญา (รอยืนยัน)", "start date (to confirm)"), deposit === null && t("เงินประกัน (รอยืนยัน)", "deposit (to confirm)")].filter(Boolean);

  return (
    <main className="mx-auto w-full max-w-3xl flex-1 p-4 print:max-w-none print:p-0">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/monthly/lease/${d.term.lease_id}#contract-docs`} className="text-sm text-sage">← {t("กลับ", "Back")}</Link>
        <div className="ml-auto flex gap-2">
          <Link href={`/doc/lease/${term}?lang=${lang === "en" ? "th" : "en"}`} className="btn">{lang === "en" ? "ภาษาไทย" : "English"}</Link>
          <PrintButton label={t("พิมพ์ / บันทึกเป็น PDF", "Print / Save as PDF")} />
        </div>
        {missing.length > 0 && <p className="w-full rounded-xl bg-warn-bg p-2 text-xs text-warn">{t("ยังไม่มีข้อมูล (จะพิมพ์เป็นช่องว่าง)", "Missing (prints as a blank)")}: {missing.join(", ")} · {t("ตั้งค่าได้ที่ ตั้งค่าบิล และหน้าผู้เช่า", "set them in Billing settings and on the lease")}</p>}
      </div>
      <article className="paper relative overflow-hidden rounded-xl bg-white p-8 text-[15px] leading-7 text-[#222] shadow-sm print:rounded-none print:p-10 print:shadow-none">
        {appEnv === "demo" && <div aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center"><span className="-rotate-12 text-5xl font-bold text-red-600/20">{t("ตัวอย่าง (ทดลอง)", "SAMPLE (DEMO)")}</span></div>}
        <h1 className="text-center text-xl font-semibold">{renewal ? t("สัญญาเช่าห้องพัก (ต่อสัญญา)", "Room Rental Agreement (Renewal)") : t("สัญญาเช่าห้องพัก", "Room Rental Agreement")}</h1>
        <p className="text-right">{t("ทำที่", "Made at")} {d.property.place ?? d.property.legal_name ?? d.property.name}<br />{t("วันที่", "Date")} {signedOn ? date(signedOn) : blank}</p>
        <p className="mt-3 indent-8">
          {lang === "th"
            ? <>สัญญานี้ทำขึ้นระหว่าง {d.property.landlord_name ?? blank} อยู่บ้านเลขที่ {d.property.landlord_address ?? blank} ซึ่งต่อไปในสัญญานี้จะเรียกว่า “ผู้ให้เช่า” ฝ่ายหนึ่ง กับ {d.tenant.full_name ?? blank} อยู่บ้านเลขที่ {d.tenant.address ?? blank} ซึ่งต่อไปในสัญญานี้จะเรียกว่า “ผู้เช่า” อีกฝ่ายหนึ่ง คู่สัญญาทั้งสองฝ่ายตกลงทำสัญญาเช่ากัน มีข้อความดังจะกล่าวต่อไปนี้</>
            : <>This agreement is made between {d.property.landlord_name ?? blank}, of {d.property.landlord_address ?? blank} (“the Landlord”), and {d.tenant.full_name ?? blank}, of {d.tenant.address ?? blank} (“the Tenant”). Both parties agree as follows.</>}
        </p>
        {renewal && <p className="mt-2 indent-8">{t(`สัญญาฉบับนี้เป็นการต่อสัญญาเลขที่ ${d.lease_no} (ฉบับที่ ${d.term.term_no})`, `This agreement renews lease ${d.lease_no} (term ${d.term.term_no}).`)}</p>}
        <ol className="mt-3 space-y-2">
          {clauses.map((c, i) => (
            <li key={i}>
              <div className="font-semibold">{t("ข้อ", "Clause")} {i + 1}. {c.title}</div>
              {c.body.map((b, j) => <p key={j} className="indent-8">{b}</p>)}
            </li>
          ))}
        </ol>
        <p className="mt-4 indent-8">{t("สัญญานี้ทำขึ้นเป็นสองฉบับมีข้อความถูกต้องตรงกัน คู่สัญญาได้อ่านและเข้าใจข้อความโดยตลอดแล้ว จึงได้ลงลายมือชื่อไว้เป็นสำคัญต่อหน้าพยาน",
          "Made in two identical copies. Both parties have read and understood this agreement and sign it in front of witnesses.")}</p>
        <div className="mt-10 grid grid-cols-2 gap-8 text-center">
          <div>{t("ลงชื่อ", "Signed")} ……………………………… {t("ผู้ให้เช่า", "Landlord")}<br />({d.property.landlord_name ?? blank})</div>
          <div>{t("ลงชื่อ", "Signed")} ……………………………… {t("ผู้เช่า", "Tenant")}<br />({d.tenant.full_name ?? blank})</div>
          <div>{t("ลงชื่อ", "Signed")} ……………………………… {t("พยาน", "Witness")}<br />(………………………………)</div>
          <div>{t("ลงชื่อ", "Signed")} ……………………………… {t("พยาน", "Witness")}<br />(………………………………)</div>
        </div>
      </article>
    </main>
  );
}

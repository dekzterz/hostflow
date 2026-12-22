import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { Icon } from "@/components/Icon";
import { monthName } from "@/lib/rent";
import { reviewItemAction } from "../actions2b";

const TOPIC: Record<string, [string, string]> = {
  amount: ["ยอดเงินไม่ตรงกัน", "Amounts that disagree"],
  meter: ["เลขมิเตอร์", "Meter numbers"],
  contract: ["สัญญา", "Contracts"],
  tenant: ["ผู้เช่า", "Tenants"],
  deposit: ["เงินประกัน", "Deposits"],
  file: ["ไฟล์ที่ยังไม่รู้ว่าเป็นของห้องไหน", "Files not matched to a room"],
  other: ["อื่น ๆ", "Other"],
};
const ORDER = ["tenant", "contract", "amount", "meter", "deposit", "file", "other"];

type Lease = { id: string; status: string; end_date: string | null; pending_fields: string[] | null; rooms: { code: string } | null;
  lease_occupants: { is_primary: boolean; guests: { phone: string | null } | null }[] };

/** ข้อมูลรอตรวจสอบ: what the old files disagree on, and what has no evidence yet. Values are kept as found, never fixed by the system. */
export default async function Review({ searchParams }: PageProps<"/monthly/review">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card">{t("เฉพาะเจ้าของเท่านั้น", "Owner only")}</p>;
  const today = todayInBangkok();
  const showChecked = sp.show === "all";

  const [{ data: items }, { data: leases }] = await Promise.all([
    supabase.from("review_items").select("id,topic,room_code,period_month,title,detail,source,status,note,checked_at")
      .eq("property_id", prop.property_id).order("room_code").order("period_month"),
    supabase.from("leases").select("id,status,end_date,pending_fields,rooms(code),lease_occupants(is_primary,guests(phone))")
      .eq("property_id", prop.property_id).in("status", ["active", "notice"]),
  ]);
  const ls = ((leases ?? []) as unknown as Lease[]).sort((a, b) => (a.rooms?.code ?? "").localeCompare(b.rooms?.code ?? ""));
  const code = (l: Lease) => l.rooms?.code ?? "?";
  const has = (l: Lease, f: string) => (l.pending_fields ?? []).includes(f);
  // worked out live from the leases, so they disappear by themselves once confirmed
  const live = [
    { key: "expired", th: "มีผู้พัก รอยืนยันการต่อสัญญา", en: "Occupied, renewal to confirm",
      rooms: ls.filter((l) => l.end_date && l.end_date < today), why: ["สัญญาหมดอายุแล้วแต่ผู้เช่ายังพักอยู่", "The contract has ended but the tenant still lives there"] },
    { key: "deposit", th: "เงินประกันยังไม่ทราบ", en: "Deposit unknown",
      rooms: ls.filter((l) => has(l, "deposit_amount")), why: ["ไม่มีสัญญาหรือหลักฐานเงินประกัน ระบบแสดง \"ยังไม่ทราบ\" ไม่ใส่ 0", "No contract or proof: shown as Unknown, never 0"] },
    { key: "received", th: "เงินประกันที่ได้รับจริงยังไม่ทราบ", en: "Deposit received unknown",
      rooms: ls.filter((l) => has(l, "deposit_received")), why: ["แยกจากยอดตามสัญญา ยืนยันเมื่อมีหลักฐานการรับเงิน", "Kept apart from the agreed amount; confirm with proof"] },
    { key: "start", th: "วันเริ่มเช่ายังไม่ทราบ", en: "Start date unknown",
      rooms: ls.filter((l) => has(l, "start_date")), why: ["ไม่มีหลักฐานวันเริ่ม", "No evidence of the start date"] },
    { key: "occupants", th: "จำนวนผู้พักรอยืนยัน", en: "Number of people to confirm",
      rooms: ls.filter((l) => has(l, "occupants")), why: ["Excel เก็บค่าน้ำ 100 บาท แต่ไม่ได้บอกจำนวนคน", "Excel charges 100 baht water but does not say how many people"] },
    { key: "phone", th: "ยังไม่มีเบอร์โทร", en: "No phone number",
      rooms: ls.filter((l) => !l.lease_occupants.find((o) => o.is_primary)?.guests?.phone), why: ["ไม่พบเบอร์โทรในไฟล์ใด เว้นว่างไว้ให้กรอกทีหลัง", "No phone in any file; left blank to fill in later"] },
  ].filter((x) => x.rooms.length > 0);

  const all = items ?? [];
  const open = all.filter((i) => i.status === "open");
  const shown = showChecked ? all : open;
  const back = `/monthly/review${showChecked ? "?show=all" : ""}`;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/monthly" className="text-sm text-sage">← {t("ผังห้องพักและจัดการบิล", "Room board and bills")}</Link>
      <h1 className="text-2xl font-semibold"><Icon name="search" className="inline size-[1.1em] align-[-0.15em]" /> {t("ข้อมูลรอตรวจสอบ", "Data to check")}</h1>
      <p className="rounded-xl bg-soft p-3 text-sm">{t("ตัวเลขทุกตัวเก็บตามไฟล์เดิม ระบบไม่แก้เอง กด \"ตรวจแล้ว\" เพื่อจดว่าคุณดูแล้วและสรุปว่าอย่างไร การกดนี้ไม่เปลี่ยนข้อมูล",
        "Every number is kept as found in the old files; the system never fixes them. \"Checked\" only records your note and does not change data.")}</p>
      <Notice sp={sp} lang={lang} />

      <div className="grid grid-cols-2 gap-2 text-center">
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl" data-open-count>{open.length + live.length}</b><span className="text-sm text-mute">{t("เรื่องที่ยังเปิดอยู่", "Open")}</span></div>
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl">{all.length - open.length}</b><span className="text-sm text-mute">{t("ตรวจแล้ว", "Checked")}</span></div>
      </div>

      {live.length > 0 && (
        <section className="card space-y-2">
          <h2 className="font-semibold">{t("ข้อมูลผู้เช่าที่ยังไม่มีหลักฐาน", "Tenant facts without evidence")}</h2>
          <ul className="space-y-2">
            {live.map((x) => (
              <li key={x.key} className="rounded-xl bg-warn-bg p-3 text-sm" data-live={x.key}>
                <b className="text-warn">{t(x.th, x.en)} · {x.rooms.length} {t("ห้อง", "rooms")}</b>
                <p className="text-xs text-mute">{t(x.why[0], x.why[1])}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {x.rooms.map((l) => <Link key={l.id} href={`/monthly/lease/${l.id}`} className="rounded-full bg-panel px-3 py-1 text-xs underline">{t("ห้อง", "Room")} {code(l)}</Link>)}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex gap-2 text-sm">
        <Link href="/monthly/review" aria-current={!showChecked ? "page" : undefined} className={`rounded-full px-3 py-1 ${!showChecked ? "bg-sage text-sage-ink" : "bg-soft"}`}>{t("ยังไม่ตรวจ", "Not checked")}</Link>
        <Link href="/monthly/review?show=all" aria-current={showChecked ? "page" : undefined} className={`rounded-full px-3 py-1 ${showChecked ? "bg-sage text-sage-ink" : "bg-soft"}`}>{t("ทั้งหมด", "All")}</Link>
      </div>

      {shown.length === 0 && <p className="card text-sm">{t("ไม่มีรายการที่ยังไม่ตรวจ", "Nothing left to check")}</p>}
      {ORDER.filter((k) => shown.some((i) => i.topic === k)).map((k) => (
        <section key={k} className="card space-y-2" data-topic={k}>
          <h2 className="font-semibold">{t(TOPIC[k][0], TOPIC[k][1])}</h2>
          <ul className="divide-y divide-line">
            {shown.filter((i) => i.topic === k).map((i) => (
              <li key={i.id} className="space-y-1 py-3 text-sm" data-item={i.id}>
                <div className="flex flex-wrap items-center gap-2">
                  {i.room_code && <span className="rounded-full bg-soft px-2 text-xs">{t("ห้อง", "Room")} {i.room_code}</span>}
                  {i.period_month && <span className="rounded-full bg-soft px-2 text-xs">{monthName(i.period_month.slice(0, 7), lang)}</span>}
                  {i.status === "open"
                    ? <span className="rounded-full bg-warn-bg px-2 text-xs text-warn">{t("รอตรวจสอบ", "To check")}</span>
                    : <span className="rounded-full bg-sage2 px-2 text-xs">✓ {t("ตรวจแล้ว", "Checked")}{i.checked_at ? ` ${new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { dateStyle: "medium", timeZone: "Asia/Bangkok" }).format(new Date(i.checked_at))}` : ""}</span>}
                </div>
                <b className="block">{i.title}</b>
                {i.detail && <p className="text-mute">{i.detail}</p>}
                {i.source && <p className="text-xs text-mute">{t("ที่มา", "Source")}: {i.source}</p>}
                {i.status === "open" ? (
                  <form action={reviewItemAction} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="item" value={i.id} /><input type="hidden" name="checked" value="1" /><input type="hidden" name="back" value={back} />
                    <label className="min-w-0 flex-1"><span className="label">{t("สรุปที่ตรวจได้", "What you found")}</span>
                      <input name="note" className="field" maxLength={1000} required placeholder={t("เช่น ยอดจริงคือ 3,922 บาท", "e.g. the real amount was 3,922")} /></label>
                    <button className="btn min-h-11">✓ {t("ตรวจแล้ว", "Checked")}</button>
                  </form>
                ) : (
                  <>
                    {i.note && <p className="rounded-xl bg-soft p-2 text-xs">{t("สรุป", "Note")}: {i.note}</p>}
                    <form action={reviewItemAction}>
                      <input type="hidden" name="item" value={i.id} /><input type="hidden" name="checked" value="0" /><input type="hidden" name="back" value={back} />
                      <button className="text-xs text-sage underline">{t("เปิดตรวจอีกครั้ง", "Open again")}</button>
                    </form>
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

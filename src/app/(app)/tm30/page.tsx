import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { addDays, fmtDate } from "@/lib/booking";
import { setPortalAction } from "./actions";
import { TM30_STATUS, dueText, type Tm30Row } from "./lib";

export default async function Tm30({ searchParams }: PageProps<"/tm30">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "tm30")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30", "You don't have TM.30 permission")}</p>;
  const today = todayInBangkok();
  const [{ data, error }, { data: p }] = await Promise.all([
    supabase.rpc("tm30_list", { p_property: prop.property_id, p_from: addDays(today, -14) }),
    supabase.from("properties").select("tm30_portal_url").eq("id", prop.property_id).single(),
  ]);
  if (error) return <p className="err">{error.message}</p>;
  const rows = (data ?? []) as Tm30Row[];
  const open = rows.filter((r) => r.status !== "reported");
  const done = rows.filter((r) => r.status === "reported");

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{t("ตม.30 แจ้งที่พักคนต่างชาติ", "TM.30 foreign guest reports")}</h1>
      <Notice sp={sp} lang={lang} />
      <div className="rounded-2xl bg-soft p-3 text-sm">
        {t("ต้องแจ้งภายใน 24 ชั่วโมงหลังแขกต่างชาติเข้าพัก แยกรายคน HostFlow ไม่ได้ส่งข้อมูลให้ ตม. เอง ให้แจ้งในระบบของ ตม. แล้วกลับมาบันทึกเลขอ้างอิงที่นี่",
          "Report each foreign guest within 24 hours of check-in. HostFlow does not submit to Immigration: report on the official system, then record the reference here.")}
        {p?.tm30_portal_url
          ? <a href={p.tm30_portal_url} target="_blank" rel="noopener noreferrer" className="mt-2 block font-medium text-sage underline">{t("เปิดเว็บไซต์แจ้ง ตม.30 ›", "Open the TM.30 website ›")}</a>
          : <span className="mt-1 block text-xs text-mute">{t("ยังไม่ได้ใส่ลิงก์เว็บไซต์ที่ใช้แจ้ง (ใส่ได้ด้านล่าง)", "No reporting website link yet (add it below)")}</span>}
      </div>

      <section className="space-y-2">
        <h2 className="font-semibold">{t("ต้องดำเนินการ", "To do")} ({open.length})</h2>
        {open.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีรายการค้าง", "Nothing pending")}</p>}
        {open.map((r) => <Item key={r.reservation_id + r.guest_id} r={r} lang={lang} />)}
      </section>

      {done.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">{t("แจ้งแล้ว (14 วันล่าสุด)", "Reported (last 14 days)")}</h2>
          {done.map((r) => <Item key={r.reservation_id + r.guest_id} r={r} lang={lang} />)}
        </section>
      )}

      {can(prop, "settings") && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-medium">{t("ลิงก์เว็บไซต์ที่ใช้แจ้ง ตม.30", "TM.30 reporting website link")}</summary>
          <form action={setPortalAction} className="mt-2 space-y-2">
            <p className="text-xs text-mute">{t("วางลิงก์ของระบบที่คุณใช้แจ้งจริง (คัดลอกจากเบราว์เซอร์) ระบบจะไม่เดาลิงก์ให้", "Paste the link of the official system you actually use. HostFlow does not guess it.")}</p>
            <input name="url" type="url" className="field" placeholder="https://" defaultValue={p?.tm30_portal_url ?? ""} aria-label={t("ลิงก์เว็บไซต์แจ้ง ตม.30", "TM.30 website link")} />
            <button className="btn w-full">{t("บันทึกลิงก์", "Save link")}</button>
          </form>
        </details>
      )}
    </div>
  );
}

function Item({ r, lang }: { r: Tm30Row; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const st = TM30_STATUS[r.status];
  return (
    <Link href={`/tm30/${r.reservation_id}/${r.guest_id}`} className="card block space-y-1 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-medium">{r.full_name} <span className="text-mute">{r.nationality ?? t("(ยังไม่ทราบสัญชาติ)", "(nationality unknown)")}</span></div>
          <div className="text-xs text-mute">{t("ห้อง", "Room")} {r.rooms} · {fmtDate(r.check_in_date, lang)} → {fmtDate(r.check_out_date, lang)}</div>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${st[2]}`}>{lang === "en" ? st[1] : st[0]}</span>
      </div>
      {r.status !== "reported"
        ? <div className={r.status === "overdue" ? "text-bad" : "text-mute"}>⏱ {dueText(r.due_at, lang)}</div>
        : <div className="text-mute">{t("เลขอ้างอิง", "Reference")} {r.reference_no}</div>}
    </Link>
  );
}

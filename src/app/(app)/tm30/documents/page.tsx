import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtDate } from "@/lib/booking";
import { retentionAction } from "../actions";
import { DOC_STATUS, dt, type DocRow } from "../lib";

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v.trim().slice(0, 80) : "");
const DATE = /^\d{4}-\d{2}-\d{2}$/, MONTH = /^\d{4}-\d{2}$/;

/** Every foreign guest's documents, by person and stay: what is complete, what is missing, and past stays. */
export default async function DocumentsPage({ searchParams }: PageProps<"/tm30/documents">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "tm30")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30", "You don't have TM.30 permission")}</p>;
  const q = one(sp.q), room = one(sp.room), day = DATE.test(one(sp.day)) ? one(sp.day) : "", month = MONTH.test(one(sp.month)) ? one(sp.month) : "";
  const status = DOC_STATUS[one(sp.status)] ? one(sp.status) : "";
  const last = month ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10) : "";
  const filter = { q, room, status, from: day || (month ? `${month}-01` : ""), to: day || last };
  const [{ data, error }, { data: rooms }, { data: kept }] = await Promise.all([
    supabase.rpc("guest_docs_search", { p_property: prop.property_id, p: filter }),
    supabase.from("rooms").select("code").eq("property_id", prop.property_id).order("code"),
    supabase.rpc("id_photo_status", { p_property: prop.property_id }),
  ]);
  if (error) return <p className="err">{error.message}</p>;
  const { rows, counts } = data as { rows: DocRow[]; counts: Record<string, number> };
  const k = kept as { photo_days: number; result_days: number } | null;
  const href = (s: string) => `/tm30/documents?${new URLSearchParams(Object.entries({ q, room, day, month, status: s }).filter(([, v]) => v))}`;
  const searching = !!(q || room || day || month || status);

  return (
    <div className="space-y-4">
      <Link href="/tm30" className="text-sm text-sage">← {t("ตม.30", "TM.30")}</Link>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t("แฟ้มเอกสารแขกต่างชาติ", "Foreign guest documents")}</h1>
        <Link href="/tm30/attach" className="btn-primary">{t("แนบหลักฐาน ตม.30", "Attach a TM.30 result")}</Link>
      </div>
      <Notice sp={sp} lang={lang} />

      <nav className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label={t("สถานะเอกสาร", "Document status")} data-doc-counts>
        {Object.entries(DOC_STATUS).map(([s, v]) => (
          <Link key={s} href={href(status === s ? "" : s)} aria-current={status === s ? "true" : undefined}
            className={`card flex items-center justify-between gap-2 p-3 text-sm ${status === s ? "border-sage bg-sage2 font-semibold" : ""}`}>
            <span>{lang === "en" ? v[1] : v[0]}</span><b className={`rounded-full px-2 ${counts[s] ? v[2] : "text-mute"}`}>{counts[s] ?? 0}</b>
          </Link>
        ))}
      </nav>

      <form method="get" className="card grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" role="search">
        {status && <input type="hidden" name="status" value={status} />}
        <div className="col-span-2"><label className="label" htmlFor="q">{t("ชื่อ หรือรหัสการจอง", "Name or booking code")}</label><input id="q" name="q" className="field" defaultValue={q} autoComplete="off" /></div>
        <div><label className="label" htmlFor="room">{t("ห้อง", "Room")}</label>
          <select id="room" name="room" className="field" defaultValue={room}><option value="">{t("ทุกห้อง", "All")}</option>{(rooms ?? []).map((r) => <option key={r.code}>{r.code}</option>)}</select></div>
        <div><label className="label" htmlFor="month">{t("เดือนที่เข้าพัก", "Month of stay")}</label><input id="month" name="month" type="month" className="field" defaultValue={month} /></div>
        <div><label className="label" htmlFor="day">{t("พักอยู่ในวันที่", "Staying on")}</label><input id="day" name="day" type="date" className="field" defaultValue={day} /></div>
        <div className="flex items-end gap-2 sm:col-span-3"><button className="btn-primary flex-1">{t("ค้นหา", "Search")}</button>{searching && <Link href="/tm30/documents" className="btn">{t("ล้าง", "Clear")}</Link>}</div>
      </form>

      <ul className="space-y-2" data-doc-list>
        {rows.map((r) => {
          const st = DOC_STATUS[r.doc_status];
          return (
            <li key={r.stay_id + r.guest_id}><Link href={`/tm30/${r.stay_id}/${r.guest_id}`} className="card block space-y-1 text-sm">
              <span className="flex items-start justify-between gap-2">
                <span><b>{r.full_name}</b> <span className="text-mute">{r.nationality ?? t("(ยังไม่ทราบสัญชาติ)", "(nationality unknown)")}{r.passport_last4 ? ` ···${r.passport_last4}` : ""}</span></span>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${st[2]}`}>{lang === "en" ? st[1] : st[0]}</span>
              </span>
              <span className="block text-xs text-mute">{t("ห้อง", "Room")} {r.room ?? "-"} · {fmtDate(r.check_in, lang, { dateStyle: "medium" })}{r.check_out ? ` → ${fmtDate(r.check_out, lang, { dateStyle: "medium" })}` : ""}{r.booking_ref ? ` · ${r.booking_ref}` : ""}</span>
              {r.nationality !== "THA" && <span className="block text-xs">{r.has_passport ? "✓" : "○"} {t("พาสปอร์ต", "Passport")} · {r.has_result ? "✓" : "○"} {t("หลักฐาน ตม.30", "TM.30 result")}{r.reported_at ? ` · ${dt(r.reported_at, lang)}` : ""}</span>}
            </Link></li>
          );
        })}
      </ul>
      {rows.length === 0 && <p className="card text-sm text-mute">{searching ? t("ไม่พบรายการที่ตรงกับการค้นหา", "Nothing matches your search") : t("ยังไม่มีแขกต่างชาติในระบบ", "No foreign guests yet")}</p>}
      {rows.length === 300 && <p className="text-xs text-mute">{t("แสดง 300 รายการล่าสุด ค้นหาด้วยเดือนหรือชื่อเพื่อดูรายการเก่ากว่า", "Showing the latest 300. Search by month or name for older ones.")}</p>}

      {k && (
        <details className="card text-sm">
          <summary className="cursor-pointer font-medium">{t("ระยะเวลาเก็บเอกสาร", "How long files are kept")}</summary>
          <p className="mt-2 text-mute">{t(`รูปพาสปอร์ตและเอกสารเพิ่มเติมถูกลบเอง ${k.photo_days} วันหลังเช็กเอาต์หรือย้ายออก หลักฐาน ตม.30 ถูกลบเอง ${k.result_days} วันหลังเช็กเอาต์ ผู้เช่าที่ยังอยู่จะไม่ถูกลบ`,
            `Passport photos and other files are deleted ${k.photo_days} days after check-out or move-out, TM.30 results after ${k.result_days} days. Nothing is deleted while a tenant still lives here.`)}</p>
          {prop.role === "owner" && (
            <form action={retentionAction} className="mt-2 grid grid-cols-2 gap-2">
              <div><label className="label" htmlFor="photo_days">{t("รูปพาสปอร์ต (วัน 1-365)", "Passport photos (days, 1-365)")}</label><input id="photo_days" name="photo_days" type="number" min={1} max={365} required className="field" defaultValue={k.photo_days} /></div>
              <div><label className="label" htmlFor="result_days">{t("หลักฐาน ตม.30 (วัน 1-1825)", "TM.30 results (days, 1-1825)")}</label><input id="result_days" name="result_days" type="number" min={1} max={1825} required className="field" defaultValue={k.result_days} /></div>
              <p className="col-span-2 text-xs text-warn">{t("ถ้าลดจำนวนวัน ไฟล์ที่เลยกำหนดใหม่จะถูกลบถาวรในคืนนี้", "If you lower a number, files past the new limit are deleted for good tonight")}</p>
              <button className="btn col-span-2">{t("บันทึกระยะเวลา", "Save")}</button>
            </form>
          )}
        </details>
      )}
    </div>
  );
}

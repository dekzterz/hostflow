import Link from "next/link";
import { Icon } from "@/components/Icon";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { monthName } from "@/lib/rent";
import { GROUPS, groupOf, nextRoom, normalizeRound } from "@/lib/meter";
import { MeterForm } from "../MeterForm";
import { saveMeterCheckAction } from "../actions";
import { cycleMonth, pickMonth } from "@/lib/cycle";

/** One room of the walk-round: photo, number, units and warnings, then on to the next room. */
export default async function MeterRoom({ params, searchParams }: PageProps<"/monthly/meters/round/[room]">) {
  const { room } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const cycle = await cycleMonth(supabase, prop.property_id, today);
  const month = pickMonth(sp.month, cycle, cycle);
  const { data, error } = await supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" });
  if (error || !data) return <p className="err">{error?.message ?? "error"}</p>;
  const round = normalizeRound(data as Record<string, unknown>);
  const r = round.rooms.find((x) => x.room_id === room);
  if (!r) notFound();
  const next = nextRoom(round.rooms.filter((x) => x.room_id !== room), r.code);
  const pct = round.required ? Math.round((round.done / round.required) * 100) : 0;
  const saved = typeof sp.saved === "string" ? sp.saved : "";

  return (
    <div className="space-y-3">
      <Link href={`/monthly/meters/round?month=${month}`} className="text-sm text-sage">← {t("รายการห้อง", "All rooms")}</Link>
      {saved && <p role="status" className="rounded-xl bg-sage2 px-3 py-2 text-sm">✓ {t(`บันทึกห้อง ${saved} แล้ว`, `Room ${saved} saved`)}</p>}
      <Notice sp={sp} lang={lang} />
      <div className="flex items-end justify-between">
        <div>
          <p className="text-sm text-mute"><Icon name="bolt" className="inline size-[1.1em] align-[-0.15em]" /> {t("มิเตอร์ไฟ", "Electric meter")} · {monthName(month, lang)}</p>
          <h1 className="text-3xl font-semibold">{t("ห้อง", "Room")} {r.code}</h1>
          <p className="text-xs text-mute">{(() => { const g = GROUPS.find((x) => x.key === groupOf(r.mode))!; return lang === "en" ? g.en : g.th; })()}
            {" · "}{r.billable ? t("ออกบิลผู้เช่า", "billed to tenant") : t("ไม่ออกบิล (เก็บเป็นต้นทุน)", "not billed (cost only)")}</p>
        </div>
        <div className="text-right text-sm"><b>{round.done}/{round.required}</b> <span className="text-mute">{t("ห้อง", "rooms")}</span></div>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}
        aria-label={t("ความคืบหน้า", "Progress")}><div className="h-full bg-sage" style={{ width: `${pct}%` }} /></div>

      {r.state === "needs_opening" && (
        <p className="rounded-xl bg-warn-bg p-3 text-sm text-warn">{t("ห้องนี้ยังไม่มีเลขมิเตอร์ตั้งต้น เลขที่บันทึกครั้งนี้จะเป็นเลขตั้งต้น ยังไม่คิดหน่วยจนกว่าจะจดรอบถัดไป", "No opening number yet. The number you save now becomes the opening number; units start from the next round.")}</p>
      )}
      <MeterForm lang={lang} month={month} roomId={r.room_id} code={r.code} required={r.required}
        prev={r.prev} avg3={r.avg3} price={r.price} current={r.reading} replaced={r.replaced}
        limits={{ high_factor: round.high_factor, low_factor: round.low_factor, max_units: round.max_units }} hasNext={!!next} />

      {r.photos.length > 0 && (
        <section className="card space-y-2">
          <h2 className="text-sm font-semibold">{t(`รูปหลักฐานเดือนนี้ (${r.photos.length})`, `Evidence photos this month (${r.photos.length})`)}</h2>
          <div className="grid grid-cols-3 gap-2">
            {r.photos.map((ph) => (
              <a key={ph.file_id} href={`/api/file/${ph.file_id}`} target="_blank" rel="noopener" className="block">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/file/${ph.file_id}`} alt={t("รูปมิเตอร์", "Meter photo")} loading="lazy" className="aspect-square w-full rounded-lg object-cover" />
                <span className="text-[10px] text-mute">{new Date(ph.taken_at).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" })}</span>
              </a>
            ))}
          </div>
        </section>
      )}
      <section id="check" className="card space-y-2 text-sm">
        <h2 className="font-semibold">{t("จดเพิ่มระหว่างเดือน", "Extra reading during the month")}</h2>
        <p className="text-xs text-mute">{t("เช่น ก่อน/หลังแขกเข้าพัก ใช้ดูการใช้ไฟเท่านั้น ไม่กระทบรอบบิลและเลขประจำเดือน", "e.g. before / after a guest. For tracking only; never changes the monthly number or bills.")}</p>
        {r.checks.length > 0 && (
          <ul className="divide-y divide-line">
            {r.checks.map((c, i) => <li key={i} className="flex justify-between py-1"><span>{c.read_on}{c.note ? ` · ${c.note}` : ""}</span><b>{c.reading}</b></li>)}
          </ul>
        )}
        <form action={saveMeterCheckAction} className="grid grid-cols-2 gap-2">
          <input type="hidden" name="month" value={month} /><input type="hidden" name="room" value={r.room_id} />
          <div><label className="label" htmlFor="read_on">{t("วันที่", "Date")}</label><input id="read_on" name="read_on" type="date" className="field" defaultValue={today} max={today} required /></div>
          <div><label className="label" htmlFor="check_reading">{t("เลขมิเตอร์", "Meter number")}</label><input id="check_reading" name="check_reading" inputMode="decimal" className="field" required /></div>
          <div className="col-span-2"><label className="label" htmlFor="check_note">{t("หมายเหตุ (ไม่บังคับ)", "Note (optional)")}</label><input id="check_note" name="check_note" className="field" maxLength={200} placeholder={t("เช่น แขกเช็กเอาต์", "e.g. guest checked out")} /></div>
          <button className="btn col-span-2">{t("บันทึกเลขระหว่างเดือน", "Save extra reading")}</button>
        </form>
      </section>
      {next && <Link href={`/monthly/meters/round/${next.room_id}?month=${month}`} className="block text-center text-sm text-sage">{t(`ข้ามไปห้อง ${next.code} ›`, `Skip to room ${next.code} ›`)}</Link>}
    </div>
  );
}

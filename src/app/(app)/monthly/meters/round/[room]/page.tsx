import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { monthName } from "@/lib/rent";
import { nextRoom, normalizeRound } from "@/lib/meter";
import { MeterForm } from "../MeterForm";

/** One room of the walk-round: photo, number, units and warnings, then on to the next room. */
export default async function MeterRoom({ params, searchParams }: PageProps<"/monthly/meters/round/[room]">) {
  const { room } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  const today = todayInBangkok();
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) && sp.month <= today.slice(0, 7) ? sp.month : today.slice(0, 7);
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
          <p className="text-sm text-mute">⚡ {t("มิเตอร์ไฟ", "Electric meter")} · {monthName(month, lang)}</p>
          <h1 className="text-3xl font-semibold">{t("ห้อง", "Room")} {r.code}</h1>
          {!r.required && <p className="text-xs text-mute">{t("ห้องว่าง: ไม่บังคับจด", "Vacant: optional")}</p>}
        </div>
        <div className="text-right text-sm"><b>{round.done}/{round.required}</b> <span className="text-mute">{t("ห้อง", "rooms")}</span></div>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-soft" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}
        aria-label={t("ความคืบหน้า", "Progress")}><div className="h-full bg-sage" style={{ width: `${pct}%` }} /></div>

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
      {next && <Link href={`/monthly/meters/round/${next.room_id}?month=${month}`} className="block text-center text-sm text-sage">{t(`ข้ามไปห้อง ${next.code} ›`, `Skip to room ${next.code} ›`)}</Link>}
    </div>
  );
}

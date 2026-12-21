import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { Icon } from "@/components/Icon";
import { DOC_COLS, RoomDocuments, docGroup, type RoomDoc } from "@/components/RoomDocuments";

/** สัญญาและเอกสาร: every room, its contracts (current, ended, previous tenants, to check), open or download. */
export default async function Documents({ searchParams }: PageProps<"/monthly/documents">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "contracts")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูสัญญา", "You don't have permission to see contracts")}</p>;
  const today = todayInBangkok();
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 10) : "";
  const [{ data: rooms }, { data: docs }] = await Promise.all([
    supabase.from("rooms").select("code,rental_mode").eq("property_id", prop.property_id).order("code"),
    supabase.from("room_documents").select(DOC_COLS).eq("property_id", prop.property_id).is("removed_at", null),
  ]);
  const all = (docs ?? []) as RoomDoc[];
  const codes = [...new Set([...(rooms ?? []).filter((r) => r.rental_mode !== "storage" && r.rental_mode !== "daily").map((r) => r.code), ...all.map((d) => d.room_code)])]
    .sort().filter((c) => !q || c.includes(q));
  const withCurrent = new Set(all.filter((d) => d.category === "current").map((d) => d.room_code));
  const review = all.filter((d) => d.category === "review");
  const back = `/monthly/documents${q ? `?q=${encodeURIComponent(q)}` : ""}`;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold"><Icon name="file" className="inline size-[1.1em] align-[-0.15em]" /> {t("สัญญาและเอกสาร", "Contracts and documents")}</h1>
      <Notice sp={sp} lang={lang} />
      <div className="grid grid-cols-3 gap-2 text-center text-sm">
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl">{all.filter((d) => d.category !== "review").length}</b>{t("สัญญาทั้งหมด", "Contracts")}</div>
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl">{codes.filter((c) => !withCurrent.has(c)).length}</b>{t("ห้องที่ยังไม่มีสัญญา", "Rooms without one")}</div>
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl">{all.filter((d) => docGroup(d, today) === "expired").length}</b>{t("สัญญาหมดอายุ", "Ended")}</div>
      </div>
      <form className="flex gap-2" role="search">
        <input name="q" defaultValue={q} inputMode="numeric" className="field" placeholder={t("ค้นหาเลขห้อง เช่น 301", "Room number, e.g. 301")} aria-label={t("ค้นหาเลขห้อง", "Room number")} />
        <button className="btn min-h-11 px-4"><Icon name="search" className="size-5" /><span className="sr-only">{t("ค้นหา", "Search")}</span></button>
      </form>
      {prop.role === "owner" && review.length > 0 && (
        <section className="card space-y-2">
          <h2 className="font-semibold">{t("เอกสารรอตรวจสอบ (เฉพาะเจ้าของ)", "Documents to check (owner only)")}</h2>
          {[...new Set(review.map((d) => d.room_code))].map((c) => (
            <RoomDocuments key={c} room={c} docs={review.filter((d) => d.room_code === c)} back={back} compact />
          ))}
        </section>
      )}
      {codes.map((c) => {
        const mine = all.filter((d) => d.room_code === c && d.category !== "review");
        return (
          <details key={c} className="card" open={!!q} data-room={c}>
            <summary className="flex cursor-pointer items-center justify-between gap-2">
              <b className="text-lg">{t("ห้อง", "Room")} {c}</b>
              <span className={`rounded-full px-2 text-xs ${withCurrent.has(c) ? "bg-sage2" : "bg-soft text-mute"}`}>
                {withCurrent.has(c) ? t(`สัญญา ${mine.length} ฉบับ`, `${mine.length} contract(s)`) : t("ยังไม่มีเอกสารสัญญาเช่า", "No rental contract yet")}</span>
            </summary>
            <div className="mt-2"><RoomDocuments room={c} docs={mine} back={back} /></div>
          </details>
        );
      })}
      <p className="text-xs text-mute">{t("ไฟล์เข้ารหัสเก็บในฐานข้อมูล เปิดได้เฉพาะเจ้าของหรือผู้ที่ได้รับสิทธิ์ สัญญา ทุกการเปิดถูกบันทึก ไฟล์ Word เก็บไว้ตามต้นฉบับ และมี PDF ไว้เปิดดูบนเว็บ",
        "Files are encrypted; only the owner or people with the contracts permission can open them, and every open is logged. Word originals are kept as they are, with a PDF to view on the web.")}</p>
    </div>
  );
}

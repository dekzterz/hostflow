import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { Icon } from "@/components/Icon";
import { DOC_COLS, RoomDocuments, docGroup, type RoomDoc } from "@/components/RoomDocuments";
import { roomDocumentTrashAction } from "../actions2b";
import { fmtDate, fmtMoney } from "@/lib/booking";
import Link from "next/link";

type LeaseRow = {
  id: string; room_id: string; status: string; start_date: string; end_date: string | null; move_out_date: string | null;
  monthly_rent: number; deposit_amount: number | null; pending_fields: string[] | null;
  lease_occupants: { is_primary: boolean; guests: { full_name: string } | null }[];
};

/** สัญญาและเอกสาร: every room, its contracts (current, ended, previous tenants, to check), open or download. */
export default async function Documents({ searchParams }: PageProps<"/monthly/documents">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "contracts")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูสัญญา", "You don't have permission to see contracts")}</p>;
  const today = todayInBangkok();
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 10) : "";
  const people = can(prop, "guests");
  const [{ data: rooms }, { data: docs }, { data: leaseRows }] = await Promise.all([
    supabase.from("rooms").select("id,code,rental_mode").eq("property_id", prop.property_id).order("code"),
    supabase.from("room_documents").select(`${DOC_COLS},removed_reason`).eq("property_id", prop.property_id),
    supabase.from("leases").select("id,room_id,status,start_date,end_date,move_out_date,monthly_rent,deposit_amount,pending_fields,lease_occupants(is_primary,guests(full_name))")
      .eq("property_id", prop.property_id).in("status", ["active", "notice", "ended"]).order("start_date", { ascending: false }),
  ]);
  // Tenants per room: the current lease first, then everyone who lived there before.
  const roomCode = new Map((rooms ?? []).map((r) => [r.id, r.code]));
  const leasesByRoom = new Map<string, LeaseRow[]>();
  for (const l of (leaseRows ?? []) as unknown as LeaseRow[]) {
    const c = roomCode.get(l.room_id);
    if (c) leasesByRoom.set(c, [...(leasesByRoom.get(c) ?? []), l]);
  }
  const who = (l: LeaseRow) => (people ? l.lease_occupants.find((o) => o.is_primary)?.guests?.full_name ?? l.lease_occupants[0]?.guests?.full_name ?? "—" : t("(ซ่อนชื่อ)", "(name hidden)"));
  const d = (x: string | null) => (x ? fmtDate(x, lang, { dateStyle: "medium" }) : t("ไม่ระบุ", "not set"));
  const everything = (docs ?? []) as (RoomDoc & { removed_reason: string | null })[];
  const all = everything.filter((d) => !d.removed_at);
  const trash = everything.filter((d) => d.removed_at);
  const allRooms = (rooms ?? []).map((r) => r.code);
  const side = (d: RoomDoc) => d.category === "review" || d.category === "duplicate";
  const codes = [...new Set([...(rooms ?? []).filter((r) => r.rental_mode !== "storage" && r.rental_mode !== "daily").map((r) => r.code), ...all.map((d) => d.room_code)])]
    .sort().filter((c) => !q || c.includes(q));
  const withCurrent = new Set(all.filter((d) => d.category === "current").map((d) => d.room_code));
  const review = all.filter(side);
  const back = `/monthly/documents${q ? `?q=${encodeURIComponent(q)}` : ""}`;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t("สัญญาและผู้เช่า", "Leases and tenants")}</h1>
        <p className="text-sm text-mute">{t("แตะห้องเพื่อดูผู้เช่าปัจจุบัน วันเริ่ม-สิ้นสุด เงินประกัน เอกสาร และผู้เช่าก่อนหน้า", "Tap a room for its tenant, dates, deposit, files and previous tenants")}</p>
      </div>
      <Notice sp={sp} lang={lang} />
      <div className="grid grid-cols-3 gap-2 text-center text-sm">
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl">{all.filter((d) => !side(d)).length}</b>{t("สัญญาทั้งหมด", "Contracts")}{trash.length > 0 && prop.role === "owner" && <span className="block text-xs text-mute">{t(`ไม่รวม ${trash.length} ฉบับในถังขยะ`, `excl. ${trash.length} in trash`)}</span>}</div>
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl">{codes.filter((c) => !withCurrent.has(c)).length}</b>{t("ห้องที่ยังไม่มีสัญญา", "Rooms without one")}</div>
        <div className="rounded-2xl border border-line bg-panel p-3"><b className="block text-2xl">{all.filter((d) => ["expired", "ended"].includes(docGroup(d, today))).length}</b>{t("สิ้นสุด / หมดอายุ", "Ended")}</div>
      </div>
      <form className="flex gap-2" role="search">
        <input name="q" defaultValue={q} inputMode="numeric" className="field" placeholder={t("ค้นหาเลขห้อง เช่น 301", "Room number, e.g. 301")} aria-label={t("ค้นหาเลขห้อง", "Room number")} />
        <button className="btn min-h-11 px-4"><Icon name="search" className="size-5" /><span className="sr-only">{t("ค้นหา", "Search")}</span></button>
      </form>
      {prop.role === "owner" && review.length > 0 && (
        <section className="card space-y-2">
          <h2 className="font-semibold">{t("เอกสารรอตรวจสอบ และเอกสารซ้ำ (เฉพาะเจ้าของ)", "To check and duplicates (owner only)")}</h2>
          {[...new Set(review.map((d) => d.room_code))].map((c) => (
            <RoomDocuments key={c} room={c} docs={review.filter((d) => d.room_code === c)} back={back} rooms={allRooms} />
          ))}
        </section>
      )}
      {codes.map((c) => {
        const mine = all.filter((d) => d.room_code === c && !side(d));
        const ls = leasesByRoom.get(c) ?? [];
        const now = ls.find((l) => l.status === "active" || l.status === "notice");
        const past = ls.filter((l) => l !== now);
        const pend = new Set(now?.pending_fields ?? []);
        return (
          <details key={c} className="card" open={!!q} data-room={c}>
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1">
              <b className="text-lg">{t("ห้อง", "Room")} {c}</b>
              <span className="min-w-0 flex-1 text-sm">{now ? who(now) : <span className="text-mute">{t("ไม่มีผู้เช่าปัจจุบัน", "No current tenant")}</span>}</span>
              <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${withCurrent.has(c) ? "bg-sage2 text-sage" : "bg-warn-bg text-warn"}`}>
                {withCurrent.has(c) ? t(`สัญญา ${mine.length} ฉบับ`, `${mine.length} contract(s)`) : t("ยังไม่มีเอกสารสัญญาเช่า", "No rental contract yet")}</span>
            </summary>
            <div className="mt-3 space-y-3">
              {now ? (
                <div className="rounded-xl bg-soft p-3 text-sm" data-current-lease>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <b>{t("ผู้เช่าปัจจุบัน", "Current tenant")}{now.status === "notice" ? ` · ${t("แจ้งย้ายออก", "leaving")}` : ""}</b>
                    <Link href={`/monthly/lease/${now.id}`} className="link text-sm">{t("เปิดสัญญาเช่า ›", "Open lease ›")}</Link>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 sm:grid-cols-4">
                    <div><dt className="text-xs text-mute">{t("เริ่มสัญญา", "Start")}</dt><dd className="font-medium">{pend.has("start_date") ? t("รอยืนยัน", "to confirm") : d(now.start_date)}</dd></div>
                    <div><dt className="text-xs text-mute">{t("สิ้นสุด", "End")}</dt><dd className="font-medium">{now.end_date ? d(now.end_date) : t("ไม่กำหนด", "open-ended")}</dd></div>
                    <div><dt className="text-xs text-mute">{t("ค่าเช่า/เดือน", "Rent / month")}</dt><dd className="font-medium tabular-nums">฿{fmtMoney(Number(now.monthly_rent))}</dd></div>
                    <div><dt className="text-xs text-mute">{t("เงินประกัน", "Deposit")}</dt><dd className="font-medium tabular-nums">{pend.has("deposit_amount") || now.deposit_amount == null ? t("ยังไม่ระบุ", "not recorded") : `฿${fmtMoney(Number(now.deposit_amount))}`}</dd></div>
                  </dl>
                </div>
              ) : null}
              <div>
                <h3 className="mb-1 text-sm font-semibold text-mute">{t("เอกสารสัญญา", "Contract files")}</h3>
                <RoomDocuments room={c} docs={mine} back={back} rooms={allRooms} />
              </div>
              {past.length > 0 && (
                <div data-past-tenants={past.length}>
                  <h3 className="mb-1 text-sm font-semibold text-mute">{t(`ผู้เช่าก่อนหน้า (${past.length})`, `Previous tenants (${past.length})`)}</h3>
                  <ul className="divide-y divide-line rounded-xl border border-line text-sm">
                    {past.map((l) => (
                      <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                        <span className="min-w-0"><b>{who(l)}</b><span className="block text-xs text-mute">{d(l.start_date)} – {d(l.move_out_date ?? l.end_date)}</span></span>
                        <Link href={`/monthly/lease/${l.id}`} className="link text-xs">{t("ดูประวัติ", "View")}</Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </details>
        );
      })}
      {prop.role === "owner" && trash.length > 0 && (
        <details className="card" data-trash>
          <summary className="cursor-pointer font-semibold">{t(`ถังขยะ (${trash.length})`, `Trash (${trash.length})`)}</summary>
          <ul className="mt-2 divide-y divide-line text-sm">
            {trash.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2 py-2" data-trash-doc={d.id}>
                <span className="min-w-0 flex-1"><b>{t("ห้อง", "Room")} {d.room_code}</b> · {d.title}
                  <span className="block text-xs text-mute">{t("ลบเมื่อ", "Deleted")} {fmtDate(d.removed_at!.slice(0, 10), lang, { dateStyle: "medium" })} · {d.removed_reason}</span></span>
                <form action={roomDocumentTrashAction}>
                  <input type="hidden" name="back" value={back} /><input type="hidden" name="doc" value={d.id} /><input type="hidden" name="restore" value="1" />
                  <button className="btn min-h-10">{t("กู้คืน", "Restore")}</button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-mute">{t("ไฟล์เข้ารหัสเก็บในฐานข้อมูล เปิดได้เฉพาะเจ้าของหรือผู้ที่ได้รับสิทธิ์ สัญญา ทุกการเปิดถูกบันทึก ไฟล์ Word เก็บไว้ตามต้นฉบับ และมี PDF ไว้เปิดดูบนเว็บ",
        "Files are encrypted; only the owner or people with the contracts permission can open them, and every open is logged. Word originals are kept as they are, with a PDF to view on the web.")}</p>
    </div>
  );
}

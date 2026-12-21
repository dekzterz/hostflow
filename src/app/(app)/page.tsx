import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { loadAlerts } from "@/lib/alerts-load";
import { dueState, fmtDue } from "@/lib/alerts";
import { Icon } from "@/components/Icon";
import { AlertCard } from "@/components/AlertCard";
import { RoomBoardView } from "@/components/RoomBoardView";
import Overview from "./overview/page";

type BoardRow = { room_code: string; check_in_date: string; check_out_date: string; prepared: boolean; status: string };

/** First screen. People who look after monthly rooms land on the room board (ผังห้อง & บิล); housekeeping keeps the day overview. */
export default async function Home({ searchParams }: PageProps<"/">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const prop = properties[0];
  if (!can(prop, "guests") && !can(prop, "finance_view")) return <Overview />;
  const { t, lang } = await getT();
  const today = todayInBangkok();

  const [alerts, { data: board }] = await Promise.all([
    loadAlerts(),
    supabase.rpc("housekeeping_board", { p_property: prop.property_id, p_from: today, p_to: today }),
  ]);
  const banners = alerts.items.filter((a) => a.banner && !a.done);
  const rows = ((board ?? []) as BoardRow[]).filter((r) => r.status !== "cancelled");
  const ins = rows.filter((r) => r.check_in_date === today);
  const outs = rows.filter((r) => r.check_out_date === today);

  const top = (
    <>
      {/* Visual alerts first: colour + icon + words + due time, never sound alone. */}
      {banners.length > 0 && (
        <section className="space-y-2" aria-label={t("เรื่องที่ต้องรู้ตอนนี้", "Needs attention now")}>
          {banners.map((a) => (
            <AlertCard key={a.key} href={a.href} tone={a.tone} icon={a.icon} title={t(...a.title)}
              detail={`${t(...a.detail)}${a.due ? ` · ${dueState(a.due, alerts.now) === "overdue" ? t("เลยกำหนด", "overdue since") : t("ครบกำหนด", "due")} ${fmtDue(a.due, lang)}` : ""}`} />
          ))}
        </section>
      )}
      {/* Daily rooms (Airbnb / direct) today, in one line, with the full overview one tap away. */}
      <div className="flex flex-wrap items-center gap-2 text-sm" data-today>
        <Link href="/calendar" className="inline-flex min-h-10 items-center gap-2 rounded-full border border-line bg-panel px-3">
          <Icon name="bed" className="size-4 text-sage" />
          {t(`รายวันวันนี้: เข้า ${ins.length} · ออก ${outs.length}`, `Daily today: in ${ins.length} · out ${outs.length}`)}
          {ins.length + outs.length > 0 && <span className="text-mute">({t("ห้อง", "room")} {[...new Set([...ins, ...outs].map((r) => r.room_code))].join(", ")})</span>}
        </Link>
        <Link href="/overview" className="inline-flex min-h-10 items-center gap-2 rounded-full border border-line bg-panel px-3"><Icon name="chart" className="size-4 text-sage" />{t("ภาพรวมทั้งหมด ›", "Full overview ›")}</Link>
      </div>
    </>
  );
  return <RoomBoardView sp={sp} base="/" top={top} />;
}

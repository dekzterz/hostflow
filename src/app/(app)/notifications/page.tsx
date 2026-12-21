import Link from "next/link";
import { getT } from "@/lib/i18n";
import { loadAlerts, type AlertWithState } from "@/lib/alerts-load";
import { dueState, fmtDue } from "@/lib/alerts";
import { Icon } from "@/components/Icon";
import { Notice } from "@/components/Notice";
import { setAlertStateAction } from "./actions";

const TABS = ["todo", "unread", "done", "all"] as const;
type Tab = (typeof TABS)[number];

/** Notification centre: every alert shows when it is due; "read" and "done" are separate. Visual only, no sound. */
export default async function Notifications({ searchParams }: PageProps<"/notifications">) {
  const sp = await searchParams;
  const { t, lang } = await getT();
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "todo";
  const { items, now } = await loadAlerts();
  const counts = {
    todo: items.filter((x) => !x.done).length,
    unread: items.filter((x) => !x.read && !x.done).length,
    done: items.filter((x) => x.done).length,
    all: items.length,
  };
  const shown = items.filter((x) => (tab === "todo" ? !x.done : tab === "unread" ? !x.read && !x.done : tab === "done" ? x.done : true));
  const label: Record<Tab, string> = { todo: t("ต้องทำ", "To do"), unread: t("ยังไม่อ่าน", "Unread"), done: t("เสร็จแล้ว", "Done"), all: t("ทั้งหมด", "All") };
  const unreadKeys = items.filter((x) => !x.read && !x.done).map((x) => x.key);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{t("การแจ้งเตือน", "Notifications")}</h1>
          <p className="text-sm text-mute">{t("แจ้งด้วยสี ไอคอน และข้อความ ไม่ใช้เสียง", "Shown with colour, icon and words, never sound alone")}</p>
        </div>
        {unreadKeys.length > 0 && (
          <form action={setAlertStateAction}>
            <input type="hidden" name="tab" value={tab} /><input type="hidden" name="read" value="1" />
            {unreadKeys.map((k) => <input key={k} type="hidden" name="key" value={k} />)}
            <button className="btn min-h-10 text-sm">{t("อ่านทั้งหมดแล้ว", "Mark all read")}</button>
          </form>
        )}
      </div>
      <Notice sp={sp} lang={lang} />
      <nav className="flex flex-wrap gap-2" aria-label={t("กรองการแจ้งเตือน", "Filter notifications")}>
        {TABS.map((k) => (
          <Link key={k} href={`/notifications?tab=${k}`} aria-current={tab === k ? "page" : undefined}
            className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border-[1.5px] px-4 text-sm ${tab === k ? "border-sage bg-sage font-semibold text-sage-ink" : "border-field bg-panel"}`}>
            {label[k]} <span className="tabular-nums">{counts[k]}</span>
          </Link>
        ))}
      </nav>

      {shown.length === 0 ? (
        <p className="card text-center text-sm text-mute">{tab === "done" ? t("ยังไม่มีรายการที่ทำเสร็จ", "Nothing marked done yet") : t("ไม่มีเรื่องค้าง เยี่ยมมาก", "Nothing waiting. All clear")}</p>
      ) : (
        <ul className="space-y-2">
          {shown.map((a) => <Item key={a.key} a={a} now={now} tab={tab} lang={lang} />)}
        </ul>
      )}
    </div>
  );
}

function Item({ a, now, tab, lang }: { a: AlertWithState; now: string; tab: Tab; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const ds = dueState(a.due, now);
  const bar = a.done ? "border-l-line" : a.tone === "bad" ? "border-l-bad" : a.tone === "warn" ? "border-l-warn" : "border-l-sage";
  const iconC = a.done ? "text-mute" : a.tone === "bad" ? "text-bad" : a.tone === "warn" ? "text-warn" : "text-sage";
  const hidden = (name: string, v: string) => <input type="hidden" name={name} value={v} />;
  return (
    <li className={`card border-l-4 ${bar} space-y-2`}>
      <div className="flex items-start gap-3">
        <Icon name={a.icon} className={`mt-0.5 size-6 shrink-0 ${iconC}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {!a.read && !a.done && <span className="size-2.5 rounded-full bg-bad" aria-label={t("ยังไม่อ่าน", "Unread")} />}
            <Link href={a.href} className="font-semibold">{t(...a.title)}</Link>
            {a.done && <span className="rounded-full bg-ok-bg px-2 text-xs font-semibold text-ok">{t("เสร็จแล้ว", "Done")}</span>}
          </div>
          <p className="text-sm text-mute">{t(...a.detail)}</p>
          <p className={`mt-1 inline-flex items-center gap-1 text-sm font-medium ${ds === "overdue" && !a.done ? "text-bad" : ds === "today" && !a.done ? "text-warn" : "text-mute"}`}>
            <Icon name="calendar" className="size-4" />
            {a.due ? `${ds === "overdue" ? t("เลยกำหนด ", "Overdue since ") : t("ครบกำหนด ", "Due ")}${fmtDue(a.due, lang, true)}` : t("ไม่มีกำหนดเวลา", "No deadline")}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <form action={setAlertStateAction}>{hidden("tab", tab)}{hidden("key", a.key)}{hidden("read", a.read ? "0" : "1")}
          <button className="btn min-h-10 text-sm" disabled={a.done}>{a.read ? t("ยังไม่อ่าน", "Mark unread") : t("อ่านแล้ว", "Mark read")}</button>
        </form>
        <form action={setAlertStateAction}>{hidden("tab", tab)}{hidden("key", a.key)}{hidden("done", a.done ? "0" : "1")}
          <button className={a.done ? "btn min-h-10 text-sm" : "btn-primary min-h-10 text-sm"}>{a.done ? t("ยังไม่เสร็จ", "Not done") : t("ทำเสร็จแล้ว", "Mark done")}</button>
        </form>
        <Link href={a.href} className="btn min-h-10 text-sm">{t("เปิด", "Open")} ›</Link>
      </div>
    </li>
  );
}

export type LinkRow = { id: string; expires_at: string; revoked_at: string | null; created_at: string; submissions?: number; max_submissions?: number; opened_at?: string | null };
/** Recent share links with their state and a revoke button. */
export function LinkList({ rows, back, action, t, lang, extra, now }: {
  now: number; rows: LinkRow[]; back: string; action: (f: FormData) => Promise<void>; t: (a: string, b: string) => string; lang: "th" | "en"; extra?: (r: LinkRow) => string;
}) {
  if (!rows.length) return null;
  const dt = (v: string) => new Date(v).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" });
  return (
    <ul className="divide-y divide-line text-xs">
      {rows.slice(0, 5).map((r) => {
        const live = !r.revoked_at && Date.parse(r.expires_at) > now;
        return (
          <li key={r.id} className="flex items-center justify-between gap-2 py-1.5">
            <span className={live ? "" : "text-mute line-through"}>
              {t("สร้าง", "Made")} {dt(r.created_at)} · {t("หมดอายุ", "expires")} {dt(r.expires_at)}{extra ? ` · ${extra(r)}` : ""}{r.opened_at ? ` · ${t("เปิดแล้ว", "opened")}` : ""}
            </span>
            {live && (
              <form action={action}><input type="hidden" name="back" value={back} /><input type="hidden" name="link" value={r.id} />
                <button className="text-bad underline">{t("ยกเลิกลิงก์", "Revoke")}</button></form>
            )}
          </li>
        );
      })}
    </ul>
  );
}

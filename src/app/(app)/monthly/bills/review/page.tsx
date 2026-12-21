import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { fmtMoney } from "@/lib/booking";
import { monthName, shiftMonth } from "@/lib/rent";
import { issueAllAction } from "../../actions";
import { cycleMonth, pickMonth } from "@/lib/cycle";

type Ln = { kind: string; amount: number; quantity: number | null; prev_reading: number | null };
const COLS = ["rent", "electric", "water", "common"] as const;

/** Every draft bill of the building for one month, side by side, before anything is issued. Read-only except "issue ready". */
export default async function ReviewDrafts({ searchParams }: PageProps<"/monthly/bills/review">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "finance_view")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูบิล", "You don't have permission to see bills")}</p>;
  const edit = can(prop, "finance_edit");
  const month = pickMonth(sp.month, await cycleMonth(supabase, properties[0].property_id, todayInBangkok()));
  const { data } = await supabase.from("invoices")
    .select("id,total,needs_review,source,leases(rooms(code)),invoice_lines(kind,amount,quantity,prev_reading)")
    .eq("property_id", prop.property_id).eq("kind", "monthly").eq("status", "draft").eq("period_month", `${month}-01`);
  const rows = (data ?? []).map((b) => {
    const lines = (b.invoice_lines ?? []) as Ln[];
    const by = (k: string) => lines.filter((l) => l.kind === k).reduce((a, l) => a + Number(l.amount), 0);
    const units = lines.filter((l) => l.kind === "electric" && l.prev_reading !== null).reduce((a, l) => a + Number(l.quantity ?? 0), 0);
    return {
      id: b.id, room: (b.leases as unknown as { rooms: { code: string } | null } | null)?.rooms?.code ?? "?",
      rent: by("rent"), electric: by("electric"), water: by("water"), common: by("common"),
      other: lines.filter((l) => !(COLS as readonly string[]).includes(l.kind)).reduce((a, l) => a + Number(l.amount), 0),
      units, total: Number(b.total), warn: b.needs_review as string | null, imported: b.source === "import",
    };
  }).sort((a, b) => a.room.localeCompare(b.room, "en", { numeric: true }));
  const own = rows.filter((r) => !r.imported);
  const ready = own.filter((r) => !r.warn);
  const sum = (k: "rent" | "electric" | "water" | "common" | "other" | "total" | "units") => own.reduce((a, r) => a + r[k], 0);
  const head = [t("ห้อง", "Room"), t("ค่าเช่า", "Rent"), t("ค่าไฟ", "Electric"), t("ค่าน้ำ", "Water"), t("ส่วนกลาง", "Common"), t("อื่น ๆ", "Other"), t("รวม", "Total")];

  return (
    <div className="space-y-4">
      <Link href={`/monthly/bills?month=${month}`} className="text-sm text-sage">← {t("ออกบิลรายเดือน", "Monthly bills")}</Link>
      <h1 className="text-2xl font-semibold">{t("ตรวจร่างบิลทั้งหอ", "Check all draft bills")}</h1>
      <nav className="flex items-center justify-between rounded-xl bg-soft p-1">
        <Link href={`/monthly/bills/review?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl hover:bg-hover" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="font-semibold">{monthName(month, lang)}</span>
        <Link href={`/monthly/bills/review?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl hover:bg-hover" aria-label={t("เดือนถัดไป", "Next month")}>›</Link>
      </nav>
      <p className="text-sm text-mute">{t("หน้านี้แสดงบิลร่างเท่านั้น ยังไม่มีเลขที่ ผู้เช่ายังไม่เห็น และยังไม่นับเป็นยอดค้าง แก้แต่ละห้องได้โดยกดเลขห้อง", "Drafts only: no number yet, tenants can't see them and they aren't counted as owed. Tap a room to fix it.")}</p>

      <div className="grid grid-cols-3 gap-2 text-center text-sm">
        <div className="card p-2"><div className="text-xs text-mute">{t("ร่าง", "Drafts")}</div><b>{own.length}</b></div>
        <div className="card p-2"><div className="text-xs text-mute">{t("พร้อมออก", "Ready")}</div><b className="text-ok">{ready.length}</b></div>
        <div className="card p-2"><div className="text-xs text-mute">{t("ต้องตรวจ", "Check")}</div><b className={own.length - ready.length ? "text-bad" : ""}>{own.length - ready.length}</b></div>
      </div>

      {own.length === 0 ? <p className="card text-sm text-mute">{t("ไม่มีบิลร่างของเดือนนี้", "No draft bills this month")}</p> : (
        <div className="card overflow-x-auto p-0">
          <table className="w-full min-w-[42rem] text-sm tabular-nums">
            <caption className="sr-only">{t("ร่างบิลทั้งหอ", "All draft bills")}</caption>
            <thead className="bg-soft text-xs text-mute"><tr>{head.map((h, i) => <th key={h} scope="col" className={`px-3 py-2 font-medium ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
            <tbody>
              {own.map((r) => (
                <tr key={r.id} className={`border-t border-line ${r.warn ? "bg-bad-bg" : ""}`}>
                  <th scope="row" className="px-3 py-2 text-left font-semibold">
                    <Link className="link" href={`/monthly/bill/${r.id}`}>{r.room}</Link>
                    {r.warn && <span className="block text-xs font-normal text-bad">⚠ {r.warn}</span>}
                  </th>
                  <td className="px-3 py-2 text-right">{fmtMoney(r.rent)}</td>
                  <td className="px-3 py-2 text-right">{fmtMoney(r.electric)}{r.units ? <span className="block text-xs text-mute">{r.units} {t("หน่วย", "units")}</span> : null}</td>
                  <td className="px-3 py-2 text-right">{fmtMoney(r.water)}</td>
                  <td className="px-3 py-2 text-right">{fmtMoney(r.common)}</td>
                  <td className="px-3 py-2 text-right">{r.other ? fmtMoney(r.other) : "–"}</td>
                  <td className="px-3 py-2 text-right font-semibold">{fmtMoney(r.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t-2 border-line font-semibold">
              <tr>
                <th scope="row" className="px-3 py-2 text-left">{t("รวมทั้งหอ", "Building total")}</th>
                <td className="px-3 py-2 text-right">{fmtMoney(sum("rent"))}</td>
                <td className="px-3 py-2 text-right">{fmtMoney(sum("electric"))}<span className="block text-xs font-normal text-mute">{sum("units")} {t("หน่วย", "units")}</span></td>
                <td className="px-3 py-2 text-right">{fmtMoney(sum("water"))}</td>
                <td className="px-3 py-2 text-right">{fmtMoney(sum("common"))}</td>
                <td className="px-3 py-2 text-right">{fmtMoney(sum("other"))}</td>
                <td className="px-3 py-2 text-right">฿{fmtMoney(sum("total"))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {rows.length > own.length && <p className="text-xs text-mute">{t(`ไม่รวมบิลนำเข้าจากระบบเดิม ${rows.length - own.length} ใบ (ยังไม่ยืนยันยอด)`, `${rows.length - own.length} imported bill(s) are left out (not confirmed)`)}</p>}
      {edit && ready.length > 0 && (
        <form action={issueAllAction}><input type="hidden" name="month" value={month} />
          <button className="btn-primary w-full">{t(`ออกบิลที่พร้อม ${ready.length} ใบ (ห้องที่มีคำเตือนจะยังเป็นร่าง)`, `Issue ${ready.length} ready bill(s) (rooms with warnings stay drafts)`)}</button>
          <p className="mt-1 text-xs text-mute">{t("ออกแล้วได้เลขที่และแก้ไม่ได้ ระบบไม่ออกบิลห้องเดียวกันเดือนเดียวกันซ้ำ", "Issued bills get a number and are locked. One bill per room per month.")}</p>
        </form>
      )}
    </div>
  );
}

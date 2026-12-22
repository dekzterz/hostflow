import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { fmtMoney } from "@/lib/booking";
import { commitAction, discardAction } from "../actions";

type Summary = {
  rows: number; create: number; update: number; skip_duplicate: number; error: number; file_total: number; create_total: number;
  expected_rows: number | null; expected_total: number | null; rows_match: boolean | null; total_match: boolean | null;
  by_mode?: Record<string, number> | null; deposit_total?: number | null; legacy_status?: Record<string, number> | null;
  by_month?: Record<string, { rows: number; total: number }> | null; warnings?: number;
};
const ACT: Record<string, [string, string, string]> = {
  create: ["เพิ่มใหม่", "Create", "text-sage"], update: ["อัปเดต", "Update", "text-ink"],
  skip_duplicate: ["ข้าม (มีแล้ว)", "Skip (exists)", "text-mute"], error: ["ผิดพลาด", "Error", "text-bad"],
};

export default async function ImportJob({ params, searchParams }: PageProps<"/import/[job]">) {
  const { job } = await params;
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  if (properties[0].role !== "owner") return <p className="card">{t("เฉพาะเจ้าของที่พักนำเข้าข้อมูลได้", "Only the owner can import data")}</p>;
  const { data: j } = await supabase.from("import_jobs").select("id,source,file_name,status,created_at,committed_at,expected").eq("id", job).maybeSingle();
  if (!j) notFound();
  const filter = typeof sp.f === "string" && sp.f in ACT ? sp.f : null;
  const [{ data: sum }, { data: rows }, { count: fillCount }] = await Promise.all([
    j.status === "preview" ? supabase.rpc("import_reconcile", { p_job: job }) : supabase.from("import_jobs").select("summary").eq("id", job).single().then((r) => ({ data: r.data?.summary })),
    (() => { let q = supabase.from("import_rows").select("row_no,data,action,message").eq("job_id", job).order("row_no").limit(300); if (filter) q = q.eq("action", filter); return q; })(),
    // old bills already imported that will only get the tenant name / address filled in (amounts unchanged)
    j.source === "excel_month" && j.status === "preview"
      ? supabase.from("import_rows").select("id", { count: "exact", head: true }).eq("job_id", job).eq("action", "skip_duplicate").like("message", "%เติมชื่อ%")
      : Promise.resolve({ count: 0 }),
  ]);
  const fill = fillCount ?? 0;
  const s = (sum ?? {}) as Summary;
  const money = (n: number | null | undefined) => `฿${fmtMoney(Number(n ?? 0))}`;
  const label = (d: Record<string, unknown>) => {
    const v = (k: string) => (d[k] ?? "") as string;
    switch (j.source) {
      case "rooms": return `${v("code")} · ${v("rental_mode") || "monthly"}${v("monthly_rent") ? ` · ฿${v("monthly_rent")}` : ""}`;
      case "tenants": return `${v("room")} · ${v("full_name")} · ${v("start_date")} · ฿${v("monthly_rent")}`;
      case "bookings": return `${v("room")} · ${v("check_in_date")} → ${v("check_out_date")} · ${v("channel") || "airbnb"}${v("gross_amount") ? ` · ฿${v("gross_amount")}` : ""}`;
      case "excel_month": return `${v("month").slice(0, 7)} · ${v("room")}${v("tenant_name") ? ` · ${v("tenant_name")}` : ""}${v("rent") ? ` · ${t("ค่าห้อง", "rent")} ${v("rent")}` : ""}${v("e_curr") ? ` · ${t("มิเตอร์", "meter")} ${v("e_prev")}→${v("e_curr")}` : ""}${v("total") ? ` · ${t("รวม", "total")} ฿${v("total")}` : ""}`;
      default: return `${v("room")} · ${v("period_month")} · ฿${v("total")}${v("legacy_status") ? ` · ${v("legacy_status")}` : ""}`;
    }
  };
  const match = (ok: boolean | null) => ok === null ? null : ok
    ? <span className="text-sage">✓ {t("ตรง", "match")}</span> : <span className="font-medium text-bad">✗ {t("ไม่ตรง", "mismatch")}</span>;

  return (
    <div className="space-y-4">
      <Link href="/import" className="text-sm text-sage">← {t("นำเข้าข้อมูล", "Import")}</Link>
      <h1 className="text-xl font-semibold">{t("ตัวอย่างและกระทบยอด", "Preview and reconciliation")}</h1>
      <p className="text-sm text-mute">{j.file_name}</p>
      <Notice sp={sp} lang={lang} />
      {j.status === "committed" && <p className="rounded-xl bg-sage2 p-3 text-sm">✓ {t("นำเข้าแล้ว", "Imported")} {s.create + s.update} {t("แถว", "rows")}</p>}
      {j.status === "discarded" && <p className="rounded-xl bg-soft p-3 text-sm">{t("ยกเลิกแล้ว ข้อมูลในไฟล์ถูกลบออกจากระบบ", "Discarded; the file's rows were deleted")}</p>}

      <section className="card space-y-1 text-sm">
        <h2 className="font-semibold">{t("กระทบยอด", "Reconciliation")}</h2>
        <div className="flex justify-between"><span className="text-mute">{t("แถวในไฟล์", "Rows in file")}</span><span>{s.rows} {s.expected_rows !== null && <>/ {t("ควรมี", "expected")} {s.expected_rows} {match(s.rows_match)}</>}</span></div>
        <div className="flex justify-between"><span className="text-mute">{t("ยอดรวมในไฟล์", "File total")}</span><span>{money(s.file_total)} {s.expected_total !== null && <>/ {money(s.expected_total)} {match(s.total_match)}</>}</span></div>
        <div className="flex justify-between"><span className="text-mute">{t("ยอดที่จะนำเข้า", "Total to import")}</span><span>{money(s.create_total)}</span></div>
        {s.deposit_total != null && <div className="flex justify-between"><span className="text-mute">{t("เงินประกันรวม (แยกจากรายได้)", "Deposits (kept apart from income)")}</span><span>{money(s.deposit_total)}</span></div>}
        {s.by_mode && <div className="flex justify-between"><span className="text-mute">{t("ตามประเภทห้อง", "By room type")}</span><span>{Object.entries(s.by_mode).map(([k, n]) => `${k} ${n}`).join(" · ")}</span></div>}
        {s.legacy_status && <div className="flex justify-between"><span className="text-mute">{t("สถานะในระบบเดิม", "Status in old system")}</span><span>{Object.entries(s.legacy_status).map(([k, n]) => `${k} ${n}`).join(" · ")}</span></div>}
        {s.by_month && Object.entries(s.by_month).sort().map(([m, x]) => (
          <div key={m} className="flex justify-between"><span className="text-mute">{m}</span><span>{x.rows} {t("ห้อง", "rooms")} · {money(x.total)}</span></div>
        ))}
        {!!s.warnings && <div className="flex justify-between"><span className="text-mute">{t("แถวที่มีข้อสังเกต", "Rows with a note")}</span><span className="text-warn">{s.warnings}</span></div>}
        {j.source === "excel_month" && (
          <div className="space-y-1 rounded-xl bg-warn-bg p-2 text-xs text-warn">
            <p>{t("ข้อมูลนี้เข้าเป็น ประวัติบิลย้อนหลังที่ยังไม่ยืนยันสถานะ ไม่นับเป็นรายรับหรือลูกหนี้ ไม่สร้างบิล", "This becomes unverified bill history: not income, not receivables, no bills are created.")}</p>
            {(j.expected as { opening_meters?: boolean; opening_month?: string; billing_from?: string } | null)?.opening_meters
              ? <p>{t(`เลขมิเตอร์ไฟเดือน ${(j.expected as { opening_month: string }).opening_month.slice(0, 7)} จะเป็นเลขตั้งต้น และ HostFlow จะเริ่มออกบิลตั้งแต่ ${(j.expected as { billing_from: string }).billing_from.slice(0, 7)}`, `Readings for ${(j.expected as { opening_month: string }).opening_month.slice(0, 7)} become opening readings; HostFlow bills from ${(j.expected as { billing_from: string }).billing_from.slice(0, 7)}`)}</p>
              : <p>{t("ไม่ได้เลือกนำเข้าเลขมิเตอร์ตั้งต้น", "Opening meter readings not selected")}</p>}
            {((j.expected as { notes?: string[] } | null)?.notes ?? []).map((n, i) => <p key={i}>⚠ {n}</p>)}
          </div>
        )}
        {j.source === "bills" && <p className="rounded-xl bg-warn-bg p-2 text-xs text-warn">{t("บิลเก่าจะเข้าเป็น \"บิลร่าง รอตรวจ\" ยังไม่นับเป็นยอดค้างชำระ จนกว่าคุณจะตรวจทีละใบแล้วกดออกบิล หรือยกเลิก", "Old bills come in as drafts to review. They are not counted as owed until you check and issue (or void) each one.")}</p>}
      </section>

      <div className="flex flex-wrap gap-2 text-xs">
        <Link href={`/import/${job}`} className={`rounded-full px-3 py-1 ${!filter ? "bg-sage text-sage-ink" : "bg-soft"}`}>{t("ทั้งหมด", "All")} {s.rows}</Link>
        {Object.entries(ACT).map(([k, v]) => (
          <Link key={k} href={`/import/${job}?f=${k}`} className={`rounded-full px-3 py-1 ${filter === k ? "bg-sage text-sage-ink" : "bg-soft"}`}>{lang === "en" ? v[1] : v[0]} {s[k as keyof Summary] as number}</Link>
        ))}
      </div>
      <ul className="card divide-y divide-line text-sm">
        {(rows ?? []).map((r) => (
          <li key={r.row_no} className="flex justify-between gap-2 py-1.5">
            <span className="min-w-0"><span className="text-mute">#{r.row_no}</span> {label(r.data as Record<string, unknown>)}{r.message && <span className="block text-xs text-mute">{r.message}</span>}</span>
            <span className={`shrink-0 ${ACT[r.action][2]}`}>{lang === "en" ? ACT[r.action][1] : ACT[r.action][0]}</span>
          </li>
        ))}
        {!rows?.length && <li className="py-2 text-mute">{t("ไม่มีแถว", "No rows")}</li>}
      </ul>

      {j.status === "preview" && (
        <section className="card space-y-2 text-sm">
          <form action={commitAction} className="space-y-2">
            <input type="hidden" name="job" value={job} />
            <label className="flex items-start gap-2"><input type="checkbox" name="confirm" value="yes" className="mt-1 size-5" />
              <span>{t(`ตรวจแล้ว นำเข้า ${s.create + s.update} แถว (แถวที่ผิดพลาดหรือมีแล้วจะถูกข้าม)`, `Checked. Import ${s.create + s.update} rows (errors and existing rows are skipped)`)}
                {fill > 0 && <span className="block text-xs text-mute" data-fill-names={fill}>{t(`และเติมชื่อ/ที่อยู่ผู้เช่าให้บิลเก่า ${fill} แถว (ยอดเงินไม่เปลี่ยน)`, `and fill in the tenant name/address on ${fill} old bill(s) (amounts unchanged)`)}</span>}</span></label>
            <button className="btn-primary w-full" disabled={s.create + s.update + fill === 0}>{t("ยืนยันนำเข้า", "Import now")}</button>
          </form>
          <form action={discardAction}><input type="hidden" name="job" value={job} /><button className="btn w-full">{t("ยกเลิก และลบข้อมูลไฟล์นี้", "Discard and delete this file's rows")}</button></form>
        </section>
      )}
    </div>
  );
}

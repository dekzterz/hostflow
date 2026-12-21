import Link from "next/link";
import { Icon, type IconName } from "@/components/Icon";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { Notice } from "@/components/Notice";
import { fmtMoney } from "@/lib/booking";
import { monthName, shiftMonth } from "@/lib/rent";
import { normalizeRound } from "@/lib/meter";
import { cycleMonth, pickMonth } from "@/lib/cycle";

type Bill = { id: string; status: string; total: number; paid: number; needs_review: boolean; source: string };
type Step = { n: number; key: string; icon: IconName; title: string; when: string; status: string; done: boolean; href: string; action: string; extra?: React.ReactNode };

/**
 * จัดการค่าเช่าประจำเดือน: the month's rent work in the order it happens, one card per step.
 * Reads only; every button opens the page that does the step (nothing new is calculated here).
 */
export default async function MonthlyRent({ searchParams }: PageProps<"/monthly/rent">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "guests") && !can(prop, "finance_view"))
    return <p className="card">{t("คุณไม่มีสิทธิ์ดูค่าเช่า", "You don't have permission to see rent")}</p>;
  const money = can(prop, "finance_view");
  const cycle = await cycleMonth(supabase, prop.property_id, todayInBangkok());
  const month = pickMonth(sp.month, cycle, cycle);

  const [{ data: rd }, { data: bills }, { data: slips }, { count: oldCount }] = await Promise.all([
    supabase.rpc("meter_round", { p_property: prop.property_id, p_month: `${month}-01`, p_kind: "electric" }),
    money ? supabase.from("invoices").select("id,status,total,paid,needs_review,source").eq("property_id", prop.property_id)
      .eq("kind", "monthly").eq("period_month", `${month}-01`).neq("status", "void") : Promise.resolve({ data: [] as Bill[] }),
    money ? supabase.from("payment_slips").select("id").eq("property_id", prop.property_id).eq("status", "pending") : Promise.resolve({ data: [] as { id: string }[] }),
    prop.role === "owner" ? supabase.from("legacy_bills").select("id", { count: "exact", head: true }).eq("property_id", prop.property_id).eq("period_month", `${month}-01`)
      : Promise.resolve({ count: 0 }),
  ]);
  const r = rd ? normalizeRound(rd as Record<string, unknown>) : null;
  const list = (bills ?? []) as Bill[];
  const drafts = list.filter((b) => b.status === "draft");
  const toCheck = drafts.filter((b) => b.needs_review).length;
  const issued = list.filter((b) => b.status !== "draft");
  const paid = issued.filter((b) => b.status === "paid");
  const open = issued.filter((b) => b.status === "issued" || b.status === "partial");
  const owed = open.reduce((s, b) => s + Number(b.total) - Number(b.paid), 0);
  const collected = issued.reduce((s, b) => s + Number(b.paid), 0);
  const nSlips = (slips ?? []).length;

  // Excel cycle: bill for month M is read on the read day and issued on the bill day of month M-1, due in month M.
  const pm = shiftMonth(month, -1);
  const dm = (day: number | undefined, m: string) => (day ? `${day} ${monthName(m, lang)}` : monthName(m, lang));
  const meterLeft = r ? r.required - r.done : 0;

  const steps: Step[] = [
    { n: 1, key: "meter", icon: "bolt", title: t("จดมิเตอร์ไฟทุกห้อง", "Read every electric meter"), when: t(`วันที่ ${dm(r?.read_day, pm)}`, `On ${dm(r?.read_day, pm)}`),
      status: r ? t(`จดแล้ว ${r.done} / ${r.required} ห้อง`, `${r.done} / ${r.required} read`) : "-", done: !!r && r.required > 0 && meterLeft === 0,
      href: `/monthly/meters/round?month=${month}`, action: meterLeft > 0 ? t("จดต่อ", "Continue") : t("ดูเลขที่จด", "See readings") },
    ...(money ? [
      { n: 2, key: "issue", icon: "bill" as IconName, title: t("ตรวจและออกบิล", "Check and issue bills"), when: t(`วันที่ ${dm(r?.bill_day, pm)}`, `On ${dm(r?.bill_day, pm)}`),
        status: list.length === 0 ? t("ยังไม่ได้สร้างบิลเดือนนี้", "No bills yet for this month")
          : t(`ออกแล้ว ${issued.length} ใบ · ร่างรอออก ${drafts.length} ใบ${toCheck ? ` (ต้องตรวจ ${toCheck})` : ""}`, `${issued.length} issued · ${drafts.length} drafts${toCheck ? ` (${toCheck} to check)` : ""}`),
        done: list.length > 0 && drafts.length === 0,
        href: drafts.length ? `/monthly/bills/review?month=${month}` : `/monthly/bills?month=${month}`,
        action: drafts.length ? t("ตรวจบิลร่าง", "Check drafts") : list.length ? t("ดูบิล", "See bills") : t("สร้างบิล", "Make bills") },
      { n: 3, key: "print", icon: "printer" as IconName, title: t("พิมพ์หรือส่งใบแจ้งค่าเช่า", "Print or send rent notices"), when: t("หลังออกบิล", "After issuing"),
        status: issued.length ? t(`พร้อมพิมพ์ ${issued.length} ห้อง`, `${issued.length} ready`) : t("ต้องออกบิลก่อน", "Issue bills first"), done: false,
        href: `/doc/invoices?month=${month}`, action: t("พิมพ์ทุกห้อง (PDF)", "Print all (PDF)"),
        extra: issued.length ? <Link href={`/monthly/bills/send?month=${month}`} className="link text-sm">{t("ส่งทีละห้องทางแชตของคุณเอง ›", "Send room by room from your own chat ›")}</Link> : undefined },
      { n: 4, key: "pay", icon: "wallet" as IconName, title: t("รับเงินและตรวจสลิป", "Record payments and check slips"), when: t(`ครบกำหนด ${dm(r?.due_day, month)}`, `Due ${dm(r?.due_day, month)}`),
        status: issued.length ? t(`จ่ายแล้ว ${paid.length} / ${issued.length} ห้อง · ค้าง ฿${fmtMoney(owed)}${nSlips ? ` · สลิปรอตรวจ ${nSlips}` : ""}`,
          `${paid.length} / ${issued.length} paid · ฿${fmtMoney(owed)} owed${nSlips ? ` · ${nSlips} slips` : ""}`) : "-",
        done: issued.length > 0 && open.length === 0 && nSlips === 0,
        href: nSlips ? "/monthly/slips" : `/monthly/bills?month=${month}#open`, action: nSlips ? t("ตรวจสลิป", "Check slips") : t("บันทึกรับเงิน", "Record payment") },
    ] : []),
  ];

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold">{t("จัดการค่าเช่าประจำเดือน", "Monthly rent")}</h1>
        <p className="text-sm text-mute">{t("ทำตามลำดับ 1 → 4 ทุกเดือน", "Do steps 1 → 4 every month")}</p>
      </div>
      <Notice sp={sp} lang={lang} />
      <nav className="flex items-center justify-between rounded-xl bg-soft p-1" aria-label={t("เลือกเดือน", "Choose month")}>
        <Link href={`/monthly/rent?month=${shiftMonth(month, -1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนก่อน", "Previous month")}>‹</Link>
        <span className="text-center font-semibold" data-rent-month={month}>{t("บิลเดือน", "Bills for")} {monthName(month, lang)}</span>
        {month < cycle ? <Link href={`/monthly/rent?month=${shiftMonth(month, 1)}`} className="grid size-11 place-items-center rounded-xl" aria-label={t("เดือนถัดไป", "Next month")}>›</Link> : <span className="size-11" />}
      </nav>

      {money && issued.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          <div className="card"><div className="text-sm text-mute">{t("เก็บได้แล้ว", "Collected")}</div><div className="text-2xl font-bold tabular-nums">฿{fmtMoney(collected)}</div></div>
          <div className="card"><div className="text-sm text-mute">{t("ยังค้าง", "Still owed")}</div><div className={`text-2xl font-bold tabular-nums ${owed > 0 ? "text-bad" : ""}`}>฿{fmtMoney(owed)}</div></div>
        </div>
      )}

      <ol className="space-y-3">
        {steps.map((s) => (
          <li key={s.key} className={`card space-y-2 ${s.done ? "border-ok/40" : ""}`} data-step={s.key} data-done={s.done ? "1" : "0"}>
            <div className="flex items-start gap-3">
              <span className={`grid size-10 shrink-0 place-items-center rounded-full text-sm font-bold ${s.done ? "bg-ok text-white" : "bg-sage2 text-sage"}`} aria-hidden>{s.done ? "✓" : s.n}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <b className="flex items-center gap-1.5"><Icon name={s.icon} className="size-4 text-sage" />{s.title}</b>
                  <span className="text-xs text-mute">{s.when}</span>
                </div>
                <p className="text-sm">{s.done ? <span className="text-ok">{t("เสร็จแล้ว", "Done")} · </span> : null}{s.status}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 pl-13">
              <Link href={s.href} className={s.done ? "btn min-h-10" : "btn-primary min-h-10"}>{s.action}</Link>
              {s.extra}
            </div>
          </li>
        ))}
      </ol>

      <nav className="card flex flex-wrap gap-x-4 gap-y-2 text-sm" aria-label={t("เพิ่มเติม", "More")}>
        {prop.role === "owner" && <Link href="/monthly/reconcile" className="link">{t("เทียบยอดกับ Excel รายห้อง ›", "Compare with Excel by room ›")}</Link>}
        {prop.role === "owner" && (oldCount ?? 0) > 0 && <Link href={`/monthly/history?month=${month}`} className="link">{t("ยอดเดือนนี้ใน Excel ›", "This month in Excel ›")}</Link>}
        {can(prop, "settings") && <Link href="/monthly/settings" className="link">{t("ตั้งค่าบิล (ค่าไฟต่อหน่วย ค่าน้ำ วันจด) ›", "Billing settings ›")}</Link>}
      </nav>
    </div>
  );
}

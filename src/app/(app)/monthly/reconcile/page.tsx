import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { fmtDate, fmtMoney } from "@/lib/booking";
import { MODE, pick } from "@/lib/rent";
import { currentContracts, openIssues, roomIssues, summary, type Field, type ReconRow } from "@/lib/recon";
import { reconApplyAction, reconDecideAction, reconEvidenceAction } from "../actions2b";

const FIELD: Record<Field | "other", [string, string]> = {
  tenant: ["ผู้เช่า", "Tenant"], monthly_rent: ["ค่าเช่า", "Rent"], start_date: ["วันเริ่มสัญญา", "Start date"], end_date: ["วันสิ้นสุดสัญญา", "End date"],
  occupants: ["จำนวนผู้พัก", "People"], deposit_amount: ["เงินประกันตามสัญญา", "Agreed deposit"], deposit_received: ["เงินประกันที่รับจริง", "Deposit received"],
  meter: ["เลขมิเตอร์ล่าสุด", "Latest meter"], room_status: ["สถานะห้อง", "Room status"], other: ["อื่น ๆ", "Other"],
};
const CHOICE: Record<string, [string, string]> = {
  hostflow: ["ใช้ค่าในระบบ", "Keep the system"], excel: ["ใช้ค่าจาก Excel", "Use Excel"], contract: ["ใช้ค่าจากสัญญา", "Use contract"],
  custom: ["ใส่ค่าที่ถูกต้องเอง", "Type the right value"], later: ["ไว้ทีหลัง", "Later"],
};

export default async function Reconcile({ searchParams }: PageProps<"/monthly/reconcile">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") return <p className="card">{t("เฉพาะเจ้าของเท่านั้น", "Owner only")}</p>;
  const today = todayInBangkok();
  const { data, error } = await supabase.rpc("reconciliation", { p_property: prop.property_id });
  if (error) return <p className="err">{error.message}</p>;
  const rows = (data ?? []) as ReconRow[];
  const sum = summary(rows, today);
  const show = sp.show === "all" ? "all" : "confirm";
  const list = show === "all" ? rows : rows.filter((r) => openIssues(r, today).length > 0);
  const excelRef = rows.find((r) => r.excel)?.excel;
  const pend = <span className="rounded-full bg-warn-bg px-2 py-0.5 text-xs text-warn">{t("รอยืนยัน", "To confirm")}</span>;
  const d = (v: string | null | undefined) => (v ? fmtDate(v, lang, { dateStyle: "medium" }) : null);

  return (
    <div className="space-y-4">
      <Link href="/monthly/rent" className="text-sm text-sage">← {t("จัดการค่าเช่าประจำเดือน", "Monthly rent")}</Link>
      <h1 className="text-2xl font-semibold">{t("ตรวจทานข้อมูลรายห้อง", "Check data room by room")}</h1>
      <p className="text-sm text-mute">
        {t("เทียบข้อมูลในระบบ (ที่นำเข้าจากเว็บเดิม) กับไฟล์ Excel และสัญญาเช่า ระบบไม่แก้ข้อมูลเองจนกว่าคุณจะกดยืนยันทีละรายการ",
          "Compares the system (imported from the old web system) with the Excel file and contracts. Nothing changes until you confirm each item.")}
      </p>
      <Notice sp={sp} lang={lang} />

      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="card p-3"><div className="text-xs text-mute">{t("ตรงกันแล้ว", "Matching")}</div><div className="text-2xl font-semibold">{sum.ok}</div></div>
        <div className={`card p-3 ${sum.confirm ? "text-warn" : ""}`}><div className="text-xs text-mute">{t("ห้องที่ต้องยืนยัน", "Rooms to confirm")}</div><div className="text-2xl font-semibold">{sum.confirm}</div></div>
        <div className="card p-3"><div className="text-xs text-mute">{t("ห้องว่าง", "Vacant")}</div><div className="text-2xl font-semibold">{sum.vacant}</div></div>
      </div>
      <p className="text-xs text-mute">
        {t("รายการที่ต้องยืนยันทั้งหมด", "Items to confirm")}: <b>{sum.items}</b> · Excel: {excelRef ? `${excelRef.ref}` : t("ยังไม่ได้นำเข้า (นำเข้าได้ที่ นำเข้าข้อมูล → Excel รายเดือน)", "not imported yet (Import → Monthly Excel)")}
        {" · "}{t("สัญญา", "Contracts")}: {rows.reduce((a, r) => a + r.contracts.length, 0)} {t("ฉบับ", "files")}
        {sum.storage > 0 && <>{" · "}{t("ห้องเก็บของ", "Storage")}: {sum.storage}</>}
        {sum.other > 0 && <>{" · "}{t("ห้องรายวัน/ปิดใช้งาน", "Daily / inactive rooms")}: {sum.other}</>}
      </p>
      <nav className="flex gap-2 text-sm">
        <Link href="/monthly/reconcile" className={`btn min-h-9 ${show === "confirm" ? "btn-primary" : ""}`}>{t("เฉพาะที่ต้องยืนยัน", "To confirm")}</Link>
        <Link href="/monthly/reconcile?show=all" className={`btn min-h-9 ${show === "all" ? "btn-primary" : ""}`}>{t("ทั้ง 26 ห้อง", "All rooms")} ({rows.length})</Link>
      </nav>

      <ul className="space-y-3">
        {list.map((r) => {
          const L = r.lease, X = r.excel, C = currentContracts(r)[0];
          const all = roomIssues(r, today);
          const open = openIssues(r, today);
          const pending = new Set(L?.pending ?? []);
          const back = `/monthly/reconcile${show === "all" ? "?show=all" : ""}#room-${r.room}`;
          const src = [L ? t("ระบบ", "System") : null, X ? `Excel ${X.as_of?.slice(0, 7) ?? ""}` : null, r.contracts.length ? `${t("สัญญา", "contract")} ×${r.contracts.length}` : null].filter(Boolean).join(" · ");
          return (
            <li key={r.room} id={`room-${r.room}`} className="card space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">{t("ห้อง", "Room")} {r.room}</h2>
                <span className={`rounded-full px-2 py-0.5 text-xs ${open.length ? "bg-warn-bg text-warn" : "bg-sage2 text-ink"}`}>
                  {open.length ? `${t("ต้องยืนยัน", "To confirm")} ${open.length}` : L ? t("ตรงกัน", "OK") : t("ว่าง", "Vacant")}
                </span>
              </div>
              <dl className="grid grid-cols-[8.5rem_1fr] gap-x-2 gap-y-1">
                <dt className="text-mute">{FIELD.tenant[lang === "en" ? 1 : 0]}</dt>
                <dd>{L?.tenant_name ?? <span className="text-mute">{t("ไม่มีสัญญาในระบบ", "No lease")}</span>}{X?.tenant_name && L?.tenant_name !== X.tenant_name ? <span className="block text-xs text-mute">Excel: {X.tenant_name}</span> : null}</dd>
                <dt className="text-mute">{FIELD.monthly_rent[lang === "en" ? 1 : 0]}</dt>
                <dd>{L ? `฿${fmtMoney(L.monthly_rent)}` : "-"}{X?.monthly_rent !== undefined ? <span className="text-xs text-mute"> · Excel ฿{fmtMoney(X.monthly_rent)}</span> : null}{C?.monthly_rent !== undefined ? <span className="text-xs text-mute"> · {t("สัญญา", "contract")} ฿{fmtMoney(C.monthly_rent)}</span> : null}</dd>
                <dt className="text-mute">{t("วันเริ่ม – สิ้นสุด", "Start – end")}</dt>
                <dd>{L ? (pending.has("start_date") ? pend : d(L.start_date)) : "-"} – {L ? (L.end_date ? d(L.end_date) : t("ต่อเนื่อง", "rolling")) : "-"}
                  {C ? <span className="block text-xs text-mute">{t("สัญญา", "contract")}: {d(C.start_date) ?? "?"} – {d(C.end_date) ?? "?"}</span> : null}</dd>
                <dt className="text-mute">{FIELD.occupants[lang === "en" ? 1 : 0]}</dt>
                <dd>{L ? (L.occupants ?? pend) : "-"}</dd>
                <dt className="text-mute">{FIELD.deposit_amount[lang === "en" ? 1 : 0]}</dt>
                <dd>{L ? (pending.has("deposit_amount") ? pend : `฿${fmtMoney(L.deposit_amount)}`) : "-"}{C?.deposit_amount !== undefined ? <span className="text-xs text-mute"> · {t("สัญญา", "contract")} ฿{fmtMoney(C.deposit_amount)}</span> : null}</dd>
                <dt className="text-mute">{FIELD.deposit_received[lang === "en" ? 1 : 0]}</dt>
                <dd>{L ? (pending.has("deposit_received") || Number(L.deposit_received) === 0 ? pend : `฿${fmtMoney(L.deposit_received)}`) : "-"}</dd>
                <dt className="text-mute">{FIELD.meter[lang === "en" ? 1 : 0]}</dt>
                <dd>{r.meter ? `${r.meter.reading} (${r.meter.month.slice(0, 7)}${r.meter.source === "opening_import" ? `, ${t("ยกมา", "opening")}` : ""})` : <span className="text-mute">{t("ยังไม่มีในระบบ", "none in the system")}</span>}
                  {X?.meter_curr !== undefined ? <span className="text-xs text-mute"> · Excel {X.meter_curr}</span> : null}</dd>
                <dt className="text-mute">{FIELD.room_status[lang === "en" ? 1 : 0]}</dt>
                <dd>{pick(MODE, r.rental_mode, lang)}{r.room_status !== "active" ? ` · ${t("ปิดใช้งาน", "inactive")}` : ""}</dd>
                <dt className="text-mute">{t("แหล่งข้อมูล", "Sources")}</dt>
                <dd className="text-xs text-mute">{src || "-"}{r.contracts.length ? <span className="block">{r.contracts.map((c) => c.ref).join(", ")}</span> : null}</dd>
              </dl>

              {all.length > 0 && (
                <div className="space-y-2 border-t border-line pt-2">
                  <h3 className="font-semibold">{t("รายการที่ต้องให้เจ้าของยืนยัน", "Items for the owner to confirm")}</h3>
                  {all.map((i, n) => {
                    const decided = r.decisions.find((x) => x.field === i.field && x.choice !== "later");
                    return (
                      <div key={`${i.field}-${n}`} className={`rounded-xl border border-line p-2 ${decided ? "opacity-70" : ""}`}>
                        <div className="font-medium">{FIELD[i.field][lang === "en" ? 1 : 0]}: {lang === "en" ? i.en : i.th}</div>
                        <div className="text-xs text-mute">
                          {t("ระบบ", "System")}: {i.hostflow ?? "—"}{i.excel !== undefined ? ` · Excel: ${i.excel ?? "—"}` : ""}{i.contract !== undefined ? ` · ${t("สัญญา", "Contract")}: ${i.contract ?? "—"}` : ""}
                        </div>
                        {decided ? (
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                            <span>✓ {pick(CHOICE, decided.choice, lang)}{decided.value ? `: ${decided.value}` : ""}{decided.note ? ` · ${decided.note}` : ""}</span>
                            {decided.applied_at ? <span className="text-sage">{t("แก้ข้อมูลแล้ว", "Applied")}</span>
                              : i.applicable ? (
                                <form action={reconApplyAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="decision" value={decided.id} />
                                  <button className="btn min-h-8 px-2 text-xs">{t("แก้ข้อมูลตามนี้", "Apply")}</button></form>
                              ) : <span className="text-mute">{t("ทำต่อที่หน้าผู้เช่า/เงินประกัน/นำเข้ามิเตอร์", "Finish on the lease / deposit / meter import screen")}</span>}
                          </div>
                        ) : (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-xs text-sage">{t("ตัดสินใจ", "Decide")}</summary>
                            <form action={reconDecideAction} className="mt-2 grid grid-cols-2 gap-2">
                              <input type="hidden" name="back" value={back} /><input type="hidden" name="room" value={r.room} /><input type="hidden" name="field" value={i.field} />
                              <select name="choice" className="field min-h-9" defaultValue={i.suggest?.choice ?? "custom"} aria-label={t("เลือก", "Choice")}>
                                {Object.keys(CHOICE).map((c) => <option key={c} value={c}>{pick(CHOICE, c, lang)}</option>)}
                              </select>
                              <input name="value" className="field min-h-9" defaultValue={i.suggest?.value ?? ""}
                                type={i.field === "start_date" || i.field === "end_date" ? "date" : "text"}
                                inputMode={i.field === "monthly_rent" || i.field === "deposit_amount" || i.field === "occupants" ? "decimal" : undefined}
                                placeholder={t("ค่าที่ถูกต้อง", "Right value")} aria-label={t("ค่าที่ถูกต้อง", "Right value")} />
                              <input name="note" className="field col-span-2 min-h-9" placeholder={t("หลักฐาน / หมายเหตุ", "Evidence / note")} aria-label={t("หมายเหตุ", "Note")} />
                              <button className="btn min-h-9">{t("บันทึกการตัดสินใจ", "Save decision")}</button>
                              {i.applicable && L ? <button name="apply" value="1" className="btn-primary min-h-9">{t("บันทึกและแก้ข้อมูล", "Save and apply")}</button> : <span />}
                            </form>
                          </details>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <details className="border-t border-line pt-2">
                <summary className="cursor-pointer text-xs text-sage">{t("เพิ่มข้อมูลจากสัญญาที่ลงนาม (หลักฐาน)", "Add facts from a signed contract (evidence)")}</summary>
                <form action={reconEvidenceAction} className="mt-2 grid grid-cols-2 gap-2">
                  <input type="hidden" name="back" value={back} /><input type="hidden" name="room" value={r.room} />
                  <input name="ref" className="field col-span-2 min-h-9" placeholder={t("ชื่อไฟล์สัญญา เช่น R301 ต.ค.69", "Contract file name")} required aria-label={t("ชื่อไฟล์สัญญา", "Contract file")} />
                  <input name="tenant_name" className="field col-span-2 min-h-9" placeholder={t("ชื่อผู้เช่าในสัญญา", "Tenant name in the contract")} aria-label={t("ชื่อผู้เช่า", "Tenant")} />
                  <div><label className="label">{t("เริ่ม", "Start")}</label><input name="start_date" type="date" className="field min-h-9" /></div>
                  <div><label className="label">{t("สิ้นสุด", "End")}</label><input name="end_date" type="date" className="field min-h-9" /></div>
                  <input name="monthly_rent" inputMode="decimal" className="field min-h-9" placeholder={t("ค่าเช่า", "Rent")} aria-label={t("ค่าเช่า", "Rent")} />
                  <input name="deposit_amount" inputMode="decimal" className="field min-h-9" placeholder={t("เงินประกัน", "Deposit")} aria-label={t("เงินประกัน", "Deposit")} />
                  <button className="btn col-span-2 min-h-9">{t("บันทึกเป็นหลักฐาน (ยังไม่แก้สัญญา)", "Save as evidence (lease unchanged)")}</button>
                </form>
              </details>
              {L && <Link href={`/monthly/lease/${L.id}`} className="block text-xs text-sage underline">{t("เปิดหน้าผู้เช่า", "Open the lease")} {L.lease_no}</Link>}
            </li>
          );
        })}
      </ul>
      {list.length === 0 && <p className="card text-sm text-mute">{t("ไม่มีรายการที่ต้องยืนยัน", "Nothing to confirm")}</p>}
    </div>
  );
}

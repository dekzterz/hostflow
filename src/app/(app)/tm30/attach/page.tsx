import Link from "next/link";
import { requireUser, todayInBangkok } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { addDays, fmtDate } from "@/lib/booking";
import { DOC_STATUS, type DocRow } from "../lib";
import { AttachForm } from "./AttachForm";

const RANK = ["wait_result", "wait_report", "wait_passport", "has_passport", "review"];

export default async function AttachPage({ searchParams }: PageProps<"/tm30/attach">) {
  const sp = await searchParams;
  const { supabase, properties } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (!can(prop, "tm30")) return <p className="card">{t("คุณไม่มีสิทธิ์ดูข้อมูล ตม.30", "You don't have TM.30 permission")}</p>;
  const today = todayInBangkok();
  const { data, error } = await supabase.rpc("guest_docs_search", { p_property: prop.property_id, p: { to: addDays(today, 1) } });
  if (error) return <p className="err">{error.message}</p>;
  const asked = `${sp.stay}/${sp.guest}`;
  const rows = ((data as { rows: DocRow[] }).rows).filter((r) => r.nationality && r.nationality !== "THA")
    .filter((r) => `${r.stay_id}/${r.guest_id}` === asked || !r.has_result)
    .sort((a, b) => RANK.indexOf(a.doc_status) - RANK.indexOf(b.doc_status) || b.check_in.localeCompare(a.check_in));
  const nowLocal = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok", dateStyle: "short", timeStyle: "short" }).format(new Date()).replace(" ", "T");
  const people = rows.map((r) => {
    const st = DOC_STATUS[r.doc_status];
    return { stay: r.stay_id, guest: r.guest_id, name: r.full_name, status: lang === "en" ? st[1] : st[0], tone: st[2],
      sub: `${t("ห้อง", "Room")} ${r.room ?? "-"} · ${fmtDate(r.check_in, lang)}${r.check_out ? ` → ${fmtDate(r.check_out, lang)}` : ""} · ${r.nationality}${r.passport_last4 ? ` ···${r.passport_last4}` : ""}` };
  });
  const chosen = people.some((p) => `${p.stay}/${p.guest}` === asked) ? [asked] : people.length === 1 ? [`${people[0].stay}/${people[0].guest}`] : [];
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/tm30" className="text-sm text-sage">← {t("ตม.30", "TM.30")}</Link>
      <h1 className="text-2xl font-semibold">{t("แนบหลักฐาน ตม.30", "Attach a TM.30 result")}</h1>
      {people.length === 0
        ? <p className="card text-sm text-mute">{t("ไม่มีแขกต่างชาติที่รอแนบหลักฐาน", "No foreign guest is waiting for a result")}</p>
        : <AttachForm people={people} chosen={chosen} nowLocal={nowLocal} lang={lang} />}
    </div>
  );
}

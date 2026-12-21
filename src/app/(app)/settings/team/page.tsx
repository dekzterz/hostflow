import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { addMemberAction, decideAccessAction, removeMemberAction, updateMemberAction } from "../actions";

const PERMS: [string, string, string][] = [
  ["bookings", "การจอง", "Bookings"],
  ["guests", "ข้อมูลแขก", "Guest details"],
  ["finance_view", "ดูการเงิน", "View money"],
  ["finance_edit", "บันทึกการเงิน/ออกใบเสร็จ", "Record money / receipts"],
  ["inventory_edit", "แก้สต๊อก/รับของ", "Edit stock / receive"],
  ["tm30", "ตม.30 และพาสปอร์ต", "TM.30 & passports"],
  ["locker_pin", "ดูรหัส Locker", "See locker codes"],
  ["settings", "ตั้งค่าที่พัก", "Property settings"],
];

type Member = { user_id: string; email: string; role: "owner" | "admin" | "housekeeping"; permissions: Record<string, boolean> };

export default async function Team({ searchParams }: PageProps<"/settings/team">) {
  const sp = await searchParams;
  const { supabase, properties, userId } = await requireUser();
  const { t, lang } = await getT();
  const prop = properties[0];
  if (prop.role !== "owner") {
    return <p className="card">{t("เฉพาะเจ้าของที่พักจัดการทีมได้", "Only the Owner can manage the team")}</p>;
  }
  const [{ data }, { data: reqs }] = await Promise.all([
    supabase.rpc("list_members", { p_property: prop.property_id }),
    supabase.from("access_requests").select("id,full_name,phone,wanted,note,created_at").eq("property_id", prop.property_id).eq("status", "pending").order("created_at"),
  ]);
  const members = (data ?? []) as Member[];
  const pending = (reqs ?? []) as { id: string; full_name: string; phone: string | null; wanted: "admin" | "housekeeping"; note: string | null; created_at: string }[];

  const roleFields = (m?: Pick<Member, "role" | "permissions">) => (
    <>
      <div className="flex gap-4 text-sm">
        {(["admin", "housekeeping"] as const).map((r) => (
          <label key={r} className="flex items-center gap-2">
            <input type="radio" name="role" value={r} defaultChecked={(m?.role ?? "admin") === r} className="size-5 accent-[var(--sage)]" />
            {r === "admin" ? t("ผู้ดูแล (Admin)", "Admin") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper")}
          </label>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2 text-sm">
        {PERMS.map(([k, th, en]) => (
          <label key={k} className="flex items-center gap-2">
            <input type="checkbox" name="perm" value={k} defaultChecked={!!m?.permissions?.[k]} className="size-5 accent-[var(--sage)]" />
            {t(th, en)}
          </label>
        ))}
      </div>
      <p className="text-xs text-mute">{t("สิทธิ์ใช้กับ Admin เท่านั้น แม่บ้านเห็นเฉพาะห้อง วันที่ งาน และสต๊อก ไม่เห็นชื่อแขกและยอดเงิน", "Permissions apply to Admin only. Housekeeping sees rooms, dates, tasks and stock, never guest names or money.")}</p>
    </>
  );

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Link href="/settings" className="text-sm text-sage">← {t("ตั้งค่า", "Settings")}</Link>
      <h1 className="text-2xl font-semibold">{t("ทีมและสิทธิ์", "Team and permissions")}</h1>
      <Notice sp={sp} lang={lang} />

      {pending.length > 0 && (
        <section className="space-y-3" aria-label={t("คำขอเข้าใช้งาน", "Join requests")}>
          <h2 className="flex items-center gap-2 font-semibold">{t("คำขอเข้าใช้งานรออนุมัติ", "Join requests waiting")}<span className="rounded-full bg-warn px-2 text-sm text-white">{pending.length}</span></h2>
          {pending.map((r) => (
            <div key={r.id} className="card space-y-3 border-warn/40" data-access-request={r.id}>
              <div>
                <b>{r.full_name}</b>
                <p className="text-sm text-mute">{r.phone ? `${r.phone} · ` : ""}{t("ขอเป็น", "Asks to be")} {r.wanted === "admin" ? t("ผู้ดูแล (Admin)", "Admin") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper")}</p>
                {r.note && <p className="text-sm">“{r.note}”</p>}
              </div>
              <form action={decideAccessAction} className="space-y-3">
                <input type="hidden" name="request_id" value={r.id} />
                {roleFields({ role: r.wanted, permissions: {} })}
                <div className="grid grid-cols-2 gap-2">
                  <button name="decision" value="reject" className="btn text-bad">{t("ไม่อนุมัติ", "Turn down")}</button>
                  <button name="decision" value="approve" className="btn-primary">{t("อนุมัติ", "Approve")}</button>
                </div>
              </form>
            </div>
          ))}
        </section>
      )}

      {members.map((m) => (
        <section key={m.user_id} className="card space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{m.email}</span>
            <span className="rounded-full bg-sage2 px-2 py-0.5 text-xs">{m.role === "owner" ? t("เจ้าของที่พัก", "Owner") : m.role === "admin" ? t("ผู้ดูแลระบบ", "Admin") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper")}</span>
          </div>
          {m.role !== "owner" && m.user_id !== userId && (
            <>
              <form action={updateMemberAction} className="space-y-3">
                <input type="hidden" name="user_id" value={m.user_id} />
                {roleFields(m)}
                <button className="btn w-full">{t("บันทึกสิทธิ์", "Save permissions")}</button>
              </form>
              <form action={removeMemberAction}>
                <input type="hidden" name="user_id" value={m.user_id} />
                <button className="btn w-full text-bad">{t("นำออกจากทีม", "Remove from team")}</button>
              </form>
            </>
          )}
        </section>
      ))}

      <form action={addMemberAction} className="card space-y-3">
        <h2 className="font-semibold">{t("เพิ่มผู้ช่วย", "Add a team member")}</h2>
        <p className="text-sm text-mute">{t("วิธีที่ง่ายที่สุด: ให้เขากด \"สมัครสมาชิก\" ที่หน้าเข้าสู่ระบบ แล้วคำขอจะมาโผล่ด้านบนให้กดอนุมัติ หรือถ้าเขามีบัญชีแล้ว ใส่อีเมลด้านล่าง", "Easiest: they tap \"Register\" on the sign-in page and their request appears above for you to approve. If they already have an account, enter their email below.")}</p>
        <div>
          <label className="label" htmlFor="email">{t("อีเมลผู้ช่วย", "Their email")}</label>
          <input id="email" name="email" type="email" required className="field" />
        </div>
        {roleFields()}
        <button className="btn-primary w-full">{t("เพิ่มเข้าทีม", "Add to team")}</button>
      </form>
    </div>
  );
}

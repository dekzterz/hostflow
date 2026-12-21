import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { addMemberAction, removeMemberAction, updateMemberAction } from "../actions";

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
  const { data } = await supabase.rpc("list_members", { p_property: prop.property_id });
  const members = (data ?? []) as Member[];

  const roleFields = (m?: Member) => (
    <>
      <div className="flex gap-4 text-sm">
        {(["admin", "housekeeping"] as const).map((r) => (
          <label key={r} className="flex items-center gap-2">
            <input type="radio" name="role" value={r} defaultChecked={(m?.role ?? "admin") === r} className="size-5 accent-[var(--sage)]" />
            {r === "admin" ? "Admin" : t("แม่บ้าน (Housekeeping)", "Housekeeping")}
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

      {members.map((m) => (
        <section key={m.user_id} className="card space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{m.email}</span>
            <span className="rounded-full bg-sage2 px-2 py-0.5 text-xs">{m.role === "owner" ? t("เจ้าของที่พัก", "Owner") : m.role === "admin" ? t("ผู้ดูแลระบบ", "Admin") : t("แม่บ้าน", "Housekeeping")}</span>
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
        <p className="text-sm text-mute">{t("ผู้ช่วยต้องมีบัญชีก่อน: ให้เขาสร้างบัญชีเองในหน้าเข้าสู่ระบบ หรือถ้าปิดการสมัครแล้ว ให้เพิ่มผู้ใช้ใน Supabase → Authentication → Add user", "They need an account first: they sign up on the login page, or (if sign-up is off) add them in Supabase → Authentication → Add user.")}</p>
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

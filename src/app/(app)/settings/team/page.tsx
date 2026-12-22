import Link from "next/link";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { Notice } from "@/components/Notice";
import { addMemberAction, decideAccessAction, decideTenantAction, removeMemberAction, revokeTenantAction, suspendLoginAction, updateLoginAction, updateMemberAction } from "../actions";
import { CreateLoginForm, ResetLoginForm } from "./LoginForms";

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
  const [{ data }, { data: reqs }, { data: choiceData }, { data: tenantRows }, { data: logins }] = await Promise.all([
    supabase.rpc("list_members", { p_property: prop.property_id }),
    supabase.from("access_requests").select("id,user_id,full_name,phone,wanted,note,room_code,status,created_at").eq("property_id", prop.property_id).in("status", ["pending", "approved"]).order("created_at"),
    supabase.rpc("tenant_lease_choices", { p_property: prop.property_id }),
    supabase.from("tenant_accounts").select("user_id,lease_id,created_at").eq("property_id", prop.property_id).is("revoked_at", null).order("created_at"),
    supabase.from("login_accounts").select("user_id,username,display_name,must_change,suspended_at").eq("property_id", prop.property_id),
  ]);
  const loginOf = new Map((logins ?? []).map((l) => [l.user_id, l]));
  const members = (data ?? []) as Member[];
  type Req = { id: string; user_id: string; full_name: string; phone: string | null; wanted: "admin" | "housekeeping" | "tenant"; note: string | null; room_code: string | null; status: string; created_at: string };
  const allReqs = (reqs ?? []) as Req[];
  const pending = allReqs.filter((r) => r.status === "pending");
  const choices = (choiceData ?? []) as { lease_id: string; room: string; name: string | null }[];
  const tenantIds = ((tenantRows ?? []) as { lease_id: string }[]).map((x) => x.lease_id);
  const { data: tenantLeases } = tenantIds.length ? await supabase.from("leases").select("id,rooms(code)").in("id", tenantIds) : { data: [] };
  const roomOf = new Map(((tenantLeases ?? []) as unknown as { id: string; rooms: { code: string } | null }[]).map((l) => [l.id, l.rooms?.code ?? "-"]));
  const nameOf = new Map(allReqs.filter((r) => r.wanted === "tenant" && r.status === "approved").map((r) => [r.user_id, r.full_name]));
  const tenants = ((tenantRows ?? []) as { user_id: string; lease_id: string; created_at: string }[]).map((x) => ({ ...x, room: roomOf.get(x.lease_id) ?? "-", name: nameOf.get(x.user_id) ?? "-" }));
  const norm = (v: string | null) => (v ?? "").replace(/\s+/g, "").toLowerCase();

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
                <p className="text-sm text-mute">{r.phone ? `${r.phone} · ` : ""}{t("ขอเป็น", "Asks to be")} {r.wanted === "admin" ? t("ผู้ดูแล (Admin)", "Admin") : r.wanted === "tenant" ? t(`ผู้เช่ารายเดือน ห้อง ${r.room_code ?? "-"}`, `Monthly tenant, room ${r.room_code ?? "-"}`) : t("พนักงาน / แม่บ้าน", "Staff / housekeeper")}</p>
                {r.note && <p className="text-sm">“{r.note}”</p>}
              </div>
              {r.wanted === "tenant" ? (
                <form action={decideTenantAction} className="space-y-3" data-tenant-request>
                  <input type="hidden" name="request_id" value={r.id} />
                  <div>
                    <label className="label" htmlFor={`lease-${r.id}`}>{t("ตรงกับสัญญาเช่าห้องไหน", "Which lease is theirs")}</label>
                    <select id={`lease-${r.id}`} name="lease_id" className="field" defaultValue={choices.find((c) => norm(c.room) === norm(r.room_code))?.lease_id ?? ""}>
                      <option value="">{t("— เลือกห้อง —", "— choose a room —")}</option>
                      {choices.map((c) => <option key={c.lease_id} value={c.lease_id}>{t("ห้อง", "Room")} {c.room}{c.name ? ` · ${c.name}` : ""}</option>)}
                    </select>
                    <p className="mt-1 text-xs text-mute">{t("ตรวจชื่อให้ตรงกับผู้เช่าจริงก่อนอนุมัติ ผู้เช่าจะเห็นเฉพาะบิล สลิป ใบเสร็จ สัญญา และงานซ่อมของห้องนี้", "Check the name matches the real tenant first. They will see only this lease's bills, slips, receipts, contract and repairs.")}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button name="decision" value="reject" className="btn text-bad">{t("ไม่อนุมัติ", "Turn down")}</button>
                    <button name="decision" value="approve" className="btn-primary">{t("อนุมัติ", "Approve")}</button>
                  </div>
                </form>
              ) : (
                <form action={decideAccessAction} className="space-y-3">
                  <input type="hidden" name="request_id" value={r.id} />
                  {roleFields({ role: r.wanted, permissions: {} })}
                  <div className="grid grid-cols-2 gap-2">
                    <button name="decision" value="reject" className="btn text-bad">{t("ไม่อนุมัติ", "Turn down")}</button>
                    <button name="decision" value="approve" className="btn-primary">{t("อนุมัติ", "Approve")}</button>
                  </div>
                </form>
              )}
            </div>
          ))}
        </section>
      )}

      {tenants.length > 0 && (
        <section className="card space-y-2" data-tenant-accounts>
          <h2 className="font-semibold">{t("บัญชีผู้เช่า", "Tenant accounts")}</h2>
          <ul className="divide-y divide-line">
            {tenants.map((x) => (
              <li key={x.user_id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span>{t("ห้อง", "Room")} <b>{x.room}</b> · {x.name}</span>
                <form action={revokeTenantAction}>
                  <input type="hidden" name="user_id" value={x.user_id} />
                  <button className="btn min-h-9 px-3 text-bad">{t("ยกเลิกสิทธิ์", "Revoke")}</button>
                </form>
              </li>
            ))}
          </ul>
          <p className="text-xs text-mute">{t("เมื่อผู้เช่าย้ายออก กดยกเลิกสิทธิ์ เขาจะเข้าดูข้อมูลห้องไม่ได้อีก", "When a tenant moves out, revoke their account so they can no longer see the room.")}</p>
        </section>
      )}

      {members.map((m) => (
        <section key={m.user_id} className="card space-y-3">
          <div className="flex items-center justify-between gap-2">
            {loginOf.get(m.user_id)
              ? <span className="min-w-0 truncate"><b>{loginOf.get(m.user_id)!.display_name}</b> <span className="font-mono text-sm text-mute">@{loginOf.get(m.user_id)!.username}</span>
                  {loginOf.get(m.user_id)!.suspended_at ? <span className="ml-2 rounded-full bg-bad-bg px-2 text-xs text-bad" data-suspended>{t("ระงับอยู่", "Suspended")}</span>
                    : loginOf.get(m.user_id)!.must_change ? <span className="ml-2 rounded-full bg-warn-bg px-2 text-xs text-warn">{t("ยังใช้รหัสชั่วคราว", "Temporary password")}</span> : null}</span>
              : <span className="truncate font-medium">{m.email}</span>}
            <span className="rounded-full bg-sage2 px-2 py-0.5 text-xs">{m.role === "owner" ? t("เจ้าของที่พัก", "Owner") : m.role === "admin" ? t("ผู้ดูแลระบบ", "Admin") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper")}</span>
          </div>
          {m.role !== "owner" && m.user_id !== userId && (
            <>
              <form action={updateMemberAction} className="space-y-3">
                <input type="hidden" name="user_id" value={m.user_id} />
                {roleFields(m)}
                <button className="btn w-full">{t("บันทึกสิทธิ์", "Save permissions")}</button>
              </form>
              {loginOf.get(m.user_id) && (
                <details className="rounded-xl border border-line p-3" data-edit-login>
                  <summary className="text-sm font-semibold">{t("แก้ชื่อผู้ใช้ / ชื่อที่แสดง", "Edit username / display name")}</summary>
                  <form action={updateLoginAction} className="mt-2 grid gap-2 sm:grid-cols-2">
                    <input type="hidden" name="user_id" value={m.user_id} />
                    <label><span className="label">{t("ชื่อผู้ใช้ (ใช้เข้าสู่ระบบ)", "Username (to sign in)")}</span>
                      <input name="username" required pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]{2,29}" autoCapitalize="none" className="field font-mono" defaultValue={loginOf.get(m.user_id)!.username} /></label>
                    <label><span className="label">{t("ชื่อที่แสดง", "Display name")}</span>
                      <input name="display_name" required maxLength={60} className="field" defaultValue={loginOf.get(m.user_id)!.display_name} /></label>
                    <button className="btn-primary sm:col-span-2">{t("บันทึกชื่อ", "Save name")}</button>
                  </form>
                </details>
              )}
              {loginOf.get(m.user_id) && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <ResetLoginForm lang={lang} userId={m.user_id} username={loginOf.get(m.user_id)!.username} />
                  <form action={suspendLoginAction}>
                    <input type="hidden" name="user_id" value={m.user_id} />
                    <input type="hidden" name="suspend" value={loginOf.get(m.user_id)!.suspended_at ? "0" : "1"} />
                    <button className={`btn w-full ${loginOf.get(m.user_id)!.suspended_at ? "" : "text-bad"}`}>{loginOf.get(m.user_id)!.suspended_at ? t("เปิดให้เข้าได้อีกครั้ง", "Allow sign-in again") : t("ระงับการเข้าใช้", "Suspend sign-in")}</button>
                  </form>
                </div>
              )}
              <form action={removeMemberAction}>
                <input type="hidden" name="user_id" value={m.user_id} />
                <button className="btn w-full text-bad">{t("นำออกจากทีม", "Remove from team")}</button>
              </form>
            </>
          )}
        </section>
      ))}

      <CreateLoginForm lang={lang} perms={PERMS} />

      <details className="card">
      <summary className="cursor-pointer font-semibold">{t("เพิ่มคนที่มีบัญชีอีเมลอยู่แล้ว", "Add someone who already has an email account")}</summary>
      <form action={addMemberAction} className="mt-3 space-y-3">
        <div>
          <label className="label" htmlFor="email">{t("อีเมลผู้ช่วย", "Their email")}</label>
          <input id="email" name="email" type="email" required className="field" />
        </div>
        {roleFields()}
        <button className="btn-primary w-full">{t("เพิ่มเข้าทีม", "Add to team")}</button>
      </form>
      </details>
    </div>
  );
}

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { LangSwitch } from "@/components/LangThemeSwitch";
import { ProductFooter } from "@/components/ProductFooter";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { errorText } from "@/lib/errors";
import { requestAccessAction } from "./actions";

type Req = { full_name: string; phone: string | null; wanted: string; note: string | null; room_code: string | null; status: string; created_at: string };

/** A signed-in account that is not on the team yet: ask to join, then wait for the owner. No property data is shown here. */
export default async function Pending({ searchParams }: PageProps<"/pending">) {
  const sp = await searchParams;
  const { supabase, properties, email, userId } = await requireUser();
  if (properties.length) redirect("/");
  const { data: canCreate } = await supabase.rpc("can_create_property");
  if (canCreate) redirect("/setup");
  const { data: tenant } = await supabase.from("tenant_accounts").select("lease_id").eq("user_id", userId).is("revoked_at", null).maybeSingle();
  if (tenant) redirect("/tenant");
  const { t, lang } = await getT();
  const { data } = await supabase.from("access_requests").select("full_name,phone,wanted,note,room_code,status,created_at").eq("user_id", userId).maybeSingle();
  const req = data as Req | null;
  const role = (w: string) => (w === "admin" ? t("ผู้ดูแล (Admin)", "Admin") : w === "tenant" ? t("ผู้เช่ารายเดือน", "Monthly tenant") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper"));

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-5 py-8">
      <div className="flex items-center justify-between gap-2"><SiteBrand brand={await getBrand()} lang={lang} /><LangSwitch lang={lang} /></div>
      {req?.status === "pending" ? (
        <section className="card space-y-2" data-request="pending">
          <h1 className="text-xl font-semibold">{t("ส่งคำขอแล้ว รอเจ้าของอนุมัติ", "Request sent, waiting for the owner")}</h1>
          <p className="text-sm text-mute">{t(`${req.full_name} · ขอเป็น ${role(req.wanted)}`, `${req.full_name} · asking to join as ${role(req.wanted)}`)}{req.room_code ? ` · ${t("ห้อง", "room")} ${req.room_code}` : ""}</p>
          <p className="text-sm">{t("เมื่อเจ้าของอนุมัติแล้ว กลับมาที่หน้านี้หรือเข้าสู่ระบบใหม่ จะเข้าใช้งานได้ทันที", "Once approved, come back here or sign in again to start.")}</p>
        </section>
      ) : (
        <form action={requestAccessAction} className="card space-y-3" data-request={req?.status ?? "none"}>
          <h1 className="text-xl font-semibold">{t("ขอเข้าใช้งานระบบ", "Ask to join")}</h1>
          {req?.status === "rejected" && <p className="err" role="alert">{t("คำขอก่อนหน้าไม่ได้รับอนุมัติ ถ้าคิดว่าผิดพลาด ติดต่อเจ้าของแล้วส่งใหม่ได้", "Your last request was not approved. If that's a mistake, contact the owner and send it again.")}</p>}
          {typeof sp.error === "string" && <p className="err" role="alert">{errorText(sp.error, lang)}</p>}
          <p className="text-sm text-mute">{t("ส่งคำขอให้เจ้าของอนุมัติก่อน ระหว่างรอจะยังไม่เห็นข้อมูลใด ๆ", "Send a request for the owner to approve. You won't see any data until then.")}</p>
          <div><label className="label" htmlFor="full_name">{t("ชื่อ-นามสกุล", "Full name")}</label><input id="full_name" name="full_name" required maxLength={100} defaultValue={req?.full_name ?? ""} className="field" /></div>
          <div><label className="label" htmlFor="phone">{t("เบอร์โทร (ไม่บังคับ)", "Phone (optional)")}</label><input id="phone" name="phone" inputMode="tel" maxLength={30} defaultValue={req?.phone ?? ""} className="field" /></div>
          <fieldset className="space-y-2 text-sm">
            <legend className="label">{t("ขอเข้าใช้งานเป็น", "Join as")}</legend>
            {(["tenant", "housekeeping", "admin"] as const).map((w) => (
              <label key={w} className="flex items-center gap-2"><input type="radio" name="wanted" value={w} defaultChecked={(req?.wanted ?? "tenant") === w} className="size-5 accent-[var(--sage)]" />{role(w)}</label>
            ))}
          </fieldset>
          <div><label className="label" htmlFor="room">{t("ห้องที่พัก (สำหรับผู้เช่า)", "Your room (tenants)")}</label><input id="room" name="room" maxLength={20} defaultValue={req?.room_code ?? ""} placeholder={t("เช่น 205", "e.g. 205")} className="field" /></div>
          <div><label className="label" htmlFor="note">{t("ข้อความถึงเจ้าของ (ไม่บังคับ)", "Note to the owner (optional)")}</label><input id="note" name="note" maxLength={300} defaultValue={req?.note ?? ""} className="field" /></div>
          <button className="btn-primary w-full">{t("ส่งคำขอ", "Send request")}</button>
        </form>
      )}
      <section className="card space-y-1 text-sm text-mute">
        <p>{t("ผู้เช่ารายเดือน: เลือก \"ผู้เช่ารายเดือน\" และใส่เลขห้อง เจ้าของจะตรวจกับสัญญาเช่าก่อนอนุมัติ ระหว่างนี้ใช้ลิงก์บิลที่ได้รับจากเจ้าของหอได้", "Monthly tenants: choose \"Monthly tenant\" and give your room. The owner checks it against your lease first. Meanwhile the bill link the owner sent you still works.")}</p>
        <p>{t("แขกรายวัน / Airbnb: ใช้ลิงก์เช็กอินที่ได้รับ ไม่ต้องสมัคร", "Daily / Airbnb guests: use your check-in link, no account needed.")}</p>
      </section>
      <p className="text-center text-xs text-mute">{t("เข้าสู่ระบบด้วย", "Signed in as")} {email || "-"}</p>
      <form action="/auth/signout" method="post"><button className="btn w-full">{t("ออกจากระบบ", "Sign out")}</button></form>
      <ProductFooter className="text-center" lang={lang} />
    </main>
  );
}

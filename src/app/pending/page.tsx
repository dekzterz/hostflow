import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { LangSwitch } from "@/components/LangThemeSwitch";
import { ProductFooter } from "@/components/ProductFooter";
import { getBrand, SiteBrand } from "@/components/SiteBrand";
import { requestAccessAction } from "./actions";

type Req = { full_name: string; phone: string | null; wanted: string; note: string | null; status: string; created_at: string };

/** A signed-in account that is not on the team yet: ask to join, then wait for the owner. No property data is shown here. */
export default async function Pending({ searchParams }: PageProps<"/pending">) {
  const sp = await searchParams;
  const { supabase, properties, email, userId } = await requireUser();
  if (properties.length) redirect("/");
  const { data: canCreate } = await supabase.rpc("can_create_property");
  if (canCreate) redirect("/setup");
  const { t, lang } = await getT();
  const { data } = await supabase.from("access_requests").select("full_name,phone,wanted,note,status,created_at").eq("user_id", userId).maybeSingle();
  const req = data as Req | null;
  const role = (w: string) => (w === "admin" ? t("ผู้ดูแล (Admin)", "Admin") : t("พนักงาน / แม่บ้าน", "Staff / housekeeper"));

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-5 py-8">
      <div className="flex items-center justify-between gap-2"><SiteBrand brand={await getBrand()} lang={lang} /><LangSwitch lang={lang} /></div>
      {req?.status === "pending" ? (
        <section className="card space-y-2" data-request="pending">
          <h1 className="text-xl font-semibold">{t("ส่งคำขอแล้ว รอเจ้าของอนุมัติ", "Request sent, waiting for the owner")}</h1>
          <p className="text-sm text-mute">{t(`${req.full_name} · ขอเป็น ${role(req.wanted)}`, `${req.full_name} · asking to join as ${role(req.wanted)}`)}</p>
          <p className="text-sm">{t("เมื่อเจ้าของอนุมัติแล้ว กลับมาที่หน้านี้หรือเข้าสู่ระบบใหม่ จะเข้าใช้งานได้ทันที", "Once approved, come back here or sign in again to start.")}</p>
        </section>
      ) : (
        <form action={requestAccessAction} className="card space-y-3" data-request={req?.status ?? "none"}>
          <h1 className="text-xl font-semibold">{t("ขอเข้าใช้งานระบบ", "Ask to join")}</h1>
          {req?.status === "rejected" && <p className="err" role="alert">{t("คำขอก่อนหน้าไม่ได้รับอนุมัติ ถ้าคิดว่าผิดพลาด ติดต่อเจ้าของแล้วส่งใหม่ได้", "Your last request was not approved. If that's a mistake, contact the owner and send it again.")}</p>}
          {typeof sp.error === "string" && <p className="err" role="alert">{sp.error}</p>}
          <p className="text-sm text-mute">{t("บัญชีนี้ยังไม่ได้อยู่ในทีม ส่งคำขอให้เจ้าของอนุมัติก่อน ระหว่างรอจะยังไม่เห็นข้อมูลห้องหรือผู้เช่า", "This account isn't on the team yet. Send a request for the owner to approve. You won't see rooms or tenants until then.")}</p>
          <div><label className="label" htmlFor="full_name">{t("ชื่อ-นามสกุล", "Full name")}</label><input id="full_name" name="full_name" required maxLength={100} defaultValue={req?.full_name ?? ""} className="field" /></div>
          <div><label className="label" htmlFor="phone">{t("เบอร์โทร (ไม่บังคับ)", "Phone (optional)")}</label><input id="phone" name="phone" inputMode="tel" maxLength={30} defaultValue={req?.phone ?? ""} className="field" /></div>
          <fieldset className="space-y-2 text-sm">
            <legend className="label">{t("ขอเข้าใช้งานเป็น", "Join as")}</legend>
            {(["housekeeping", "admin"] as const).map((w) => (
              <label key={w} className="flex items-center gap-2"><input type="radio" name="wanted" value={w} defaultChecked={(req?.wanted ?? "housekeeping") === w} className="size-5 accent-[var(--sage)]" />{role(w)}</label>
            ))}
          </fieldset>
          <div><label className="label" htmlFor="note">{t("ข้อความถึงเจ้าของ (ไม่บังคับ)", "Note to the owner (optional)")}</label><input id="note" name="note" maxLength={300} defaultValue={req?.note ?? ""} className="field" /></div>
          <button className="btn-primary w-full">{t("ส่งคำขอ", "Send request")}</button>
        </form>
      )}
      <section className="card space-y-1 text-sm text-mute">
        <p>{t("ผู้เช่ารายเดือน: ดูบิลและส่งสลิปผ่านลิงก์ที่ได้รับทาง LINE ได้เลย (บัญชีผู้เช่าจะเปิดในรอบถัดไป)", "Monthly tenants: use the bill link you get on LINE (tenant accounts come in the next round).")}</p>
        <p>{t("แขกรายวัน / Airbnb: ใช้ลิงก์เช็กอินที่ได้รับ ไม่ต้องสมัคร", "Daily / Airbnb guests: use your check-in link, no account needed.")}</p>
      </section>
      <p className="text-center text-xs text-mute">{t("เข้าสู่ระบบด้วย", "Signed in as")} {email || "LINE"}</p>
      <form action="/auth/signout" method="post"><button className="btn w-full">{t("ออกจากระบบ", "Sign out")}</button></form>
      <ProductFooter className="text-center" lang={lang} />
    </main>
  );
}

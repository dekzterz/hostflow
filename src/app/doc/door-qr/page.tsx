import { headers } from "next/headers";
import QRCode from "qrcode";
import { requireUser } from "@/lib/session";
import { getT } from "@/lib/i18n";
import { can } from "@/lib/perm";
import { PrintButton } from "@/app/receipt/[id]/PrintButton";

/** Door stickers: one QR per monthly room. The QR opens /r/<code>, which shows only the property name and room number. */
export default async function DoorQr() {
  const { supabase, properties } = await requireUser();
  const { t } = await getT();
  const prop = properties[0];
  if (!can(prop, "settings")) return <p className="card m-4">{t("เฉพาะผู้ที่ตั้งค่าได้", "Settings permission needed")}</p>;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const origin = `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`;
  const { data } = await supabase.from("rooms").select("code,door_code").eq("property_id", prop.property_id).not("door_code", "is", null).order("sort_order").order("code");
  const rooms = (data ?? []) as { code: string; door_code: string }[];
  const stickers = await Promise.all(rooms.map(async (r) => ({
    code: r.code,
    svg: await QRCode.toString(`${origin}/r/${r.door_code}`, { type: "svg", errorCorrectionLevel: "M", margin: 1 }),
  })));
  return (
    <main className="mx-auto max-w-3xl p-4 print:p-0">
      <style>{"@page { size: A4; margin: 10mm; }"}</style>
      <div className="mb-4 flex items-center justify-between print:hidden">
        <h1 className="text-xl font-semibold">{t("สติกเกอร์ QR หน้าห้อง", "Door QR stickers")} ({stickers.length})</h1>
        <PrintButton label={t("พิมพ์", "Print")} />
      </div>
      {stickers.length === 0 && <p className="card">{t("ยังไม่มีรหัส สร้างได้ที่ งานหอ → QR หน้าห้อง", "No codes yet. Make them in Building work → Door QR")}</p>}
      <div className="grid grid-cols-3 gap-3">
        {stickers.map((s) => (
          <div key={s.code} className="break-inside-avoid rounded-xl border border-line p-3 text-center text-ink" data-testid="door-sticker">
            <div className="text-lg font-semibold">{t("ห้อง", "Room")} {s.code}</div>
            <div className="mx-auto my-2 w-32" dangerouslySetInnerHTML={{ __html: s.svg }} />
            <div className="text-sm font-medium">แจ้งซ่อม · Report a repair</div>
            <div className="mt-1 text-[10px] leading-tight text-mute">ดูบิล/สัญญาได้จากลิงก์ส่วนตัวเท่านั้น<br />Bills: use your private link</div>
          </div>
        ))}
      </div>
    </main>
  );
}

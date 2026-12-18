// Result line after pressing "Sync Airbnb". Format of ?synced=: feeds-new-updated-cancelled-conflicts-errors
export function SyncSummary({ v, lang }: { v: unknown; lang: "th" | "en" }) {
  if (typeof v !== "string" || !/^\d+(-\d+){5}$/.test(v)) return null;
  const [f, n, u, c, x, e] = v.split("-").map(Number);
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  if (f === 0) return <p role="status" className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-warn">{t("ยังไม่ได้ใส่ลิงก์ปฏิทิน Airbnb ของห้องใด ไปที่ ตั้งค่า › Airbnb iCal", "No Airbnb calendar link yet. Go to Settings › Airbnb iCal")}</p>;
  return (
    <div role="status" className={`rounded-xl px-3 py-2 text-sm ${e || x ? "bg-warn-bg text-warn" : "bg-sage2"}`}>
      {t(`ซิงก์ ${f} ห้องแล้ว: ใหม่ ${n} · เปลี่ยนวัน ${u} · ยกเลิกตาม Airbnb ${c}`, `Synced ${f} room(s): new ${n} · date changes ${u} · cancelled on Airbnb ${c}`)}
      {x > 0 && <div>{t(`มี ${x} รายการชนกับการจองที่มีอยู่ (ไม่ได้นำเข้า) กรุณาตรวจสอบปฏิทิน`, `${x} stay(s) clash with existing bookings (not imported). Check the calendar.`)}</div>}
      {e > 0 && <div>{t(`ดึงข้อมูลไม่สำเร็จ ${e} ห้อง ดูรายละเอียดที่ ตั้งค่า › Airbnb iCal`, `${e} room(s) failed. See Settings › Airbnb iCal.`)}</div>}
    </div>
  );
}

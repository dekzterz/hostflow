import type { SupabaseClient } from "@supabase/supabase-js";
import type { MyProperty } from "@/lib/session";
import { can } from "@/lib/perm";
import { itemName, unitName, fmtQty } from "@/lib/stock";
import { workBoard, equipment } from "@/lib/work";
import { addExtraAction, assignLockerAction, lendBikeAction, prepareAction, removeExtraAction, returnBikeAction, reversePrepAction } from "../../work/actions";
import { PinInput, RevealPin } from "./LockerPin";

type B = { id: string; status: string; check_in_date: string };

/** Welcome Set, locker and bicycles for one booking. */
export async function Operations({ supabase, prop, b, lang }: { supabase: SupabaseClient; prop: MyProperty; b: B; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const back = `/bookings/${b.id}`;
  const open = b.status === "confirmed" || b.status === "checked_in";
  const [rows, equip, { data: items }, { data: lockers }, { data: assign }, { data: loans }] = await Promise.all([
    workBoard(supabase, prop.property_id, b.check_in_date, b.check_in_date),
    equipment(supabase, prop.property_id),
    supabase.from("inventory_items").select("id,name_th,name_en,unit_th,unit_en").eq("property_id", prop.property_id).eq("active", true).order("name_th"),
    supabase.from("lockers").select("id,code").eq("property_id", prop.property_id).order("code"),
    supabase.from("locker_assignments").select("id,locker_id,active,code_reset_confirmed_at").eq("reservation_id", b.id).maybeSingle(),
    supabase.from("bicycle_loans").select("id,bicycle_id,returned_at").eq("reservation_id", b.id).is("returned_at", null),
  ]);
  const row = rows.find((r) => r.reservation_id === b.id);
  const { data: extras } = row
    ? await supabase.from("reservation_extras").select("id,qty,reason,inventory_items(name_th,name_en,unit_th,unit_en)").eq("reservation_room_id", row.reservation_room_id)
    : { data: [] };
  const lockerCode = (lockers ?? []).find((l) => l.id === assign?.locker_id)?.code;
  const freeBikes = equip.filter((e) => e.kind === "bicycle" && !e.in_use);
  const bikeName = new Map(equip.filter((e) => e.kind === "bicycle").map((e) => [e.id, e.label]));

  return (
    <>
      {row && b.status !== "cancelled" && b.status !== "no_show" && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">Welcome Set</h2>
          <ul className="grid grid-cols-2 gap-x-3">
            {row.needs.map((n) => <li key={n.item_id} className="flex justify-between"><span>{itemName(n, lang)}</span><b>{fmtQty(Number(n.qty))} {unitName(n, lang)}</b></li>)}
          </ul>
          {(extras ?? []).length > 0 && (
            <ul className="space-y-1">
              {(extras as unknown as { id: string; qty: number; reason: string | null; inventory_items: { name_th: string; name_en: string | null; unit_th: string; unit_en: string | null } }[]).map((e) => (
                <li key={e.id} className="flex items-center justify-between rounded-lg bg-soft px-2 py-1">
                  <span>{t("จัดเพิ่ม", "Extra")}: {itemName(e.inventory_items, lang)} +{fmtQty(Number(e.qty))} {e.reason ? `(${e.reason})` : ""}</span>
                  {!row.preparation_id && (
                    <form action={removeExtraAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="extra" value={e.id} />
                      <button className="text-bad">{t("ลบ", "Remove")}</button></form>
                  )}
                </li>
              ))}
            </ul>
          )}
          {row.preparation_id ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-sage">✓ {t("จัดแล้ว ตัดสต๊อกแล้ว", "Prepared, stock deducted")}</span>
              {prop.role === "owner" && (
                <form action={reversePrepAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="prep" value={row.preparation_id} />
                  <button className="text-sm text-bad">{t("ยกเลิกการจัด (คืนสต๊อก)", "Undo (return stock)")}</button></form>
              )}
            </div>
          ) : open && (
            <>
              <form action={prepareAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="rr" value={row.reservation_room_id} />
                <button className="btn-primary w-full">{t("✓ จัดของครบแล้ว (ตัดสต๊อก)", "✓ All set out (deduct stock)")}</button></form>
              {can(prop, "bookings") && (
                <details className="rounded-xl border border-line p-3">
                  <summary className="cursor-pointer">{t("จัดเพิ่มกรณีพิเศษ (ไม่เปลี่ยนกฎมาตรฐาน)", "One-off extra (rules stay the same)")}</summary>
                  <form action={addExtraAction} className="mt-2 space-y-2">
                    <input type="hidden" name="back" value={back} /><input type="hidden" name="rr" value={row.reservation_room_id} />
                    <select name="item" className="field" aria-label={t("ของที่จัดเพิ่ม", "Extra item")} required>
                      {(items ?? []).map((i) => <option key={i.id} value={i.id}>{itemName(i, lang)}</option>)}
                    </select>
                    <div className="grid grid-cols-[6rem_1fr] gap-2">
                      <input name="qty" inputMode="decimal" className="field" placeholder={t("จำนวน", "Qty")} aria-label={t("จำนวนที่จัดเพิ่ม", "Extra quantity")} required />
                      <input name="reason" className="field" placeholder={t("เหตุผล เช่น วันเกิด", "Reason, e.g. birthday")} aria-label={t("เหตุผล", "Reason")} />
                    </div>
                    <button className="btn w-full">+ {t("เพิ่ม", "Add")}</button>
                  </form>
                </details>
              )}
            </>
          )}
        </section>
      )}

      {(open || assign) && (
        <section className="card space-y-3 text-sm">
          <h2 className="font-semibold">Locker</h2>
          {assign?.active ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-lg font-semibold">Locker {lockerCode}</span>
              {can(prop, "locker_pin") ? <RevealPin assignment={assign.id} lang={lang} /> : <span className="text-mute">{t("ไม่มีสิทธิ์ดูรหัส", "No permission to see the code")}</span>}
            </div>
          ) : assign?.code_reset_confirmed_at ? <p className="text-mute">{t("คืน Locker และเปลี่ยนรหัสแล้ว", "Locker returned and code changed")}</p>
            : <p className="text-mute">{t("ยังไม่ได้กำหนด Locker", "No locker yet")}</p>}
          {open && can(prop, "locker_pin") && (
            <form action={assignLockerAction} className="space-y-2">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="reservation" value={b.id} />
              <select name="locker" className="field" aria-label={t("เลือก Locker", "Choose locker")} defaultValue={assign?.locker_id}>
                {(lockers ?? []).map((l) => <option key={l.id} value={l.id}>Locker {l.code}</option>)}
              </select>
              <PinInput lang={lang} />
              <button className="btn w-full">{assign?.active ? t("เปลี่ยน Locker/รหัส", "Change locker/code") : t("กำหนด Locker และรหัส", "Assign locker and code")}</button>
              <p className="text-xs text-mute">{t("รหัสถูกเข้ารหัสเก็บไว้ การดูรหัสทุกครั้งถูกบันทึกไว้ หลังแขกออกให้หมุนเปลี่ยนรหัสหน้าตู้ แล้วกดยืนยันในหน้างานวันนี้", "Codes are stored encrypted and every view is logged. After check-out, change the dial and confirm on Today's work.")}</p>
            </form>
          )}
        </section>
      )}

      {open && equip.some((e) => e.kind === "bicycle") && (
        <section className="card space-y-2 text-sm">
          <h2 className="font-semibold">{t("จักรยาน (ฟรี)", "Bicycles (free)")}</h2>
          {(loans ?? []).map((l) => (
            <div key={l.id} className="flex items-center justify-between">
              <span>{bikeName.get(l.bicycle_id)} · {t("ยืมอยู่", "out")}</span>
              <form action={returnBikeAction}><input type="hidden" name="back" value={back} /><input type="hidden" name="loan" value={l.id} />
                <button className="btn">{t("คืนแล้ว", "Returned")}</button></form>
            </div>
          ))}
          {b.status === "checked_in" ? freeBikes.map((e) => (
            <form key={e.id} action={lendBikeAction} className="flex items-center justify-between">
              <input type="hidden" name="back" value={back} /><input type="hidden" name="reservation" value={b.id} /><input type="hidden" name="bicycle" value={e.id} />
              <span>{e.label}</span><button className="btn">{t("ให้ยืม", "Lend")}</button>
            </form>
          )) : <p className="text-mute">{t("ให้ยืมได้หลังเช็กอิน", "Can be lent after check-in")}</p>}
          {b.status === "checked_in" && freeBikes.length === 0 && (loans ?? []).length === 0 && <p className="text-mute">{t("จักรยานถูกยืมหมด", "All bicycles are out")}</p>}
        </section>
      )}
    </>
  );
}

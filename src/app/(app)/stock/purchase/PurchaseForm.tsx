"use client";
import { startTransition, useActionState, useState } from "react";
import { purchaseAction } from "../actions";
import { errorText } from "@/lib/errors";

type Item = { id: string; name: string; unit: string };
type Line = { key: number; item: string; qty: string; total: string };

/** Phone photos are 2–5 MB: shrink to max 1600 px JPEG before sending (receipt stays readable). */
async function shrink(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.size < 600_000) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.8));
    return blob ? new File([blob], "receipt.jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file;
  }
}

export function PurchaseForm({ lang, items, today }: { lang: "th" | "en"; items: Item[]; today: string }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [state, action, pending] = useActionState(purchaseAction, undefined);
  const [idem] = useState(() => crypto.randomUUID());   // same key on retry = never saved twice
  const [lines, setLines] = useState<Line[]>([{ key: 1, item: "", qty: "", total: "" }]);
  const [total, setTotal] = useState("");
  const [busy, setBusy] = useState(false);
  const sum = lines.reduce((s, l) => s + (Number(l.total.replace(/,/g, "")) || 0), 0);
  const diff = Math.round((Number(total.replace(/,/g, "")) - sum) * 100) / 100;
  const set = (k: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));

  // Submit by hand (not <form action>) so React does not clear the form when the server says no.
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    const photo = fd.get("photo");
    if (photo instanceof File && photo.size > 0) fd.set("photo", await shrink(photo));
    setBusy(false);
    startTransition(() => action(fd));
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <input type="hidden" name="idem" value={idem} />
      {state?.error && <p role="alert" className="err">{errorText(state.error, lang)}</p>}
      <section className="card space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="vendor">{t("ร้าน", "Shop")}</label>
            <input id="vendor" name="vendor" className="field" list="vendors" required />
            <datalist id="vendors"><option value="Makro" /><option value="Shopee" /><option value="Lotus's" /><option value="Big C" /><option value="7-Eleven" /></datalist>
          </div>
          <div>
            <label className="label" htmlFor="purchased_on">{t("วันที่ซื้อ", "Date")}</label>
            <input id="purchased_on" name="purchased_on" type="date" className="field" defaultValue={today} required />
          </div>
          <div>
            <label className="label" htmlFor="receipt_no">{t("เลขที่ใบเสร็จ", "Receipt no.")}</label>
            <input id="receipt_no" name="receipt_no" className="field" />
          </div>
          <div>
            <label className="label" htmlFor="total">{t("ยอดรวมใบเสร็จ (บาท)", "Receipt total (THB)")}</label>
            <input id="total" name="total" inputMode="decimal" className="field" value={total} onChange={(e) => setTotal(e.target.value)} required />
          </div>
        </div>
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">{t("รายการในใบเสร็จ", "Lines on the receipt")}</h2>
        {lines.map((l, idx) => (
          <div key={l.key} className="space-y-2 rounded-xl border border-line p-3">
            <div className="flex items-center justify-between text-sm text-mute">
              <span>{t("รายการ", "Line")} {idx + 1}</span>
              {lines.length > 1 && <button type="button" className="text-bad" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}>{t("ลบ", "Remove")}</button>}
            </div>
            <select name="line_item" aria-label={t(`ของรายการ ${idx + 1}`, `Item of line ${idx + 1}`)} className="field" value={l.item} onChange={(e) => set(l.key, { item: e.target.value })}>
              <option value="">{t("เลือกของ…", "Choose item…")}</option>
              {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input name="line_qty" inputMode="decimal" className="field" aria-label={t(`จำนวนรายการ ${idx + 1}`, `Quantity of line ${idx + 1}`)}
                placeholder={t(`จำนวน (${items.find((i) => i.id === l.item)?.unit ?? "หน่วย"})`, `Qty (${items.find((i) => i.id === l.item)?.unit ?? "unit"})`)} value={l.qty} onChange={(e) => set(l.key, { qty: e.target.value })} />
              <input name="line_total" inputMode="decimal" className="field" aria-label={t(`ราคารวมรายการ ${idx + 1}`, `Total of line ${idx + 1}`)}
                placeholder={t("ราคารวมบรรทัดนี้", "Line total")} value={l.total} onChange={(e) => set(l.key, { total: e.target.value })} />
            </div>
            {Number(l.qty) > 0 && Number(l.total) > 0 && <p className="text-xs text-mute">{t("ต่อหน่วย", "Per unit")} ฿{(Number(l.total) / Number(l.qty)).toFixed(2)}</p>}
          </div>
        ))}
        <button type="button" className="btn w-full" onClick={() => setLines((ls) => [...ls, { key: Date.now(), item: "", qty: "", total: "" }])}>+ {t("เพิ่มรายการ", "Add line")}</button>
        <p className={`text-sm ${total && diff !== 0 ? "text-warn" : "text-mute"}`}>
          {t("รวมทุกบรรทัด", "Lines sum")} ฿{sum.toFixed(2)}{total ? (diff === 0 ? t(" ✓ ตรงกับยอดใบเสร็จ", " ✓ matches the receipt") : t(` · ต่างจากยอดใบเสร็จ ฿${diff.toFixed(2)}`, ` · differs by ฿${diff.toFixed(2)}`)) : ""}
        </p>
        <p className="text-xs text-mute">{t("ของในใบเสร็จที่ไม่ใช่ของ Welcome Set (เช่น น้ำยาล้างจาน) ให้ลงเป็นรายจ่ายในหน้าการเงิน (งานย่อย 1F) หรือรวมไว้ในหมายเหตุ", "Non-stock items on the receipt go in Money (step 1F) or the note.")}</p>
      </section>

      <section className="card space-y-3">
        <div>
          <label className="label" htmlFor="photo">{t("รูปใบเสร็จ (ไม่บังคับ)", "Receipt photo (optional)")}</label>
          <input id="photo" name="photo" type="file" accept="image/*,application/pdf" className="block w-full text-sm" />
          <p className="mt-1 text-xs text-mute">{t("รูปเก็บแบบส่วนตัว เห็นได้เฉพาะคนที่มีสิทธิ์สต๊อกหรือการเงิน", "Stored privately; only people with stock or money permission can see it")}</p>
        </div>
        <div>
          <label className="label" htmlFor="note">{t("หมายเหตุ", "Note")}</label>
          <input id="note" name="note" className="field" />
        </div>
      </section>
      <button className="btn-primary w-full" disabled={pending || busy}>{pending || busy ? t("กำลังบันทึก…", "Saving…") : t("บันทึกการรับของ", "Save purchase")}</button>
    </form>
  );
}

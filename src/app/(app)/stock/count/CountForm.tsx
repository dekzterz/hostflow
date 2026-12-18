"use client";
import { startTransition, useActionState } from "react";
import { countAction } from "../actions";
import { errorText } from "@/lib/errors";

type Item = { id: string; name: string; unit: string; on_hand: number };

export function CountForm({ lang, items, opening }: { lang: "th" | "en"; items: Item[]; opening: boolean }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [state, action, pending] = useActionState(countAction, undefined);
  return (
    <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); startTransition(() => action(fd)); }} className="space-y-3">
      <input type="hidden" name="opening" value={opening ? "1" : "0"} />
      {state?.error && <p role="alert" className="err">{errorText(state.error, lang)}</p>}
      <section className="card divide-y divide-line p-0">
        {items.map((i) => (
          <div key={i.id} className="flex items-center justify-between gap-3 p-3">
            <input type="hidden" name="item_id" value={i.id} />
            <label htmlFor={`q-${i.id}`} className="min-w-0">
              <span className="block font-medium">{i.name}</span>
              {!opening && <span className="text-xs text-mute">{t("ในระบบตอนนี้", "In the system now")} {i.on_hand} {i.unit}</span>}
            </label>
            <div className="flex items-center gap-2">
              <input id={`q-${i.id}`} name="qty" inputMode="decimal" className="field w-24 text-right" placeholder={opening ? "0" : t("ข้าม", "skip")} required={opening} />
              <span className="w-10 text-sm text-mute">{i.unit}</span>
            </div>
          </div>
        ))}
      </section>
      <div>
        <label className="label" htmlFor="note">{t("หมายเหตุ (ถ้ามี)", "Note (optional)")}</label>
        <input id="note" name="note" className="field" />
      </div>
      <button className="btn-primary w-full" disabled={pending}>
        {pending ? t("กำลังบันทึก…", "Saving…") : opening ? t("ยืนยันสต๊อกตั้งต้น", "Confirm opening stock") : t("ยืนยันผลการนับ", "Confirm count")}
      </button>
    </form>
  );
}

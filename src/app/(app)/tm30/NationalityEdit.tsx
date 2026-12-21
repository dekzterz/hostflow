import { NATIONALITIES } from "@/lib/nationalities";
import { setNationalityAction } from "./actions";

/** Small "change nationality" form for one person. Used on the lease and booking pages to fix a wrong tick. */
export function NationalityEdit({ guestId, current, back, lang }: { guestId: string; current: string | null; back: string; lang: "th" | "en" }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const known = NATIONALITIES.some(([c]) => c === current);
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-sage">{t("แก้สัญชาติ", "Change nationality")}</summary>
      <form action={setNationalityAction} className="mt-1 grid grid-cols-2 gap-2">
        <input type="hidden" name="g" value={guestId} /><input type="hidden" name="back" value={back} />
        <select name="nat" className="field min-h-9" defaultValue={known ? current! : current ? "other" : "THA"} aria-label={t("สัญชาติใหม่", "New nationality")}>
          {NATIONALITIES.map(([code, th, en]) => <option key={code} value={code}>{lang === "en" ? en : th} ({code})</option>)}
          <option value="other">{t("อื่น ๆ (พิมพ์รหัส 3 ตัว)", "Other (3-letter code)")}</option>
        </select>
        <input name="other" maxLength={3} defaultValue={known ? "" : current ?? ""} className="field min-h-9 uppercase" placeholder={t("รหัส 3 ตัว", "3 letters")} aria-label={t("รหัสสัญชาติอื่น", "Other nationality code")} />
        <button className="btn col-span-2 min-h-9">{t("บันทึกสัญชาติ", "Save nationality")}</button>
      </form>
    </details>
  );
}

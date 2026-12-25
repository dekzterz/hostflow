"use client";
import { useRef, useState } from "react";
import { BILL_MSG_FIELDS, BILL_MSG_KEYS, BILL_MSG_MAX, DEFAULT_BILL_MSG, buildTenantMessage, unknownWords, type BillMsgKey } from "@/lib/bill-message";

const TITLE: Record<BillMsgKey, [string, string]> = {
  bill_msg_th: ["ภาษาไทย: บิลปกติ", "Thai: normal bill"],
  bill_msg_overdue_th: ["ภาษาไทย: บิลเลยกำหนด", "Thai: overdue bill"],
  bill_msg_en: ["ภาษาอังกฤษ: บิลปกติ", "English: normal bill"],
  bill_msg_overdue_en: ["ภาษาอังกฤษ: บิลเลยกำหนด", "English: overdue bill"],
};
/** Made-up bill for the preview only. */
const SAMPLE = { room: "000", monthTh: "มกราคม 2570", monthEn: "January 2027", balance: "1,234.00", dueTh: "5 ม.ค. 2570", dueEn: "5 Jan 2027" };

export function BillMessageFields({ initial, uiLang }: { initial: Record<BillMsgKey, string>; uiLang: "th" | "en" }) {
  const t = (th: string, en: string) => (uiLang === "en" ? en : th);
  const [text, setText] = useState(initial);
  const boxes = useRef<Partial<Record<BillMsgKey, HTMLTextAreaElement | null>>>({});
  const set = (k: BillMsgKey, v: string) => setText((old) => ({ ...old, [k]: v }));
  const insert = (k: BillMsgKey, word: string) => {
    const el = boxes.current[k];
    if (!el) return;
    el.focus();
    el.setRangeText(`{${word}}`, el.selectionStart, el.selectionEnd, "end");
    set(k, el.value);
  };
  return BILL_MSG_KEYS.map((k) => {
    const msgLang = k.endsWith("_en") ? "en" : "th";
    const bad = unknownWords(text[k]);
    return (
      <section key={k} className="card space-y-2 text-sm">
        <label className="block font-semibold" htmlFor={k}>{t(...TITLE[k])}</label>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("แทรกข้อมูลจากบิล", "Insert from the bill")}>
          {BILL_MSG_FIELDS.map((f) => (
            <button key={f.field} type="button" className="btn min-h-9 px-3 text-xs" onClick={() => insert(k, f[msgLang])}>+ {f[uiLang]}</button>
          ))}
        </div>
        <textarea id={k} name={k} rows={6} maxLength={BILL_MSG_MAX} className="field py-2" value={text[k]}
          ref={(el) => { boxes.current[k] = el; }} onChange={(e) => set(k, e.target.value)} />
        {bad.length > 0 && <p role="alert" className="err">{t("ระบบไม่รู้จักคำนี้", "Unknown word")}: {bad.join(" ")}</p>}
        <p className="text-xs text-mute">{t("ตัวอย่าง (ข้อมูลสมมติ)", "Preview (made-up bill)")}</p>
        <pre data-preview={k} className="whitespace-pre-wrap break-words rounded-xl bg-soft p-3 font-sans">
          {buildTenantMessage({ ...SAMPLE, overdue: k.includes("overdue") }, msgLang, "https://…", { [k]: text[k] })}</pre>
        <p className="text-xs text-mute">{t("บรรทัดที่มีลิงก์จะแสดงเมื่อสร้างลิงก์บิลแล้วเท่านั้น", "The line with the link shows only after a bill link is made.")}</p>
        {text[k] !== DEFAULT_BILL_MSG[k] && <button type="button" className="btn min-h-9 px-3 text-xs" onClick={() => set(k, DEFAULT_BILL_MSG[k])}>{t("ใช้ข้อความมาตรฐาน", "Use the standard text")}</button>}
      </section>
    );
  });
}

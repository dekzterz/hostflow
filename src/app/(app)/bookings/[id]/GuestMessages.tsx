"use client";
import { useMemo, useState, useTransition } from "react";
import { MSG_LIST, buildMessage, fillCodes, type MsgBike, type MsgInput, type MsgKey } from "@/lib/guest-messages";
import { errorText } from "@/lib/errors";
import { aiReplyAction, markSentAction, revealCodesAction, threadAddAction, threadDeleteAction, unmarkSentAction, type AiReply } from "./message-actions";

type Sent = { id: string; template: string; sent_at: string };
type Line = { id: string; direction: "guest" | "host"; body: string; created_at: string };

/** Guest messages for one booking: ready-made texts from the booking (no AI), an optional AI helper for a new guest
 *  message, what was marked as sent, and the conversation kept with the booking. Nothing is sent from here. */
export function GuestMessages({ res, input, bikes, roomBikes, suggest, sent, thread, canCodes, aiOn, lang }: {
  res: string; input: Omit<MsgInput, "bikes">; bikes: MsgBike[]; roomBikes: string[]; suggest: MsgKey;
  sent: Sent[]; thread: Line[]; canCodes: boolean; aiOn: boolean; lang: "th" | "en";
}) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [tab, setTab] = useState<"ready" | "ai" | "history">("ready");
  const [key, setKey] = useState<MsgKey>(suggest);
  const defaultBikes = roomBikes.slice(0, Math.max(1, Math.min(input.people, roomBikes.length)));
  const [picked, setPicked] = useState<string[]>(defaultBikes);
  const [codes, setCodes] = useState<{ locker?: string | null; bikes?: Record<string, string | null> }>({});
  const [edit, setEdit] = useState<Record<string, { en: string; th: string }>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const chosen = bikes.filter((b) => picked.includes(b.id));
  const built = useMemo(() => buildMessage(key, { ...input, bikes: chosen }), [key, input, chosen]);
  const stateKey = `${key}:${picked.join(",")}`;
  // Airbnb shows plain text, so the bold marks of the house style are dropped on screen and when copied
  const en = edit[stateKey]?.en ?? fillCodes(built.en, codes).replace(/\*\*/g, "");
  const th = edit[stateKey]?.th ?? fillCodes(built.th, codes).replace(/\*\*/g, "");
  const hasTokens = /\[\[(LOCKER_CODE|BIKE_CODE:[^\]]+)\]\]/.test(en);
  const sentKeys = new Set(sent.map((s) => s.template));

  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text.replace(/\*\*/g, "")); setMsg(t(`คัดลอก${what}แล้ว (ยังไม่นับว่าส่ง)`, `${what} copied (not counted as sent)`)); }
    catch { setMsg(t("คัดลอกไม่ได้ ให้เลือกข้อความแล้วคัดลอกเอง", "Could not copy; select the text and copy it")); }
  };
  const reveal = () => start(async () => {
    const r = await revealCodesAction(res, picked);
    if (r.error) return setMsg(errorText(r.error, lang));
    setCodes({ locker: r.locker, bikes: r.bikes });
    setEdit({});
    setMsg(t("ใส่รหัสจริงลงในข้อความแล้ว", "Real codes filled in"));
  });
  const mark = (k: string) => start(async () => {
    const r = await markSentAction(res, k);
    setMsg(r.error ? errorText(r.error, lang) : t("บันทึกว่าส่งแล้ว", "Marked as sent"));
  });

  const tabBtn = (k: typeof tab, label: string) => (
    <button type="button" onClick={() => setTab(k)} aria-pressed={tab === k} data-msg-tab={k}
      className={`min-h-10 rounded-lg px-3 text-sm ${tab === k ? "bg-sage font-semibold text-sage-ink" : "hover:bg-hover"}`}>{label}</button>
  );

  return (
    <section className="card space-y-3 text-sm" data-guest-messages>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t("ข้อความถึงแขก", "Guest messages")}</h2>
        <div className="flex gap-1 rounded-xl border border-line p-1">
          {tabBtn("ready", t("ข้อความสำเร็จรูป", "Ready-made"))}
          {tabBtn("ai", t("ช่วยตอบ (AI)", "Reply helper (AI)"))}
          {tabBtn("history", t(`ประวัติ (${sent.length + thread.length})`, `History (${sent.length + thread.length})`))}
        </div>
      </div>
      <p className="text-xs text-mute">{t("ส่งจริงในแอป Airbnb เหมือนเดิม ระบบไม่ส่งเอง และการกดคัดลอกยังไม่นับว่าส่งแล้ว", "Send in the Airbnb app as usual. Nothing is sent from here, and copying is not counted as sent.")}</p>
      {msg && <p role="status" className="rounded-lg bg-soft px-3 py-2">{msg}</p>}

      {tab === "ready" && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("เลือกข้อความ", "Choose a message")}>
            {MSG_LIST.map((m) => (
              <button key={m.key} type="button" onClick={() => setKey(m.key)} aria-pressed={key === m.key} data-msg={m.key}
                className={`min-h-10 rounded-full border px-3 ${key === m.key ? "border-sage bg-sage/10 font-semibold text-sage" : "border-line hover:bg-hover"}`}>
                {sentKeys.has(m.key) ? "✓ " : ""}{lang === "en" ? m.en : m.th}{m.key === suggest ? t(" · แนะนำตอนนี้", " · now") : ""}
              </button>
            ))}
          </div>

          {key === "bicycle" && (
            <fieldset className="rounded-xl border border-line p-2">
              <legend className="px-1 text-xs text-mute">{t("จักรยานที่จะแจ้งแขก (เลือกคันอื่นได้ถ้าต้องสลับ)", "Bicycles to tell the guest about (pick another if needed)")}</legend>
              <div className="flex flex-wrap gap-3">
                {bikes.map((b) => (
                  <label key={b.id} className="flex min-h-10 items-center gap-2">
                    <input type="checkbox" checked={picked.includes(b.id)} data-bike={b.name}
                      onChange={(e) => setPicked((p) => e.target.checked ? [...p, b.id] : p.filter((x) => x !== b.id))} />
                    {b.name}{roomBikes.includes(b.id) ? t(" (ประจำห้องนี้)", " (this room)") : ""}{b.status !== "available" ? t(" · ไม่พร้อม", " · not available") : ""}
                  </label>
                ))}
                {bikes.length === 0 && <span className="text-mute">{t("ยังไม่มีจักรยานในระบบ", "No bicycles yet")}</span>}
              </div>
            </fieldset>
          )}

          {(built.missing.length > 0 || built.attach.length > 0) && (
            <ul className="space-y-1 rounded-xl bg-warn-bg p-3 text-warn" data-msg-missing>
              {built.missing.map((m) => <li key={m.en}>⚠ {lang === "en" ? m.en : m.th}</li>)}
              {built.attach.map((m) => <li key={m.en}>📎 {lang === "en" ? m.en : m.th}</li>)}
            </ul>
          )}

          {hasTokens && canCodes && (
            <button type="button" className="btn w-full" onClick={reveal} disabled={pending} data-fill-codes>
              🔐 {t("ใส่รหัสจริงลงในข้อความ (ระบบเก็บประวัติทุกครั้ง)", "Fill in the real codes (the view is logged)")}
            </button>
          )}
          {hasTokens && !canCodes && <p className="text-xs text-mute">{t("คุณไม่มีสิทธิ์ดูรหัส ให้เจ้าของใส่รหัสก่อนส่ง", "You can't view codes; ask the owner to fill them in")}</p>}

          <div className="grid gap-3 lg:grid-cols-2">
            {([["en", "English", en], ["th", "ภาษาไทย", th]] as const).map(([k, label, v]) => (
              <div key={k} className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="label" htmlFor={`msg-${k}`}>{label}</label>
                  <button type="button" className="btn min-h-9 px-3 text-xs" onClick={() => copy(v, k === "en" ? t("ภาษาอังกฤษ", "English") : t("ภาษาไทย", "Thai"))} data-copy={k}>
                    {t("คัดลอก", "Copy")} {k === "en" ? "EN" : "TH"}
                  </button>
                </div>
                <textarea id={`msg-${k}`} className="field min-h-64 font-[inherit] leading-relaxed" value={v} data-msg-text={k}
                  onChange={(e) => setEdit((s) => ({ ...s, [stateKey]: { en: k === "en" ? e.target.value : en, th: k === "th" ? e.target.value : th } }))} />
              </div>
            ))}
          </div>
          <button type="button" className="btn-primary w-full" onClick={() => mark(key)} disabled={pending} data-mark-sent>
            ✓ {t("ส่งใน Airbnb แล้ว (บันทึกสถานะ)", "Sent in Airbnb (record it)")}
          </button>
        </div>
      )}

      {tab === "ai" && <AiHelper res={res} aiOn={aiOn} lang={lang} onSaved={(m) => setMsg(m)} copy={copy} />}

      {tab === "history" && (
        <div className="space-y-3">
          <div>
            <h3 className="mb-1 font-semibold">{t("ข้อความที่บันทึกว่าส่งแล้ว", "Marked as sent")}</h3>
            {sent.length === 0 ? <p className="text-mute">{t("ยังไม่มี", "None yet")}</p> : (
              <ul className="divide-y divide-line" data-sent-list>
                {sent.map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span>✓ {(() => { const m = MSG_LIST.find((x) => x.key === s.template); return m ? (lang === "en" ? m.en : m.th) : s.template; })()}
                      <span className="text-mute"> · {new Date(s.sent_at).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}</span></span>
                    <button type="button" className="text-bad" onClick={() => start(async () => { const r = await unmarkSentAction(s.id, res); if (r.error) setMsg(errorText(r.error, lang)); })}>{t("ยกเลิก", "Undo")}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-1 font-semibold">{t("บทสนทนาที่เก็บไว้กับการจองนี้", "Conversation kept with this booking")}</h3>
            {thread.length === 0 ? <p className="text-mute">{t("ยังไม่มี", "None yet")}</p> : (
              <ul className="space-y-2" data-thread>
                {thread.map((l) => (
                  <li key={l.id} className={`rounded-xl p-2.5 ${l.direction === "guest" ? "bg-soft" : "border border-line"}`}>
                    <div className="mb-1 flex items-center justify-between text-xs text-mute">
                      <span>{l.direction === "guest" ? t("แขก", "Guest") : t("เราตอบ", "Our reply")} · {new Date(l.created_at).toLocaleString(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })}</span>
                      <button type="button" className="text-bad" onClick={() => start(async () => { const r = await threadDeleteAction(l.id, res); if (r.error) setMsg(errorText(r.error, lang)); })}>{t("ลบ", "Delete")}</button>
                    </div>
                    <p className="whitespace-pre-wrap">{l.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function AiHelper({ res, aiOn, lang, onSaved, copy }: { res: string; aiOn: boolean; lang: "th" | "en"; onSaved: (m: string) => void; copy: (v: string, what: string) => void }) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [text, setText] = useState("");
  const [out, setOut] = useState<AiReply | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [replyEn, setReplyEn] = useState("");
  const [replyTh, setReplyTh] = useState("");
  const [pending, start] = useTransition();
  const run = (mode: string) => start(async () => {
    setErr(null);
    const r = await aiReplyAction(res, text, mode);
    if (r.error) return setErr(r.error === "off" ? t("ยังไม่ได้เปิดใช้ AI ในระบบ", "AI is not turned on") : r.error === "ai" ? t("AI ตอบไม่ได้ตอนนี้ ลองใหม่อีกครั้ง", "The AI could not answer; try again") : errorText(r.error, lang));
    setOut(r.result!); setReplyEn(r.result!.reply_en); setReplyTh(r.result!.reply_th);
  });
  const FIELD: Record<string, [string, string]> = {
    expected_arrival_time: ["เวลามาถึง", "Arrival time"], early_check_in: ["ขอเช็กอินก่อนเวลา", "Early check-in"], late_check_out: ["ขอเช็กเอาต์ช้า", "Late checkout"],
    luggage_storage: ["ฝากกระเป๋า", "Luggage storage"], bikes: ["จักรยาน", "Bicycles"], guest_count: ["จำนวนแขก", "Guest count"], special_request: ["คำขอพิเศษ", "Special request"],
  };
  if (!aiOn) return <p className="rounded-xl bg-soft p-3 text-mute">{t("ยังไม่ได้เปิดใช้ AI ในระบบ ใช้ข้อความสำเร็จรูปได้ตามปกติ", "AI is not turned on. Ready-made messages still work.")}</p>;
  return (
    <div className="space-y-3" data-ai-helper>
      <label className="label" htmlFor="guest-text">{t("วางข้อความล่าสุดของแขกจาก Airbnb", "Paste the guest's latest message from Airbnb")}</label>
      <textarea id="guest-text" className="field min-h-28" value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
      <p className="text-xs text-mute">{t("ส่งให้ AI เฉพาะข้อมูลที่ต้องใช้ตอบ (ชื่อต้น ห้อง วันที่ เวลา คำขอ) ไม่ส่งรหัส Locker รหัสจักรยาน หรือข้อมูลพาสปอร์ต", "Only what's needed goes to the AI (first name, room, dates, times, requests). Never codes or passport data.")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn-primary" disabled={pending || !text.trim()} onClick={() => run("reply")} data-ai-run>{pending ? t("กำลังคิด…", "Thinking…") : t("แปลและช่วยคิดคำตอบ", "Translate and suggest a reply")}</button>
        {out && <>
          <button type="button" className="btn" disabled={pending} onClick={() => run("shorter")}>{t("สั้นลง", "Shorter")}</button>
          <button type="button" className="btn" disabled={pending} onClick={() => run("warmer")}>{t("เป็นกันเองขึ้น", "Warmer")}</button>
          <button type="button" className="btn" disabled={pending} onClick={() => run("polite")}>{t("สุภาพขึ้น", "More polite")}</button>
          <button type="button" className="btn" disabled={pending} onClick={() => run("late")}>{t("ขอโทษที่ตอบช้า", "Sorry for the late reply")}</button>
        </>}
      </div>
      {err && <p className="text-bad">{err}</p>}
      {out && (
        <div className="space-y-3" data-ai-result>
          <div className="rounded-xl bg-soft p-3"><b className="block">1. {t("คำแปล", "Translation")}</b><p className="whitespace-pre-wrap">{out.translation_th}</p></div>
          <div className="rounded-xl bg-soft p-3"><b className="block">2. {t("แขกต้องการอะไร", "What the guest wants")}</b><p>{out.summary_th}</p></div>
          {(out.updates.length > 0 || out.tasks_th.length > 0) && (
            <div className="rounded-xl border border-gold/50 p-3">
              <b className="block">3. {t("ควรอัปเดตในการจอง (ยังไม่ได้บันทึก ตรวจแล้วกด แก้ไข ที่การจอง)", "Suggested booking updates (not saved; check and use Edit)")}</b>
              <ul className="list-disc pl-5">
                {out.updates.map((u, i) => <li key={i}>{(FIELD[u.field] ?? [u.field, u.field])[lang === "en" ? 1 : 0]}: <b>{u.value}</b> {u.note_th && <span className="text-mute">({u.note_th})</span>}</li>)}
                {out.tasks_th.map((x, i) => <li key={`t${i}`}>{x}</li>)}
              </ul>
              <a href={`/bookings/${res}/edit`} className="link mt-1 inline-block">{t("เปิดหน้าแก้ไขการจอง ›", "Open booking edit ›")}</a>
            </div>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between"><b>4. {t("คำตอบภาษาอังกฤษ", "English reply")}</b><button type="button" className="btn min-h-9 px-3 text-xs" onClick={() => copy(replyEn, t("ภาษาอังกฤษ", "English"))}>{t("คัดลอก", "Copy")} EN</button></div>
              <textarea className="field min-h-40" value={replyEn} onChange={(e) => setReplyEn(e.target.value)} aria-label={t("คำตอบภาษาอังกฤษ", "English reply")} />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between"><b>5. {t("คำแปลภาษาไทย", "Thai translation")}</b><button type="button" className="btn min-h-9 px-3 text-xs" onClick={() => copy(replyTh, t("ภาษาไทย", "Thai"))}>{t("คัดลอก", "Copy")} TH</button></div>
              <textarea className="field min-h-40" value={replyTh} onChange={(e) => setReplyTh(e.target.value)} aria-label={t("คำแปลภาษาไทย", "Thai translation")} />
            </div>
          </div>
          <button type="button" className="btn w-full" disabled={pending} onClick={() => start(async () => {
            const r = await threadAddAction(res, "host", replyEn);
            onSaved(r.error ? errorText(r.error, lang) : t("เก็บคำตอบไว้ในประวัติแล้ว", "Reply kept in the history"));
          })}>{t("ส่งคำตอบนี้แล้ว เก็บไว้ในประวัติ", "I sent this reply; keep it in the history")}</button>
        </div>
      )}
    </div>
  );
}

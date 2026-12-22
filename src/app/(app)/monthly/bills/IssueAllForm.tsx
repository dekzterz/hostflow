"use client";
import { useState } from "react";
import { issueAllAction } from "../actions";

/** Issue every ready draft of the month, with the date the owner picks for the bills ("ลงวันที่"). */
export function IssueAllForm({ month, today, maxDate, count, lang, primary, note }: {
  month: string; today: string; maxDate: string; count: number; lang: "th" | "en"; primary?: boolean; note?: string;
}) {
  const t = (th: string, en: string) => (lang === "en" ? en : th);
  const [date, setDate] = useState(today);
  const back = date < today;
  return (
    <form action={issueAllAction} className="space-y-2" data-issue-all>
      <input type="hidden" name="month" value={month} />
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label className="label" htmlFor={`issue-date-${month}`}>{t("ลงวันที่ในบิล", "Date on the bills")}</label>
          <input id={`issue-date-${month}`} name="issue_date" type="date" className="field" value={date} max={maxDate}
            onChange={(e) => setDate(e.target.value || today)} data-issue-date />
        </div>
        {back && (
          <div>
            <label className="label" htmlFor={`issue-reason-${month}`}>{t("เหตุผลที่ลงวันที่ย้อนหลัง", "Why an earlier date")}</label>
            <input id={`issue-reason-${month}`} name="reason" required className="field" placeholder={t("เช่น ออกบิลตามรอบเดิม", "e.g. bill for the usual round")} data-issue-reason />
          </div>
        )}
      </div>
      <button className={`${primary ? "btn-primary" : "btn"} w-full`}>{t(`ออกบิลที่พร้อม ${count} ใบ`, `Issue ${count} ready bill(s)`)}</button>
      <p className="text-xs text-mute">{t("ลงวันที่ย้อนหลังต้องใส่เหตุผล ลงวันที่ล่วงหน้าได้ไม่เกิน 31 วัน", "An earlier date needs a reason. Up to 31 days ahead is allowed.")}{note ? ` ${note}` : ""}</p>
    </form>
  );
}

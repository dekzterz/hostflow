"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { monthName, shiftMonth, type Lang } from "@/lib/rent";

const SHORT_TH = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const SHORT_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * One month-and-year picker for the whole site: ‹ [calendar icon, month year] › and a pop-up with a year switch and a
 * 12-month grid. Every choice is a plain link (works without JavaScript too). `href` is the page path with its other
 * query values; the chosen month goes in `param`. Years are not fixed: any year can be reached.
 */
export function MonthPicker({ month, current, base, query = {}, param = "month", lang, label, currentLabel, min, max, marks }: {
  month: string; current?: string; base: string; query?: Record<string, string>; param?: string; lang: Lang;
  label?: string; currentLabel?: string; min?: string; max?: string; marks?: string[];
}) {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(Number(month.slice(0, 4)));
  const box = useRef<HTMLDivElement>(null);
  const en = lang === "en";
  const t = (th: string, e: string) => (en ? e : th);
  const yearText = (y: number) => (en ? String(y) : `พ.ศ. ${y + 543}`);
  const href = (m: string) => {
    const u = new URLSearchParams(query);
    if (current && m === current) u.delete(param); else u.set(param, m);
    const s = u.toString();
    return s ? `${base}?${s}` : base;
  };
  const allowed = (m: string) => (!min || m >= min) && (!max || m <= max);
  const marked = new Set(marks ?? []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);

  const prev = shiftMonth(month, -1), next = shiftMonth(month, 1);
  const arrow = "grid size-11 shrink-0 place-items-center rounded-xl text-xl text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-[var(--focus)]";
  return (
    <div ref={box} className="relative" data-month-picker={month}>
      <div className="flex items-center gap-1 rounded-2xl border border-line bg-panel p-1 shadow-sm">
        {allowed(prev) ? <Link href={href(prev)} prefetch={false} className={arrow} aria-label={t("เดือนก่อน", "Previous month")} data-month-prev>‹</Link>
          : <span className={`${arrow} opacity-30`} aria-hidden>‹</span>}
        <button type="button" onClick={() => { setYear(Number(month.slice(0, 4))); setOpen((o) => !o); }} aria-expanded={open} aria-haspopup="dialog"
          className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl px-3 font-semibold hover:bg-hover" data-month-open>
          <Icon name="calendar" className="size-5 shrink-0 text-sage" />
          <span className="truncate">{label ? <span className="hidden sm:inline">{label} </span> : null}{monthName(month, lang)}</span>
          <svg viewBox="0 0 20 20" aria-hidden className={`size-4 shrink-0 text-mute transition-transform ${open ? "rotate-180" : ""}`}><path d="M5 8l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        {allowed(next) ? <Link href={href(next)} prefetch={false} className={arrow} aria-label={t("เดือนถัดไป", "Next month")} data-month-next>›</Link>
          : <span className={`${arrow} opacity-30`} aria-hidden>›</span>}
      </div>
      {current && month !== current && (
        <Link href={href(current)} prefetch={false} className="mt-1.5 inline-flex min-h-9 items-center gap-1 text-sm font-medium text-sage hover:underline" data-month-now>
          ↺ {currentLabel ?? t("กลับรอบบิลปัจจุบัน", "Back to the current round")} ({monthName(current, lang)})
        </Link>
      )}
      {open && (
        <div role="dialog" aria-label={t("เลือกเดือนและปี", "Choose month and year")}
          className="absolute inset-x-0 top-full z-30 mx-auto mt-2 w-full max-w-sm rounded-2xl border border-line bg-panel p-3 shadow-xl sm:left-1/2 sm:right-auto sm:w-[22rem] sm:-translate-x-1/2" data-month-popup>
          <div className="mb-2 flex items-center justify-between">
            <button type="button" onClick={() => setYear((y) => y - 1)} className={arrow} aria-label={t("ปีก่อน", "Previous year")} data-year-prev>‹</button>
            <span className="font-bold" data-year={year}>{yearText(year)}</span>
            <button type="button" onClick={() => setYear((y) => y + 1)} className={arrow} aria-label={t("ปีถัดไป", "Next year")} data-year-next>›</button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(en ? SHORT_EN : SHORT_TH).map((name, i) => {
              const m = `${year}-${String(i + 1).padStart(2, "0")}`;
              const on = m === month;
              const now = m === current;
              const cls = `relative grid min-h-12 place-items-center rounded-xl border text-sm font-medium ${on ? "border-sage bg-sage text-sage-ink" : now ? "border-sage/60 text-sage" : "border-line hover:border-sage hover:bg-hover"}`;
              if (!allowed(m)) return <span key={m} className={`${cls} opacity-35`} aria-disabled="true">{name}</span>;
              return (
                <Link key={m} href={href(m)} prefetch={false} onClick={() => setOpen(false)} aria-current={on ? "date" : undefined} className={cls} data-month-cell={m}>
                  {name}
                  {marked.has(m) && !on && <span aria-hidden className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-[var(--gold)]" />}
                </Link>
              );
            })}
          </div>
          {current && (
            <Link href={href(current)} prefetch={false} onClick={() => setOpen(false)} className="btn mt-3 w-full min-h-11">
              {currentLabel ?? t("รอบบิลปัจจุบัน", "Current round")} · {monthName(current, lang)}
            </Link>
          )}
          {marks && marks.length > 0 && <p className="mt-2 flex items-center gap-1.5 text-xs text-mute"><span className="size-1.5 rounded-full bg-[var(--gold)]" />{t("มีข้อมูลบิลจาก Excel", "Has bills from Excel")}</p>}
        </div>
      )}
    </div>
  );
}

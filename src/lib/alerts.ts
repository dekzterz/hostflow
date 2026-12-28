// Alerts for the notification centre and the overview page.
// Worked out from live data each time; only "read" / "done" is stored (table notification_states).
// Pure functions: no database calls here, so they can be unit-tested.

export type AlertTone = "bad" | "warn" | "info";
export type AlertIcon = "idcard" | "bolt" | "bill" | "money" | "card" | "calendar" | "box";
export type Alert = {
  key: string; tone: AlertTone; icon: AlertIcon; href: string;
  title: [string, string]; detail: [string, string];
  /** Due moment in Bangkok local time "YYYY-MM-DDTHH:mm", or null when there is no deadline. */
  due: string | null;
  /** Shown as a banner on the overview page (the rest live in the notification centre and the to-do list). */
  banner: boolean;
};

export type AlertInput = {
  today: string;                         // YYYY-MM-DD (Bangkok)
  tm30?: { check_in: string; arrived_at: string | null; status: string }[] | null;   // open people only
  /** People whose nationality is not known yet (TM.30 cannot be decided). Not counted as TM.30. */
  nationalityUnknown?: number;
  tm30Waiting?: number; // reported, the result file is not attached yet
  round?: { month?: string; required: number; done: number; read_day: number; bill_day: number; due_day: number; draft_bills: number; billing_ready: boolean } | null;
  overview?: { slips: number; checkins: number; drafts: number; leases_ending: number; receivable_monthly: number } | null;
  openingStockConfirmed: boolean;
};

const pad = (n: number) => String(n).padStart(2, "0");
/** Bangkok local "YYYY-MM-DDTHH:mm" for a timestamp. */
export function bangkokLocal(d: Date): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).reduce<Record<string, string>>((a, x) => ((a[x.type] = x.value), a), {});
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
function addDay(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayOf = (month: string, day: number) => `${month}-${pad(Math.min(day, 28))}`;

/** TM.30 must be filed within 24 hours of arrival. Without an arrival time, count from check-in at 14:00. */
export function tm30Due(p: { check_in: string; arrived_at: string | null }): string {
  if (p.arrived_at) return bangkokLocal(new Date(new Date(p.arrived_at).getTime() + 24 * 3600 * 1000));
  return `${addDay(p.check_in, 1)}T14:00`;
}

export function buildAlerts(i: AlertInput): Alert[] {
  const out: Alert[] = [];
  const month = i.today.slice(0, 7);
  const day = Number(i.today.slice(8));
  const tm = i.tm30 ?? [];
  if (tm.length) {
    const late = tm.filter((x) => x.status === "overdue").length;
    const due = tm.map(tm30Due).sort()[0];
    out.push({
      key: `tm30:${i.today}:${tm.length}`, tone: late ? "bad" : "warn", icon: "idcard", href: "/tm30", due, banner: true,
      title: late ? [`ด่วน: ตม.30 เลยกำหนด 24 ชม. แล้ว ${late} คน`, `Urgent: ${late} TM.30 report(s) past 24 hours`] : [`ตม.30 ต้องแจ้ง ${tm.length} คน`, `${tm.length} TM.30 report(s) to file`],
      detail: ["ต้องแจ้งภายใน 24 ชม. หลังแขกเข้าพัก", "Must be filed within 24 hours of arrival"],
    });
  }
  const nf = i.tm30Waiting ?? 0;
  if (nf > 0) {
    out.push({
      key: `tm30file:${i.today}:${nf}`, tone: "warn", icon: "idcard", href: "/tm30/attach", due: null, banner: true,
      title: [`แจ้ง ตม.30 แล้ว รอแนบหลักฐาน ${nf} คน`, `${nf} TM.30 result file(s) to attach`],
      detail: ["แนบภาพหน้าจอหรือ PDF ผลการแจ้ง เอกสารจึงครบ", "Attach the screenshot or PDF of the result to complete the file"],
    });
  }
  const nu = i.nationalityUnknown ?? 0;
  if (nu > 0) {
    out.push({
      key: `nationality:${i.today}:${nu}`, tone: "info", icon: "idcard", href: "/tm30#nationality", due: null, banner: true,
      title: [`รอระบุสัญชาติ ${nu} คน`, `${nu} people need a nationality`],
      detail: ["ระบุสัญชาติก่อน ระบบจึงรู้ว่าใครต้องแจ้ง ตม.30 (คนไทยไม่ต้องแจ้ง)", "Set the nationality so the system knows who needs TM.30 (Thai people do not)"],
    });
  }
  const r = i.round;
  if (r && r.required > 0) {
    const left = r.required - r.done;
    // Excel cycle: in late month M-1 we read meters and issue the bills for month M (the round month)
    const rm = r.month ?? month;
    const inRound = day >= r.read_day;
    if (inRound && left > 0) {
      out.push({
        key: `meter:${rm}`, tone: "warn", icon: "bolt", href: "/monthly/meters/round", due: `${dayOf(month, r.read_day)}T23:59`, banner: true,
        title: ["ถึงรอบจดมิเตอร์", "Meter reading is due"],
        detail: [`จดแล้ว ${r.done} จาก ${r.required} ห้อง เหลือ ${left} ห้อง`, `${r.done} of ${r.required} rooms read, ${left} to go`],
      });
    }
    if (day >= r.bill_day && r.billing_ready && r.draft_bills > 0) {
      out.push({
        key: `bills:${rm}`, tone: "info", icon: "bill", href: `/monthly/bills?month=${rm}`, due: `${dayOf(month, r.bill_day)}T23:59`, banner: true,
        title: ["ถึงรอบตรวจและออกบิล", "Time to check and issue bills"],
        detail: [`บิลร่าง ${r.draft_bills} ใบ รอตรวจ`, `${r.draft_bills} draft bill(s) to check`],
      });
    }
    if (day <= r.due_day && i.overview && i.overview.receivable_monthly > 0) {
      out.push({
        key: `due:${month}`, tone: "info", icon: "money", href: "/monthly", due: `${dayOf(month, r.due_day)}T23:59`, banner: true,
        title: [`ครบกำหนดชำระวันที่ ${r.due_day}`, `Payment due on the ${r.due_day}th`],
        detail: [`ยังค้างรับ ฿${i.overview.receivable_monthly.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                 `฿${i.overview.receivable_monthly.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} still to collect`],
      });
    }
  }
  const o = i.overview;
  if (o) {
    if (o.slips > 0) out.push({ key: `slips:${i.today}:${o.slips}`, tone: "warn", icon: "card", href: "/monthly/slips", due: null, banner: false,
      title: [`สลิปรอตรวจ ${o.slips} รายการ`, `${o.slips} slip(s) to check`], detail: ["ตรวจยอดแล้วยืนยันการรับเงิน", "Check the amount, then confirm the payment"] });
    if (o.checkins > 0) out.push({ key: `checkins:${i.today}:${o.checkins}`, tone: "warn", icon: "idcard", href: "/tm30", due: null, banner: false,
      title: [`ข้อมูลเช็กอินออนไลน์รอตรวจ ${o.checkins} รายการ`, `${o.checkins} online check-in(s) to review`], detail: ["ตรวจข้อมูลที่แขกกรอก", "Review what the guest entered"] });
    if (o.drafts > 0) out.push({ key: `drafts:${month}:${o.drafts}`, tone: "info", icon: "bill", href: `/monthly/bills?month=${month}`, due: null, banner: false,
      title: [`บิลร่างยังไม่ออก ${o.drafts} ใบ`, `${o.drafts} draft bill(s) not issued`], detail: ["ตรวจแล้วกดออกบิล", "Check, then issue"] });
    if (o.leases_ending > 0) out.push({ key: `leases:${month}:${o.leases_ending}`, tone: "info", icon: "calendar", href: "/monthly", due: null, banner: false,
      title: [`สัญญาจะหมด/ย้ายออกใน 30 วัน ${o.leases_ending} ห้อง`, `${o.leases_ending} lease(s) ending within 30 days`], detail: ["คุยต่อสัญญาหรือเตรียมห้อง", "Renew or get the room ready"] });
  }
  if (!i.openingStockConfirmed) out.push({ key: "opening-stock", tone: "warn", icon: "box", href: "/stock/count", due: null, banner: true,
    title: ["ยังไม่ได้ยืนยันยอดสต๊อกตั้งต้น", "Opening stock is not confirmed yet"], detail: ["ตัวเลขสต๊อกจะเป็น 0 จนกว่าจะนับของจริงและยืนยัน", "Stock stays 0 until a real count is confirmed"] });
  return out;
}

/** Overdue / soon / later, for the coloured due label. */
export function dueState(due: string | null, now: string): "overdue" | "today" | "later" | "none" {
  if (!due) return "none";
  if (due < now) return "overdue";
  return due.slice(0, 10) === now.slice(0, 10) ? "today" : "later";
}

/** Most urgent first: red, then overdue, then by due time; no-deadline items last. */
export function sortAlerts<T extends Alert>(list: T[], now: string): T[] {
  const rank = (a: Alert) => (a.tone === "bad" ? 0 : dueState(a.due, now) === "overdue" ? 1 : a.due ? 2 : 3);
  return [...list].sort((a, b) => rank(a) - rank(b) || (a.due ?? "~").localeCompare(b.due ?? "~"));
}

/** "จ. 24 ธ.ค. 23:59" style label for a Bangkok-local due moment. */
export function fmtDue(due: string, lang: "th" | "en", weekday = false) {
  return new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "th-TH", { timeZone: "Asia/Bangkok", ...(weekday ? { weekday: "short" as const } : {}), day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    .format(new Date(`${due}:00+07:00`));
}

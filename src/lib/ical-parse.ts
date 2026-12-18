// Airbnb iCal: a read-only calendar export. It only contains dates and a booking id (UID):
// no guest name, no price, no guest count. Those must be filled in by hand.
export type IcalEvent = { uid: string; start: string; end: string; blocked: boolean };

const AIRBNB_HOST = /(^|\.)airbnb\.[a-z]{2,3}(\.[a-z]{2})?$/i;
export function isAirbnbUrl(u: string) {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && AIRBNB_HOST.test(url.hostname);
  } catch {
    return false;
  }
}

const toDate = (v: string) => {
  const m = v.match(/(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};

export function parseIcal(text: string): IcalEvent[] {
  if (!text.includes("BEGIN:VCALENDAR")) throw new Error("not an iCal calendar");
  const lines = text.replace(/\r\n[ \t]/g, "").replace(/\n[ \t]/g, "").split(/\r?\n/);
  const out: IcalEvent[] = [];
  let cur: Record<string, string> | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") cur = {};
    else if (line === "END:VEVENT" && cur) {
      const start = toDate(cur.DTSTART ?? ""), end = toDate(cur.DTEND ?? "");
      if (cur.UID && start && end && end > start) {
        out.push({ uid: cur.UID.trim(), start, end, blocked: /not available|blocked/i.test(cur.SUMMARY ?? "") });
      }
      cur = null;
    } else if (cur) {
      const i = line.indexOf(":");
      if (i > 0) cur[line.slice(0, i).split(";")[0].toUpperCase()] = line.slice(i + 1);
    }
  }
  return out;
}


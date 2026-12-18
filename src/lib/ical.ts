import "server-only";
import { isAirbnbUrl, parseIcal, type IcalEvent } from "./ical-parse";

export { isAirbnbUrl };

/** Fetches an Airbnb calendar; follows at most 3 redirects and only to Airbnb hosts. */
export async function fetchIcal(url: string): Promise<IcalEvent[]> {
  let u = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!isAirbnbUrl(u)) throw new Error("link is not an Airbnb calendar");
    const res = await fetch(u, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(15000), headers: { accept: "text/calendar" } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      u = new URL(res.headers.get("location")!, u).toString();
      continue;
    }
    if (!res.ok) throw new Error(`Airbnb answered ${res.status}`);
    const body = await res.text();
    if (body.length > 2_000_000) throw new Error("calendar file too large");
    return parseIcal(body);
  }
  throw new Error("too many redirects");
}

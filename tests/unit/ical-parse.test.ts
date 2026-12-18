// Run: node --experimental-strip-types --test tests/unit/ical-parse.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { isAirbnbUrl, parseIcal } from "../../src/lib/ical-parse.ts";

// Shape of an Airbnb export (sample data, not a real booking)
const SAMPLE = [
  "BEGIN:VCALENDAR", "PRODID;X-RICAL-TZSOURCE=TZINFO:-//Airbnb Inc//Hosting Calendar 1.0//EN", "VERSION:2.0",
  "BEGIN:VEVENT", "DTEND;VALUE=DATE:20270105", "DTSTART;VALUE=DATE:20270103", "UID:1418fb94e984-sample-1@airbnb.com",
  "DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/details/HMTEST\\nPhone Number (Las", " t 4 Digits): 0000", "SUMMARY:Reserved", "END:VEVENT",
  "BEGIN:VEVENT", "DTEND;VALUE=DATE:20270111", "DTSTART;VALUE=DATE:20270110", "UID:7f3a-sample-2@airbnb.com", "SUMMARY:Airbnb (Not available)", "END:VEVENT",
  "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270120", "UID:broken@airbnb.com", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("parses reserved and blocked events, skips broken ones", () => {
  const ev = parseIcal(SAMPLE);
  assert.deepEqual(ev, [
    { uid: "1418fb94e984-sample-1@airbnb.com", start: "2027-01-03", end: "2027-01-05", blocked: false },
    { uid: "7f3a-sample-2@airbnb.com", start: "2027-01-10", end: "2027-01-11", blocked: true },
  ]);
});
test("rejects a page that is not a calendar", () => {
  assert.throws(() => parseIcal("<html>login</html>"));
});
test("only Airbnb https links are accepted", () => {
  assert.equal(isAirbnbUrl("https://www.airbnb.com/calendar/ical/1.ics?s=x"), true);
  assert.equal(isAirbnbUrl("https://www.airbnb.co.th/calendar/ical/1.ics?s=x"), true);
  assert.equal(isAirbnbUrl("http://www.airbnb.com/calendar/ical/1.ics"), false);
  assert.equal(isAirbnbUrl("https://airbnb.com.evil.example/cal.ics"), false);
  assert.equal(isAirbnbUrl("https://notairbnb.com/cal.ics"), false);
  assert.equal(isAirbnbUrl("https://127.0.0.1/cal.ics"), false);
});

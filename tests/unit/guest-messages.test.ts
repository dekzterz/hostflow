import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessage, fillCodes, suggestMessage, time12, type MsgInput } from "../../src/lib/guest-messages.ts";

const base: MsgInput = {
  guestName: "Eleonora Rossi", people: 2, peopleConfirmed: true, room: "103", streetLevel: true,
  checkIn: "2026-12-21", checkOut: "2026-12-22", checkInTime: "14:00", checkOutTime: "12:00", arrival: null,
  locker: { code: "B", hasPin: true }, bikes: [], today: "2026-12-21",
};

test("self check-in uses the booking's real data and never prints a code itself", () => {
  const m = buildMessage("self_checkin", base);
  assert.match(m.en, /Hello Eleonora,/);
  assert.match(m.en, /host you both from \*\*21–22 December\*\*/);
  assert.match(m.en, /2:00 PM onwards today/);
  assert.match(m.en, /Lock Box B — Code: \[\[LOCKER_CODE\]\]/);
  assert.match(m.en, /Room 103 is at street level/);
  assert.match(m.en, /12:00 PM on 22 December/);
  assert.match(m.th, /กล่องกุญแจ B/);
  assert.equal(m.missing.length, 0);
  assert.equal(m.attach.length, 1, "reminds the owner to attach the guide");
  assert.equal(fillCodes(m.en, { locker: "4821" }).includes("Code: 4821"), true);
});

test("no locker or no code: says what is missing and makes nothing up", () => {
  const m = buildMessage("self_checkin", { ...base, locker: null });
  assert.ok(m.missing.some((x) => x.en.includes("No locker")));
  assert.ok(!/\d{4}/.test(m.en.replace(/20\d\d/g, "")), "no invented code");
  const n = buildMessage("self_checkin", { ...base, locker: { code: "A", hasPin: false } });
  assert.match(n.en, /\[CODE NOT SET\]/);
});

test("confirmation: one guest says you, known arrival time is accepted, unknown is asked", () => {
  const a = buildMessage("confirm", { ...base, people: 1, arrival: "17:00", checkIn: "2026-12-26" });
  assert.match(a.en, /welcome you on \*\*26 December\*\*/);
  assert.match(a.en, /Arriving around \*\*5:00 PM\*\*/);
  const b = buildMessage("confirm", { ...base, arrival: null });
  assert.match(b.en, /what time you expect to arrive/);
});

test("bicycles: only the chosen ones, codes as tokens", () => {
  const id = "11111111-1111-1111-1111-111111111111";
  const m = buildMessage("bicycle", { ...base, bikes: [{ id, name: "Bike 3", parking: "Front gate", how_to: "Use the key.", hasCode: true, status: "available" }] });
  assert.match(m.en, /Bike 3\*\* — Lock code: \[\[BIKE_CODE:/);
  assert.match(m.en, /bicycle, free/);
  assert.equal(fillCodes(m.en, { bikes: { [id]: "123" } }).includes("Lock code: 123"), true);
  const none = buildMessage("bicycle", base);
  assert.ok(none.missing.some((x) => x.en.includes("No bicycles")));
});

test("helpers", () => {
  assert.equal(time12("14:00"), "2:00 PM");
  assert.equal(time12("12:00"), "12:00 PM");
  assert.equal(suggestMessage("confirmed", "2026-12-30", "2027-01-02", "2026-12-23"), "confirm");
  assert.equal(suggestMessage("confirmed", "2026-12-23", "2026-12-25", "2026-12-23"), "self_checkin");
  assert.equal(suggestMessage("checked_in", "2026-12-21", "2026-12-25", "2026-12-23"), "bicycle");
  assert.equal(suggestMessage("checked_in", "2026-12-21", "2026-12-23", "2026-12-23"), "checkout");
  assert.equal(suggestMessage("checked_out", "2026-12-21", "2026-12-23", "2026-12-24"), "thanks");
});

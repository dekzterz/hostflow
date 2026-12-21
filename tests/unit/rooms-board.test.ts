import { test } from "node:test";
import assert from "node:assert/strict";
import { boardRoom, countBy, floorOf, matches, type BoardInput } from "../../src/lib/rooms-board.ts";

// Mock rooms only (no real tenants): codes follow the building, names are made up.
const today = "2026-12-21";
const base = (x: Partial<BoardInput>): BoardInput => ({ id: x.code ?? "r", code: "201", floor: null, rental_mode: "monthly", status: "active", ...x });
const lease = { id: "L1", status: "active", tenant: "ผู้เช่าทดสอบ", end_date: null };

test("floor comes from the setting, else from the room number", () => {
  assert.equal(floorOf("101", null), 1);
  assert.equal(floorOf("1203", null), 12);
  assert.equal(floorOf("A", null), 1);
  assert.equal(floorOf("305", 2), 2);
});

test("storage room 106 is never vacant and never billed", () => {
  const r = boardRoom(base({ code: "106", rental_mode: "storage" }), today);
  assert.equal(r.kind, "storage");
  assert.equal(r.status, "store");
  assert.equal(matches(r, "vacant", ""), false);
});

test("monthly status priority: overdue > slip > due > meter > clear", () => {
  const meter = { required: true, state: "todo", units: null };
  assert.equal(boardRoom(base({ lease, owed: { sum: 3000, late: true }, slipsPending: 1, meter }), today).status, "overdue");
  assert.equal(boardRoom(base({ lease, owed: { sum: 3000, late: false }, slipsPending: 1, meter }), today).status, "review");
  assert.equal(boardRoom(base({ lease, owed: { sum: 3000, late: false }, meter }), today).status, "due");
  assert.equal(boardRoom(base({ lease, meter }), today).status, "nometer");
  assert.equal(boardRoom(base({ lease, meter: { required: true, state: "done", units: 120 } }), today).status, "clear");
  assert.equal(boardRoom(base({}), today).status, "vacant");
  assert.equal(boardRoom(base({ status: "inactive" }), today).status, "off");
});

test("Airbnb rooms show arrivals, stays and departures for today", () => {
  const s = (i: string, o: string, status = "confirmed") => ({ check_in_date: i, check_out_date: o, guests_count: 2, status });
  const d = (stays: BoardInput["stays"]) => boardRoom(base({ code: "101", rental_mode: "daily", stays }), today).status;
  assert.equal(d([s("2026-12-21", "2026-12-23")]), "arrive");
  assert.equal(d([s("2026-12-19", "2026-12-23")]), "inhouse");
  assert.equal(d([s("2026-12-19", "2026-12-21")]), "depart");
  assert.equal(d([s("2026-12-21", "2026-12-23", "cancelled")]), "free");
  assert.equal(d([]), "free");
});

test("lease ending within 60 days is flagged; search matches room or tenant", () => {
  const r = boardRoom(base({ lease: { ...lease, end_date: "2027-01-31" } }), today);
  assert.equal(r.endingSoon, true);
  assert.equal(boardRoom(base({ lease: { ...lease, end_date: "2027-06-30" } }), today).endingSoon, false);
  assert.equal(matches(r, "all", "201"), true);
  assert.equal(matches(r, "all", "ทดสอบ"), true);
  assert.equal(matches(r, "all", "999"), false);
});

test("filter counts add up per type", () => {
  const list = [
    boardRoom(base({ code: "101", rental_mode: "daily" }), today),
    boardRoom(base({ code: "106", rental_mode: "storage" }), today),
    boardRoom(base({ code: "201", lease }), today),
    boardRoom(base({ code: "202" }), today),
  ];
  const c = countBy(list);
  assert.equal(c.all, 4);
  assert.equal(c.daily, 1);
  assert.equal(c.storage, 1);
  assert.equal(c.vacant, 1);
  assert.equal(c.clear, 1);
});

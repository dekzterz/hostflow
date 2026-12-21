import { test } from "node:test";
import assert from "node:assert/strict";
import { boardState, daysUntil, type BoardInput } from "../../src/lib/board.ts";

const base: BoardInput = { active: true, lease: true, notice: false, bill: null, late: false, slip: false, meterTodo: false, money: true };

test("room board: one status per room, most urgent first", () => {
  assert.equal(boardState({ ...base, active: false }), "inactive");
  assert.equal(boardState({ ...base, lease: false }), "vacant");
  assert.equal(boardState({ ...base, bill: "issued", late: true, slip: true }), "late");
  assert.equal(boardState({ ...base, bill: "issued", slip: true }), "slip");
  assert.equal(boardState({ ...base, bill: "partial" }), "partial");
  assert.equal(boardState({ ...base, bill: "issued" }), "unpaid");
  assert.equal(boardState({ ...base, bill: "paid" }), "paid");
  assert.equal(boardState({ ...base, bill: "draft", meterTodo: true }), "meter");
  assert.equal(boardState({ ...base, bill: "draft" }), "draft");
  assert.equal(boardState({ ...base }), "nobill");
  assert.equal(boardState({ ...base, notice: true }), "notice");
});

test("room board: staff without money rights never see bill states", () => {
  const s = { ...base, money: false, bill: "issued", late: true, slip: true };
  assert.equal(boardState(s), "occupied");
  assert.equal(boardState({ ...s, meterTodo: true }), "meter");
});

test("days until a lease ends", () => {
  assert.equal(daysUntil("2026-12-21", "2026-12-31"), 10);
  assert.equal(daysUntil("2026-12-21", "2026-12-21"), 0);
  assert.equal(daysUntil("2026-12-21", "2026-12-14"), -7);
  assert.equal(daysUntil("2026-12-21", "2027-01-20"), 30);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { matchReadings, parseSheetJson, sheetPrompt, SHEET_SCHEMA } from "../../src/lib/meter-photo.ts";

const rooms = [
  { room_id: "a", code: "201", reading: null, replaced: false },
  { room_id: "b", code: "202", reading: 1500, replaced: false },
  { room_id: "c", code: "203", reading: null, replaced: true },
  { room_id: "d", code: "204", reading: null, replaced: false },
  { room_id: "e", code: "A1", reading: null, replaced: false },
];

test("photo numbers fill only rooms not saved yet", () => {
  const r = matchReadings([
    { room: "201", value: "1,234" }, { room: "202", value: "1600" }, { room: "203", value: "50" },
    { room: "999", value: "10" }, { room: "a1", value: "88.5" },
  ], rooms);
  assert.deepEqual(r.filled, [{ room_id: "a", code: "201", value: "1234" }, { room_id: "e", code: "A1", value: "88.5" }]);
  assert.deepEqual(r.skipped, ["202", "203"]); // saved or new meter: never overwritten
  assert.deepEqual(r.unknown, ["999"]);
  assert.deepEqual(r.unread, ["204"]); // missing from the photo
});

test("unclear or odd values are not filled", () => {
  const r = matchReadings([{ room: "201", value: "" }, { room: "204", value: "12a" }, { room: "A1", value: "0" }, { room: "201", value: "5" }], rooms);
  assert.equal(r.filled.length, 0);
  assert.deepEqual(r.unread.sort(), ["201", "204", "A1"]);
});

test("bad JSON gives an empty list instead of crashing", () => {
  assert.deepEqual(parseSheetJson("not json"), []);
  assert.deepEqual(parseSheetJson('{"x":1}'), []);
  assert.deepEqual(parseSheetJson('{"readings":[{"room":"201","value":"12"},null]}'), [{ room: "201", value: "12" }]);
});

test("only room codes go into the prompt and the schema is strict", () => {
  const p = sheetPrompt(["201", "202"]);
  assert.match(p, /201, 202/);
  assert.equal(SHEET_SCHEMA.additionalProperties, false);
  assert.equal(SHEET_SCHEMA.properties.readings.items.additionalProperties, false);
});

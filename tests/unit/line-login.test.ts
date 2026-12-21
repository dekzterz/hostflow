import { test } from "node:test";
import assert from "node:assert/strict";
import { safeNext } from "../../src/lib/line-login.ts";

test("after sign-in only same-site paths are followed", () => {
  assert.equal(safeNext("/"), "/");
  assert.equal(safeNext("/settings?line=linked"), "/settings?line=linked");
  assert.equal(safeNext("//evil.example"), "/");
  assert.equal(safeNext("/\\evil.example"), "/");
  assert.equal(safeNext("https://evil.example"), "/");
  assert.equal(safeNext(null, "/setup"), "/setup");
});

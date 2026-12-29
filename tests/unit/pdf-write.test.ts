import { test } from "node:test";
import assert from "node:assert/strict";
import { jpegPdf } from "../../src/lib/pdf-write.ts";

test("every page is one picture and the index points at the right places", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0x00, 0x80, 0xff, 0xd9]);
  const out = Buffer.from(jpegPdf([{ jpeg, width: 100, height: 200 }, { jpeg, width: 300, height: 200 }]));
  const s = out.toString("latin1");
  assert.ok(s.startsWith("%PDF-1.4") && s.endsWith("%%EOF\n"));
  assert.equal(s.match(/\/Type \/Page /g)?.length, 2);
  assert.ok(out.includes(Buffer.from(jpeg)));
  const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
  assert.equal(s.slice(xref, xref + 4), "xref");
  const at = [...s.slice(xref).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  assert.equal(at.length, 8);
  at.forEach((o, i) => assert.ok(s.slice(o).startsWith(`${i + 1} 0 obj`)));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTenantMessage, cleanTemplate, DEFAULT_BILL_MSG, unknownWords, BILL_MSG_KEYS } from "../../src/lib/bill-message.ts";

const m = { room: "102", monthTh: "มกราคม 2570", monthEn: "January 2027", balance: "3,664.00", dueTh: "5 ม.ค. 2570", dueEn: "5 Jan 2027", overdue: false };

test("standard text is the same as before templates existed", () => {
  assert.equal(buildTenantMessage(m, "th", null), "แจ้งบิลห้อง 102 เดือนมกราคม 2570\nยอดที่ต้องชำระ 3,664.00 บาท\nครบกำหนด 5 ม.ค. 2570\nโอนแล้วรบกวนส่งสลิปด้วย ขอบคุณ");
  assert.equal(buildTenantMessage({ ...m, overdue: true }, "th", "https://x/bill/a"), "แจ้งเตือน: บิลห้อง 102 เดือนมกราคม 2570 เลยกำหนดชำระแล้ว\nยอดที่ต้องชำระ 3,664.00 บาท\nครบกำหนด 5 ม.ค. 2570\nดูบิล สแกน QR พร้อมเพย์ และแนบสลิปได้ที่ https://x/bill/a\nโอนแล้วรบกวนส่งสลิปด้วย ขอบคุณ");
  assert.equal(buildTenantMessage(m, "en", null), "Room 102 bill for January 2027\nAmount to pay: 3,664.00 baht\nDue: 5 Jan 2027\nPlease send the slip after paying. Thank you.");
  assert.equal(buildTenantMessage({ ...m, overdue: true }, "en", null).split("\n")[0], "Reminder: room 102 bill for January 2027 is past due");
});

test("the owner's text is used, blank lines kept, Thai and English words both work", () => {
  const t = { bill_msg_th: "สวัสดีค่ะ ห้อง {ห้อง}\n\nยอด {amount} ภายใน {ครบกำหนด}" };
  assert.equal(buildTenantMessage(m, "th", null, t), "สวัสดีค่ะ ห้อง 102\n\nยอด 3,664.00 ภายใน 5 ม.ค. 2570");
  assert.match(buildTenantMessage({ ...m, overdue: true }, "th", null, t), /^แจ้งเตือน/, "overdue bills have their own text");
});

test("a bill link is never lost, and never leaves an empty line of text without one", () => {
  assert.equal(buildTenantMessage(m, "th", "https://x/b", { bill_msg_th: "ห้อง {ห้อง}" }), "ห้อง 102\nhttps://x/b");
  assert.equal(buildTenantMessage(m, "th", null, { bill_msg_th: "ห้อง {ห้อง}\nดูที่ {ลิงก์}\nขอบคุณ" }), "ห้อง 102\nขอบคุณ");
});

test("empty or unchanged text is stored as the standard text; typos are found", () => {
  for (const k of BILL_MSG_KEYS) {
    assert.equal(cleanTemplate(k, DEFAULT_BILL_MSG[k].replace(/\n/g, "\r\n")), null);
    assert.deepEqual(unknownWords(DEFAULT_BILL_MSG[k]), []);
  }
  assert.equal(cleanTemplate("bill_msg_th", "  \n"), null);
  assert.equal(cleanTemplate("bill_msg_th", "ก\r\nข"), "ก\nข");
  assert.deepEqual(unknownWords("{ห้อง} {ยอดเงิน}"), ["{ยอดเงิน}"]);
});

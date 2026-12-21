import { test } from "node:test";
import assert from "node:assert/strict";
import { crc16, maskPromptPayId, normalizePromptPayId, promptPayPayload } from "../../src/lib/promptpay.ts";

// Made-up numbers only (not a real account).
test("CRC16-CCITT check value", () => {
  assert.equal(crc16("123456789"), "29B1");
});

test("phone number without amount (reusable QR)", () => {
  assert.equal(promptPayPayload("081-234-5678"),
    "00020101021129370016A000000677010111011300668123456785802TH530376463045D82");
});

test("phone number with exact amount", () => {
  assert.equal(promptPayPayload("0812345678", 4.22),
    "00020101021229370016A000000677010111011300668123456785802TH530376454044.2263045D49");
});

test("13-digit id with amount keeps 2 decimals", () => {
  assert.equal(promptPayPayload("1234567890123", 150.5),
    "00020101021229370016A000000677010111021312345678901235802TH53037645406150.5063048FA1");
});

test("amount is the remaining balance rounded to satang", () => {
  const p = promptPayPayload("0812345678", 1234.565);
  assert.match(p, /54071234\.57/);
  assert.match(promptPayPayload("0812345678", 3500), /54073500\.00/);
});

test("zero or negative balance gives no amount, invalid ids are refused", () => {
  assert.doesNotMatch(promptPayPayload("0812345678", 0), /5407/);
  assert.throws(() => promptPayPayload("0212345678", 10));
  assert.throws(() => promptPayPayload("12345", 10));
  assert.equal(normalizePromptPayId("0212345678"), null);
  assert.equal(normalizePromptPayId("123456789012345"), "123456789012345");
  assert.equal(maskPromptPayId("0812345678"), "•••• 5678");
});

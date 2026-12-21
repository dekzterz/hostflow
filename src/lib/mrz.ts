// Reads the two machine-readable lines at the bottom of a passport photo page (ICAO 9303, "TD3": 2 x 44 characters).
// Pure functions, no network: the OCR runs on the guest's own phone and only the text reaches this parser.
// Every value comes back with whether its check digit matched, so the form can ask the guest to check it.

export type MrzField<T = string> = { value: T; ok: boolean };
export type MrzResult = {
  surname: string; given: string;              // names have no check digit: the guest must look at them
  passport_no: MrzField; nationality: MrzField; issuing_country: MrzField;
  birth_date: MrzField; expiry_date: MrzField;
  gender: MrzField<"M" | "F" | "X">;
  all_ok: boolean;                              // composite check digit of line 2
};

const W = [7, 3, 1];
const val = (c: string) => (c === "<" ? 0 : /\d/.test(c) ? Number(c) : /[A-Z]/.test(c) ? c.charCodeAt(0) - 55 : -1);
export function checkDigit(s: string): number {
  let sum = 0;
  for (let i = 0; i < s.length; i++) { const v = val(s[i]); if (v < 0) return -1; sum += v * W[i % 3]; }
  return sum % 10;
}
const okDigit = (s: string, d: string) => /\d/.test(d) && checkDigit(s) === Number(d);

// OCR often swaps look-alike letters and digits. Fix them only where the format says which one it must be.
const TO_DIGIT: Record<string, string> = { O: "0", Q: "0", D: "0", I: "1", L: "1", Z: "2", S: "5", G: "6", B: "8" };
const TO_ALPHA: Record<string, string> = { "0": "O", "1": "I", "2": "Z", "5": "S", "6": "G", "8": "B" };
const digits = (s: string) => s.replace(/[^0-9<]/g, (c) => TO_DIGIT[c] ?? c);
const alpha = (s: string) => s.replace(/[^A-Z<]/g, (c) => TO_ALPHA[c] ?? c);

// Germany is "D<<" in the MRZ; everything else is already ISO 3166-1 alpha-3.
const country = (s: string) => (s.replace(/<+$/, "") === "D" ? "DEU" : s.replace(/</g, ""));

function date(yymmdd: string, kind: "birth" | "expiry", today: Date): string {
  if (!/^\d{6}$/.test(yymmdd)) return "";
  const yy = Number(yymmdd.slice(0, 2)), mm = Number(yymmdd.slice(2, 4)), dd = Number(yymmdd.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return "";
  const cur = today.getUTCFullYear() % 100;
  const year = kind === "birth" ? (yy > cur ? 1900 + yy : 2000 + yy) : 2000 + yy;
  return `${year}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
}

/** Find the two MRZ lines in raw OCR text (spaces and noise allowed). */
export function findMrzLines(text: string): [string, string] | null {
  const lines = text.toUpperCase().split(/\r?\n/).map((l) => l.replace(/[^A-Z0-9<]/g, "")).filter((l) => l.length >= 30 && l.includes("<"));
  for (let i = lines.length - 2; i >= 0; i--) {
    if (lines[i].startsWith("P")) {
      const fit = (l: string) => (l.length >= 44 ? l.slice(0, 44) : l.padEnd(44, "<"));
      return [fit(lines[i]), fit(lines[i + 1])];
    }
  }
  return null;
}

/** Parse a TD3 passport MRZ. Returns null when it does not look like a passport. */
export function parseMrz(l1: string, l2: string, today = new Date()): MrzResult | null {
  if (l1.length !== 44 || l2.length !== 44 || l1[0] !== "P") return null;
  const issuing = alpha(l1.slice(2, 5));
  const names = alpha(l1.slice(5)).replace(/<+$/, "");
  const [sur, giv = ""] = names.split("<<");
  const pno = l2.slice(0, 9).replace(/O/g, "0"), pnoCd = digits(l2[9]);
  const nat = alpha(l2.slice(10, 13));
  const dob = digits(l2.slice(13, 19)), dobCd = digits(l2[19]);
  const sex = l2[20];
  const exp = digits(l2.slice(21, 27)), expCd = digits(l2[27]);
  const opt = l2.slice(28, 42), optCd = digits(l2[42]), allCd = digits(l2[43]);
  const composite = pno + pnoCd + dob + dobCd + exp + expCd + opt + optCd;
  const birth = date(dob, "birth", today), expiry = date(exp, "expiry", today);
  const r: MrzResult = {
    surname: sur.replace(/</g, " ").trim(), given: giv.replace(/</g, " ").replace(/\s+/g, " ").trim(),
    passport_no: { value: pno.replace(/</g, ""), ok: okDigit(pno, pnoCd) },
    nationality: { value: country(nat), ok: /^[A-Z]{3}$/.test(country(nat)) },
    issuing_country: { value: country(issuing), ok: /^[A-Z]{3}$/.test(country(issuing)) },
    birth_date: { value: birth, ok: !!birth && okDigit(dob, dobCd) },
    expiry_date: { value: expiry, ok: !!expiry && okDigit(exp, expCd) },
    gender: { value: sex === "M" ? "M" : sex === "F" ? "F" : "X", ok: sex === "M" || sex === "F" || sex === "<" },
    all_ok: okDigit(composite, allCd),
  };
  return r;
}

/** Split MRZ given names into first + middle for the TM.30 form. */
export function splitGiven(given: string): { first: string; middle: string } {
  const [first = "", ...rest] = given.split(" ").filter(Boolean);
  return { first, middle: rest.join(" ") };
}

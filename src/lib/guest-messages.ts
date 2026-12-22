/**
 * Guest messages built from the booking, in the property's own style (English first, then Thai).
 * No AI here: standard messages are filled from real booking data. Anything not known is reported in `missing`
 * and never made up. Codes are left as tokens ([[LOCKER_CODE]], [[BIKE_CODE:<id>]]) and only filled in on the
 * owner's screen after she reveals them, so codes never leave the system in a prompt.
 */

export type MsgKey = "confirm" | "ask_arrival" | "self_checkin" | "bicycle" | "checkout" | "thanks";

export type MsgBike = { id: string; name: string; parking: string | null; how_to: string | null; hasCode: boolean; status: string };
export type MsgInput = {
  guestName: string | null;
  people: number;
  peopleConfirmed: boolean;
  room: string;
  streetLevel: boolean;
  checkIn: string;           // YYYY-MM-DD
  checkOut: string;
  checkInTime: string;       // HH:MM, the standard time or the early time the owner allowed
  checkOutTime: string;
  arrival: string | null;    // HH:MM the guest told us
  locker: { code: string; hasPin: boolean } | null;
  bikes: MsgBike[];          // the bicycles chosen for this message
  today: string;             // YYYY-MM-DD, Bangkok
};
export type Msg = { en: string; th: string; missing: { th: string; en: string }[]; attach: { th: string; en: string }[] };

export const MSG_LIST: { key: MsgKey; th: string; en: string; stage: string }[] = [
  { key: "confirm", th: "ขอบคุณที่จอง / ยืนยันการจอง", en: "Booking confirmation", stage: "booked" },
  { key: "ask_arrival", th: "ถามเวลามาถึง", en: "Ask arrival time", stage: "before" },
  { key: "self_checkin", th: "วิธี Self Check-in", en: "Self check-in", stage: "arrival" },
  { key: "bicycle", th: "รายละเอียดจักรยาน", en: "Bicycles", stage: "stay" },
  { key: "checkout", th: "เตือนเวลาเช็กเอาต์", en: "Checkout reminder", stage: "checkout" },
  { key: "thanks", th: "ขอบคุณหลังเข้าพัก", en: "Thank you", stage: "after" },
];

const MONTH_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_TH = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
const ymd = (d: string) => d.split("-").map(Number) as [number, number, number];
export const dayEn = (d: string) => { const [, m, x] = ymd(d); return `${x} ${MONTH_EN[m - 1]}`; };
export const dayTh = (d: string) => { const [, m, x] = ymd(d); return `${x} ${MONTH_TH[m - 1]}`; };
function rangeEn(a: string, b: string) {
  const [, ma, da] = ymd(a); const [, mb, db] = ymd(b);
  return ma === mb ? `${da}–${db} ${MONTH_EN[mb - 1]}` : `${dayEn(a)} – ${dayEn(b)}`;
}
function rangeTh(a: string, b: string) {
  const [, ma, da] = ymd(a); const [, mb, db] = ymd(b);
  return ma === mb ? `${da}–${db} ${MONTH_TH[mb - 1]}` : `${dayTh(a)} – ${dayTh(b)}`;
}
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
/** "today" / "tomorrow" / "on 26 December", from the day the message is written. */
function whenEn(d: string, today: string) { return d === today ? "today" : d === addDays(today, 1) ? "tomorrow" : `on ${dayEn(d)}`; }
function whenTh(d: string, today: string) { return d === today ? "วันนี้" : d === addDays(today, 1) ? "พรุ่งนี้" : `วันที่ ${dayTh(d)}`; }

/** 14:00 -> "2:00 PM" */
export function time12(hm: string) {
  const [h, m] = hm.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
const timeTh = (hm: string) => `${hm.slice(0, 5).replace(":", ".")} น.`;
const firstName = (n: string | null) => (n ? n.trim().split(/\s+/)[0] : null);

export function buildMessage(key: MsgKey, x: MsgInput): Msg {
  const missing: Msg["missing"] = [];
  const attach: Msg["attach"] = [];
  const name = firstName(x.guestName);
  if (!name) missing.push({ th: "ยังไม่มีชื่อแขก (ใช้คำทักทายกลาง ๆ แทน)", en: "No guest name yet (a general greeting is used)" });
  const hi = name ? `Hello ${name}` : "Hello";
  const hiTh = name ? `สวัสดีค่ะ คุณ${name}` : "สวัสดีค่ะ";
  const both = x.people === 2 ? "you both" : x.people > 2 ? "you all" : "you";
  const bothTh = x.people >= 2 ? "ทุกท่าน" : "คุณ";
  if (!x.peopleConfirmed && (key === "self_checkin" || key === "confirm"))
    missing.push({ th: "จำนวนแขกยังไม่ยืนยัน (ข้อความใช้จำนวนที่บันทึกไว้)", en: "Guest count not confirmed (the saved number is used)" });
  const ciStd = x.checkInTime.slice(0, 5) === "14:00";

  switch (key) {
    case "confirm": {
      const arr = x.arrival ? ` Arriving around **${time12(x.arrival)}** is absolutely fine, so there's no need to rush.` : " Could you let us know roughly what time you expect to arrive?";
      const arrTh = x.arrival ? ` มาถึงประมาณ ${timeTh(x.arrival)} ได้เลยค่ะ ไม่ต้องรีบนะคะ` : " รบกวนแจ้งเวลาที่คาดว่าจะมาถึงด้วยนะคะ";
      return {
        missing, attach,
        en: `${hi}! 😊\n\nThank you so much for choosing Ban Rim Nam Apartment!\n\nWe're delighted to welcome ${both} on **${dayEn(x.checkIn)}**!${arr}\n\nCheck-in is available from **${time12(x.checkInTime)} onwards**. Our property offers self check-in, and we'll send you the key collection instructions closer to your arrival date.\n\n🚲 Complimentary bicycles are also available during your stay if you'd like to explore Ayutthaya!\n\nIf you have any questions or need recommendations for sightseeing, feel free to message us anytime.\n\nHave a safe journey, and we look forward to welcoming you! 🌿`,
        th: `${hiTh}\n\nขอบคุณมากที่เลือกบ้านริมน้ำอพาร์ทเม้นท์ค่ะ\n\nยินดีต้อนรับ${bothTh}ในวันที่ ${dayTh(x.checkIn)} ค่ะ${arrTh}\n\nเช็กอินได้ตั้งแต่ ${timeTh(x.checkInTime)} เป็นต้นไป ที่พักเป็นแบบเช็กอินด้วยตนเอง (Self Check-in) เราจะส่งวิธีรับกุญแจให้ใกล้วันเข้าพักค่ะ\n\nมีจักรยานให้ยืมฟรีตลอดการเข้าพัก หากอยากปั่นเที่ยวอยุธยาค่ะ\n\nหากมีคำถามหรืออยากได้คำแนะนำที่เที่ยว ทักมาได้ตลอดเลยนะคะ\n\nเดินทางปลอดภัยค่ะ แล้วพบกันนะคะ`,
      };
    }
    case "ask_arrival":
      return {
        missing, attach,
        en: `${hi}! 😊\n\nWe're looking forward to welcoming ${both} ${whenEn(x.checkIn, x.today)}. Could you let us know roughly what time you expect to arrive? Check-in is available from ${time12(x.checkInTime)}.\n\nThank you!`,
        th: `${hiTh}\n\nเรารอต้อนรับ${bothTh}${whenTh(x.checkIn, x.today)}ค่ะ รบกวนแจ้งเวลาที่คาดว่าจะมาถึงด้วยนะคะ เช็กอินได้ตั้งแต่ ${timeTh(x.checkInTime)} ค่ะ\n\nขอบคุณค่ะ`,
      };
    case "self_checkin": {
      if (!x.locker) missing.push({ th: "ยังไม่ได้เลือก Locker ให้การจองนี้", en: "No locker chosen for this booking" });
      else if (!x.locker.hasPin) missing.push({ th: `ยังไม่ได้ตั้งรหัส Locker ${x.locker.code}`, en: `Locker ${x.locker.code} has no code yet` });
      attach.push({ th: "แนบคู่มือเช็กอิน (รูปทางเข้า / Locker) ใน Airbnb ด้วย", en: "Attach the check-in guide (entrance / locker photos) in Airbnb" });
      const box = x.locker ? x.locker.code : "[LOCKER]";
      const code = x.locker?.hasPin ? "[[LOCKER_CODE]]" : "[CODE NOT SET]";
      const when = x.checkIn === x.today ? `${time12(x.checkInTime)} onwards today` : `${time12(x.checkInTime)} onwards ${whenEn(x.checkIn, x.today)}`;
      const whenT = `${whenTh(x.checkIn, x.today)} ตั้งแต่ ${timeTh(x.checkInTime)} เป็นต้นไป`;
      const street = x.streetLevel ? `\n\n🏠 Room ${x.room} is at street level, so there is no need to go upstairs.` : "";
      const streetTh = x.streetLevel ? `\n\nห้อง ${x.room} อยู่ชั้นล่างระดับถนน ไม่ต้องขึ้นบันไดค่ะ` : "";
      const early = ciStd ? "" : " (early check-in arranged for you)";
      const earlyTh = ciStd ? "" : " (ตามเวลาเช็กอินก่อนกำหนดที่ตกลงไว้)";
      return {
        missing, attach,
        en: `${hi},\n\nA warm welcome to Ban Rim Nam Apartment! 😊 We're delighted to host ${both} from **${rangeEn(x.checkIn, x.checkOut)}** and hope you have a comfortable and enjoyable stay in Ayutthaya.\n\n📍 Check-in is available from **${when}**${early}. Please follow the attached guide to enter the property.\n\n🔐 **Lock Box ${box} — Code: ${code}**\n\nInside, you'll find the entrance gate key, building access card, and **Room ${x.room} key**. Simply tap the access card at the glass entrance door to enter the building.${street}\n\n🚲 Complimentary bicycles are available during your stay. Just send us a message if you'd like to use them.\n\n🚪 Please check out by **${time12(x.checkOutTime)} on ${dayEn(x.checkOut)}** and return all keys and the access card to the **same Lock Box ${box}**. After closing it, kindly scramble the numbers.\n\nIf you need anything, please feel free to message us anytime. We're always happy to help.\n\nEnjoy your stay in Ayutthaya! 🌿\n\n**Ban Rim Nam Apartment**`,
        th: `${hiTh}\n\nยินดีต้อนรับสู่บ้านริมน้ำอพาร์ทเม้นท์ค่ะ เรายินดีที่ได้ต้อนรับ${bothTh}ช่วงวันที่ ${rangeTh(x.checkIn, x.checkOut)} ขอให้พักผ่อนอย่างสบายในอยุธยานะคะ\n\nเช็กอินได้${whenT}${earlyTh} กรุณาทำตามคู่มือที่แนบไว้เพื่อเข้าที่พักค่ะ\n\nกล่องกุญแจ ${box} — รหัส: ${code}\n\nในกล่องมีกุญแจประตูรั้ว บัตรเข้าอาคาร และกุญแจห้อง ${x.room} แตะบัตรที่ประตูกระจกทางเข้าเพื่อเข้าอาคารได้เลยค่ะ${streetTh}\n\nมีจักรยานให้ยืมฟรีตลอดการเข้าพัก ทักมาได้เลยถ้าต้องการใช้ค่ะ\n\nกรุณาเช็กเอาต์ภายใน ${timeTh(x.checkOutTime)} วันที่ ${dayTh(x.checkOut)} และคืนกุญแจทั้งหมดพร้อมบัตรเข้าอาคารไว้ในกล่องกุญแจ ${box} ใบเดิม ปิดแล้วรบกวนหมุนรหัสให้สลับด้วยนะคะ\n\nหากต้องการอะไรเพิ่มเติม ทักมาได้ตลอดเลยค่ะ\n\nขอให้สนุกกับการเที่ยวอยุธยานะคะ\n\nบ้านริมน้ำอพาร์ทเม้นท์`,
      };
    }
    case "bicycle": {
      const bikes = x.bikes;
      if (!bikes.length) missing.push({ th: `ยังไม่ได้กำหนดจักรยานให้ห้อง ${x.room} (ตั้งค่า › จักรยาน)`, en: `No bicycles set for room ${x.room} (Settings › Bicycles)` });
      for (const b of bikes) {
        if (!b.hasCode) missing.push({ th: `${b.name} ยังไม่ได้ตั้งรหัสล็อก`, en: `${b.name} has no lock code yet` });
        if (b.status !== "available") missing.push({ th: `${b.name} สถานะไม่พร้อมใช้`, en: `${b.name} is not available` });
      }
      const linesEn = bikes.map((b) => `🚲 **${b.name}** — Lock code: ${b.hasCode ? `[[BIKE_CODE:${b.id}]]` : "[CODE NOT SET]"}${b.parking ? `\n   Parked: ${b.parking}` : ""}`).join("\n");
      const linesTh = bikes.map((b) => `${b.name} — รหัสล็อก: ${b.hasCode ? `[[BIKE_CODE:${b.id}]]` : "[ยังไม่ได้ตั้งรหัส]"}${b.parking ? `\n   จอดที่: ${b.parking}` : ""}`).join("\n");
      const how = bikes.find((b) => b.how_to)?.how_to;
      if (bikes.length && !how) missing.push({ th: "ยังไม่มีวิธีใช้และวิธีคืนจักรยาน (ตั้งค่า › จักรยาน)", en: "No how-to / return note yet (Settings › Bicycles)" });
      const one = bikes.length === 1;
      return {
        missing, attach,
        en: `${hi}! 😊\n\nHere are the details for your complimentary bicycle${one ? "" : "s"}, free to use during your stay:\n\n${linesEn || "[BICYCLE]"}${how ? `\n\n${how}` : ""}\n\nPlease lock the bicycle${one ? "" : "s"} whenever you park, and return ${one ? "it" : "them"} to the same place before checkout. Enjoy exploring Ayutthaya! 🌿`,
        th: `${hiTh}\n\nรายละเอียดจักรยานที่ให้ยืมฟรีตลอดการเข้าพักค่ะ\n\n${linesTh || "[จักรยาน]"}${how ? `\n\n${how}` : ""}\n\nรบกวนล็อกจักรยานทุกครั้งที่จอด และนำมาคืนที่เดิมก่อนเช็กเอาต์นะคะ ขอให้สนุกกับการเที่ยวอยุธยาค่ะ`,
      };
    }
    case "checkout":
      return {
        missing, attach,
        en: `${hi}! 😊\n\nJust a friendly reminder that checkout is by **${time12(x.checkOutTime)} ${whenEn(x.checkOut, x.today)}**. Please return all keys and the access card to the same lock box${x.locker ? ` (${x.locker.code})` : ""} and scramble the numbers after closing it.\n\nThank you so much for staying with us. Have a safe journey! 🌿`,
        th: `${hiTh}\n\nขออนุญาตแจ้งเวลาเช็กเอาต์ภายใน ${timeTh(x.checkOutTime)} ${whenTh(x.checkOut, x.today)}นะคะ รบกวนคืนกุญแจทั้งหมดและบัตรเข้าอาคารไว้ในกล่องกุญแจใบเดิม${x.locker ? ` (${x.locker.code})` : ""} แล้วหมุนรหัสให้สลับด้วยค่ะ\n\nขอบคุณมากที่มาพักกับเรา เดินทางปลอดภัยนะคะ`,
      };
    case "thanks":
      return {
        missing, attach,
        en: `${hi}! 😊\n\nThank you so much for staying with us at Ban Rim Nam Apartment. We hope you enjoyed your time in Ayutthaya.\n\nWishing you a safe journey, and we'd love to welcome you back anytime! 🌿`,
        th: `${hiTh}\n\nขอบคุณมากที่มาพักกับบ้านริมน้ำอพาร์ทเม้นท์นะคะ หวังว่าจะมีความสุขกับการเที่ยวอยุธยาค่ะ\n\nขอให้เดินทางปลอดภัย และยินดีต้อนรับกลับมาอีกเสมอนะคะ`,
      };
  }
}

/** Fill revealed codes into a message. Unknown tokens stay visible so nothing silently disappears. */
export function fillCodes(text: string, codes: { locker?: string | null; bikes?: Record<string, string | null> }) {
  return text
    .replace(/\[\[LOCKER_CODE\]\]/g, (m) => codes.locker ?? m)
    .replace(/\[\[BIKE_CODE:([0-9a-f-]{36})\]\]/g, (m, id: string) => codes.bikes?.[id] ?? m);
}

/** Which message fits where the guest is now (booked, before arrival, arrival day, staying, checkout day, after). */
export function suggestMessage(status: string, checkIn: string, checkOut: string, today: string): MsgKey {
  if (status === "checked_out" || today > checkOut) return "thanks";
  if (today === checkOut) return "checkout";
  if (status === "checked_in" || (today > checkIn && today < checkOut)) return "bicycle";
  if (today === checkIn || today === addDays(checkIn, -1)) return "self_checkin";
  return "confirm";
}

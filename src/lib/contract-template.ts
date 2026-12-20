// Lease contract template, following the 15-clause contract Ban Rim Nam uses (Thai), with an English version
// in the same order. Values in {…} come from HostFlow; nothing is invented: a missing value prints a blank line.
import { bahtText } from "./money.ts";

export type ContractData = {
  lang: "th" | "en";
  renewal: boolean;
  room: string; floor: number | null;
  tenant: string; tenantAddress: string | null; coTenants: string[];
  landlord: string | null; landlordAddress: string | null; buildingName: string; buildingAddress: string | null; place: string | null;
  termMonths: number | null; start: string | null; end: string | null; rent: number; deposit: number | null; dueDay: number;
  waterMode: string; waterFlat: number | null; waterPerPerson: number | null; electric: number | null; common: number | null;
  utilityNoticeDay: number | null; noticeDays: number; earlyExitForfeit: boolean; signedOn: string | null;
};

const BLANK = "……………………";
const money = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
export const thaiDate = (d: string) => new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
export const enDate = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));

/** whole months between two dates (inclusive end), e.g. 1 Oct – 31 Dec = 3 */
export function monthsBetween(start: string | null, end: string | null) {
  if (!start || !end) return null;
  const a = new Date(`${start}T00:00:00Z`), b = new Date(`${end}T00:00:00Z`);
  b.setUTCDate(b.getUTCDate() + 1);
  const m = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  return b.getUTCDate() === a.getUTCDate() ? m : null;
}

export function contractClauses(d: ContractData): { title: string; body: string[] }[] {
  const months = d.termMonths ?? monthsBetween(d.start, d.end);
  const noticeMonths = d.noticeDays % 30 === 0 ? d.noticeDays / 30 : null;
  // an unconfirmed deposit prints as a blank, never as 0
  const dep = d.deposit === null ? `${BLANK} บาท` : `${money(d.deposit)} บาท (${bahtText(d.deposit)})`;
  const depEn = d.deposit === null ? `${BLANK} baht` : `${money(d.deposit)} baht`;
  if (d.lang === "th") {
    const water = d.waterMode === "per_person" ? `ค่าน้ำประปา คนละ ${d.waterPerPerson !== null ? `${money(d.waterPerPerson)} บาท (${bahtText(d.waterPerPerson)})` : BLANK} ต่อเดือน`
      : d.waterMode === "flat" ? `ค่าน้ำประปา เหมาจ่ายห้องละ ${d.waterFlat !== null ? `${money(d.waterFlat)} บาท (${bahtText(d.waterFlat)})` : BLANK} ต่อเดือน`
      : d.waterMode === "metered" ? "ค่าน้ำประปา ตามมาตรวัดที่ติดตั้งไว้" : "ไม่เรียกเก็บค่าน้ำประปา";
    return [
      { title: "ทรัพย์ที่เช่า", body: [`ผู้ให้เช่าตกลงให้เช่า และผู้เช่าตกลงเช่าห้องพักเลขที่ ${d.room} ชั้นที่ ${d.floor ?? BLANK} ชื่อ${d.buildingName} ตั้งอยู่ ณ ${d.buildingAddress ?? BLANK}`] },
      { title: "วัตถุประสงค์ของการเช่า", body: ["ผู้เช่าตกลงเช่าทรัพย์ตามข้อ 1. เพื่อวัตถุประสงค์ในการพักอาศัยเท่านั้น"] },
      { title: "อัตราค่าเช่าและระยะเวลาการเช่า", body: [
        `คู่สัญญาตกลงเช่าทรัพย์ตามข้อ 1. มีกำหนดเวลา ${months ?? BLANK} เดือน นับตั้งแต่วันที่ ${d.start ? thaiDate(d.start) : BLANK} ถึงวันที่ ${d.end ? thaiDate(d.end) : BLANK}`,
        `โดยจะชำระค่าเช่าล่วงหน้าเป็นรายเดือน เดือนละ ${money(d.rent)} บาท (${bahtText(d.rent)}) โดยค่าเช่าเดือนแรก ผู้เช่าได้ชำระให้แก่ผู้ให้เช่าในวันทำสัญญานี้ สำหรับค่าเช่าในเดือนต่อ ๆ ไป ผู้เช่าตกลงชำระให้แก่ผู้ให้เช่าภายในทุกวันที่ ${d.dueDay} ของทุกเดือน ณ ${d.place ?? d.buildingName}`,
        ...(d.common ? [`ค่าส่วนกลาง เดือนละ ${money(d.common)} บาท (${bahtText(d.common)})`] : []),
      ] },
      { title: "เงินประกันการเช่า", body: [d.renewal
        ? `เงินประกันการเช่าจำนวน ${dep} ที่ผู้เช่าได้วางไว้ตามสัญญาเดิม ให้ถือเป็นเงินประกันตามสัญญาฉบับนี้ต่อไป โดยมีเงื่อนไขการคืนและการหักเช่นเดิม`
        : `ในวันทำสัญญานี้ ผู้เช่าได้วางเงินประกันจำนวน ${dep} ให้แก่ผู้ให้เช่า เงินประกันดังกล่าว เมื่อสัญญาสิ้นสุดลงไม่ว่ากรณีใด ๆ หากผู้เช่าไม่ได้ติดค้างชำระค่าเช่า หรือก่อความเสียหายใด ๆ แก่ผู้ให้เช่า ผู้ให้เช่าคืนเงินจำนวนดังกล่าวให้แก่ผู้เช่า แต่หากผู้เช่ายังค้างชำระค่าเช่าหรือก่อความเสียหายใด ๆ ให้แก่ผู้ให้เช่า ผู้เช่ายินยอมให้ผู้ให้เช่านำค่าเช่าที่ค้างชำระหรือค่าเสียหายมาหักจากเงินประกันดังกล่าวได้ และหากเงินดังกล่าวไม่พอ ผู้เช่ายังจะต้องรับผิดชดใช้แก่ผู้ให้เช่าจนครบ`] },
      { title: "ระเบียบอพาร์ทเมนท์", body: ["ผู้เช่าจะต้องปฏิบัติตามระเบียบหอพักที่ผู้ให้เช่าได้กำหนดไว้ หรือจะได้กำหนดไว้เป็นคราว ๆ เพื่อความเรียบร้อย และปลอดภัยของผู้เช่าทุกคน และให้ถือว่าระเบียบดังกล่าวเป็นส่วนหนึ่งของสัญญาเช่านี้ด้วย"] },
      { title: "ค่าน้ำประปา ค่ากระแสไฟฟ้า", body: [
        d.waterMode === "metered"
          ? "ผู้เช่าจะต้องชำระค่าน้ำประปาและค่ากระแสไฟฟ้าให้แก่ผู้ให้เช่าตามจำนวนที่ใช้ในแต่ละเดือนตามมาตรวัดที่ได้ติดตั้งไว้ โดยมีอัตราดังนี้"
          // water is per person / flat / not charged: only electricity goes by the meter
          : "ผู้เช่าจะต้องชำระค่าน้ำประปาและค่ากระแสไฟฟ้าให้แก่ผู้ให้เช่าเป็นรายเดือน โดยค่ากระแสไฟฟ้าคิดตามจำนวนหน่วยที่ใช้ตามมาตรวัดที่ได้ติดตั้งไว้ โดยมีอัตราดังนี้",
        `(1) ${water}`,
        `(2) ค่ากระแสไฟฟ้า หน่วยละ ${d.electric !== null ? `${money(d.electric)} บาท (${bahtText(d.electric)})` : BLANK}`,
        `ค่าน้ำประปาและค่ากระแสไฟฟ้านี้ ผู้ให้เช่าจะแจ้งให้ผู้เช่าทราบภายในทุกวันที่ ${d.utilityNoticeDay ?? BLANK} ของทุกเดือน และให้ผู้เช่าชำระเงินดังกล่าวพร้อมกับชำระเงินค่าเช่าล่วงหน้าในแต่ละเดือน`,
        "อนึ่ง อัตราค่าน้ำประปาและค่ากระแสไฟฟ้านี้อาจขึ้นลงได้ตามส่วนการขึ้นลงของอัตราค่าน้ำประปาของการประปาส่วนภูมิภาค และค่ากระแสไฟฟ้าของการไฟฟ้าส่วนภูมิภาค",
      ] },
      { title: "การพักอาศัย", body: [`การเช่าห้องพักตามข้อ 1. ก็เพื่อวัตถุประสงค์เฉพาะให้ผู้เช่าพักอาศัยเท่านั้น ผู้เช่าจะนำบุคคลอื่นเข้ามาพักอาศัยไม่ได้ เว้นแต่จะได้รับความยินยอมจากผู้ดูแลอพาร์ทเมนท์ก่อน${d.coTenants.length ? ` (ผู้พักร่วมที่ได้รับความยินยอม: ${d.coTenants.join(", ")})` : ""}`] },
      { title: "การทำครัว ปรุงอาหาร", body: ["ห้ามมิให้ผู้เช่าทำครัว หรือปรุงอาหารในห้องพัก"] },
      { title: "สิ่งอำนวยความสะดวกในอพาร์ทเมนท์", body: ["สิ่งอำนวยความสะดวกต่าง ๆ ในอพาร์ทเมนท์ ซึ่งผู้ให้เช่าจัดบริการไว้ให้เป็นส่วนรวม ผู้เช่าจะต้องใช้ร่วมกับบุคคลอื่น และจะต้องใช้ด้วยความระมัดระวังเยี่ยงวิญญูชนจะพึงใช้ทรัพย์ของตน หากผู้เช่าทำให้ทรัพย์สินเสียหาย ไม่ว่าจะโดยจงใจหรือประมาทเลินเล่อก็ตาม ผู้เช่าจะต้องรับผิดในความเสียหายนั้นจนเต็มจำนวน"] },
      { title: "การปฏิบัติตัวของผู้เช่า", body: ["ผู้เช่าต้องปฏิบัติตนให้อยู่ในฐานะผู้เช่าที่ดี หากผู้เช่าได้กระทำการใด ๆ อันก่อให้เกิดความเสียหายต่อผู้เช่าคนอื่น หรือต่อผู้ให้เช่า หรือในกรณีที่ผู้เช่าคนอื่นหรือผู้ให้เช่าไม่สามารถอยู่ร่วมกับผู้เช่าได้โดยปกติสุข ผู้ให้เช่ามีสิทธิบอกเลิกสัญญาเช่าได้ทันที และผู้เช่าต้องชำระค่าเสียหายที่เกิดขึ้นทั้งหมด โดยสละสิทธิเรียกร้องใด ๆ จากผู้ให้เช่า"] },
      { title: "การละทิ้งห้องพัก", body: ["ในกรณีที่ผู้เช่าจะไม่อยู่ห้องพักเป็นเวลาเกินกว่า 7 วัน ผู้เช่าต้องมีหนังสือแจ้งให้ผู้ดูแลอพาร์ทเมนท์ทราบล่วงหน้าไม่น้อยกว่า 3 วัน หากผู้เช่าไม่มีหนังสือแจ้งดังกล่าวและสัญญานี้ได้สิ้นสุดลงในระหว่างระยะเวลาที่ผู้เช่าไม่อยู่นั้น ผู้เช่าขอแสดงเจตนายินยอมให้ผู้ให้เช่าขนย้ายทรัพย์สินทั้งหมดของผู้เช่าออกจากห้องพักได้ เพื่อผู้ให้เช่าจะได้นำห้องพักไปให้บุคคลอื่นเช่าต่อไป เว้นแต่ผู้เช่าจะได้แสดงความจำนงที่จะเช่าอยู่ต่อไป และชำระเงินค่าเช่าให้ผู้ให้เช่าก่อนที่สัญญานี้จะสิ้นสุดลง"] },
      { title: "การตรวจตราทรัพย์ที่เช่า", body: ["ผู้เช่ายินยอมให้ผู้ให้เช่า หรือตัวแทนของผู้ให้เช่าตรวจตราห้องพักได้ตลอดเวลา"] },
      { title: "การเลิกสัญญาเช่าโดยผู้เช่า", body: [`${d.earlyExitForfeit ? "ในกรณีที่ผู้เช่าประสงค์จะเลิกสัญญาเช่าก่อนครบกำหนดระยะเวลาการเช่าตามข้อ 3. ผู้เช่าจะไม่ได้รับเงินประกันคืน และ" : ""}หากผู้เช่าประสงค์จะเลิกสัญญาเช่าหลังครบกำหนดระยะเวลาการเช่าตามข้อ 3. ผู้เช่าจะต้องมีคำบอกกล่าวเป็นหนังสือไปยังผู้ให้เช่าทราบไม่น้อยกว่า ${noticeMonths ? `${noticeMonths} เดือน` : `${d.noticeDays} วัน`} มิฉะนั้นผู้เช่าจะไม่ได้รับเงินประกันคืน`] },
      { title: "การผิดสัญญา", body: ["ในกรณีที่ผู้เช่าผิดสัญญาเช่าไม่ว่าข้อหนึ่งข้อใดหรือหลายข้อรวมกัน ผู้ให้เช่ามีสิทธิที่จะบอกกล่าวให้ผู้เช่าปฏิบัติให้ถูกต้องตามสัญญา หรือเรียกค่าเสียหาย หรือเลิกสัญญาโดยให้สัญญาสิ้นสุดลงโดยมิต้องบอกกล่าวก่อน หรือจะใช้สิทธิ์ดังกล่าวรวมกันก็ได้"] },
      { title: "กรณีเลิกสัญญา", body: ["เมื่อสัญญาสิ้นสุดลงไม่ว่าจะด้วยเหตุครบกำหนดระยะเวลาการเช่า หรือด้วยเหตุประการหนึ่งประการใดก็ตาม ผู้เช่ายินยอมให้ผู้ให้เช่ามีสิทธิที่จะกลับเข้าครอบครองทรัพย์ที่เช่าได้ทันที และขนย้ายทรัพย์สินของผู้เช่าออกจากทรัพย์ที่เช่า โดยผู้เช่าจะต้องเป็นผู้ออกค่าใช้จ่ายในการขนย้ายทรัพย์สินและเก็บรักษาทรัพย์สินนั้น"] },
    ];
  }
  const water = d.waterMode === "per_person" ? `Water supply: ${d.waterPerPerson !== null ? `${money(d.waterPerPerson)} baht` : BLANK} per person per month`
    : d.waterMode === "flat" ? `Water supply: ${d.waterFlat !== null ? `${money(d.waterFlat)} baht` : BLANK} per room per month`
    : d.waterMode === "metered" ? "Water supply: by the installed meter" : "Water supply: not charged";
  return [
    { title: "Premises", body: [`The Landlord agrees to let and the Tenant agrees to rent Room No. ${d.room}, floor ${d.floor ?? BLANK}, ${d.buildingName}, located at ${d.buildingAddress ?? BLANK}.`] },
    { title: "Use", body: ["The room shall be used as a residence only."] },
    { title: "Term and rent", body: [
      `This agreement runs for ${months ?? BLANK} months, from ${d.start ? enDate(d.start) : BLANK} to ${d.end ? enDate(d.end) : BLANK}.`,
      `The Tenant agrees to pay rent of ${money(d.rent)} baht per month in advance. The first month's rent is paid on signing; later months are due by day ${d.dueDay} of each month at ${d.place ?? d.buildingName}.`,
      ...(d.common ? [`Common fee: ${money(d.common)} baht per month.`] : []),
    ] },
    { title: "Security deposit", body: [d.renewal
      ? `The security deposit of ${depEn} paid under the previous agreement continues to apply to this agreement on the same terms.`
      : `On signing, the Tenant pays a security deposit of ${depEn}. It is returned when the agreement ends if no rent is owed and no damage was caused; otherwise the Landlord may deduct unpaid rent or damage from it, and the Tenant remains liable for any shortfall.`] },
    { title: "House rules", body: ["The Tenant shall follow the house rules set by the Landlord from time to time; they form part of this agreement."] },
    { title: "Water and electricity", body: [
      d.waterMode === "metered" ? "The Tenant pays for water and electricity used each month, by the installed meters, as follows:"
        : "The Tenant pays for water and electricity each month as follows (electricity by the installed meter):",
      `(1) ${water}`, `(2) Electricity: ${d.electric !== null ? `${money(d.electric)} baht` : BLANK} per unit`,
      `The Landlord notifies the charges by day ${d.utilityNoticeDay ?? BLANK} of each month; they are paid together with the next month's rent. Rates may change with the Provincial Waterworks and Provincial Electricity Authority rates.`,
    ] },
    { title: "Occupancy", body: [`Only the Tenant may live in the room unless the manager agrees in advance.${d.coTenants.length ? ` (Agreed co-tenants: ${d.coTenants.join(", ")})` : ""}`] },
    { title: "Cooking", body: ["No cooking in the room."] },
    { title: "Shared facilities", body: ["Shared facilities are used together with others and with reasonable care. The Tenant pays in full for any damage caused, whether intentional or careless."] },
    { title: "Conduct", body: ["The Tenant shall behave as a good tenant. If the Tenant causes damage or nuisance to others, the Landlord may end this agreement at once and the Tenant pays all damage."] },
    { title: "Absence", body: ["If the Tenant will be away for more than 7 days, the manager must be told in writing at least 3 days before. If the agreement ends during an unannounced absence, the Landlord may remove the Tenant's belongings and let the room to someone else, unless the Tenant has asked to stay on and paid the rent before the end."] },
    { title: "Inspection", body: ["The Tenant allows the Landlord or the Landlord's agent to inspect the room at any time."] },
    { title: "Ending by the Tenant", body: [`${d.earlyExitForfeit ? "If the Tenant ends the agreement before the term in clause 3, the deposit is not returned. " : ""}After the term, the Tenant must give at least ${d.noticeDays} days' written notice, otherwise the deposit is not returned.`] },
    { title: "Breach", body: ["If the Tenant breaks any term, the Landlord may require it to be put right, claim damages, or end the agreement without notice, or any of these together."] },
    { title: "After the agreement ends", body: ["When the agreement ends for any reason, the Landlord may take back the room at once and remove the Tenant's belongings at the Tenant's cost."] },
  ];
}

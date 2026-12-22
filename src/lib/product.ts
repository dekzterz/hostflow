/**
 * Global product configuration for HostFlow itself (not for a property).
 * Property names, logos and the details printed on invoices and receipts come from each property's settings.
 * Change the copyright text here only; every page that shows it reads it from this file.
 */
export const PRODUCT = {
  name: "บ้านริมน้ำอพาร์ทเม้นท์",
  tagline: "ระบบจัดการห้องพักรายวันและรายเดือน",
  // The owner's exact wording (23 Dec 2569). Shown once, at the bottom of each page.
  copyright: {
    th: ["© 2026 บ้านริมน้ำอพาร์ทเม้นท์ | ออกแบบและพัฒนาระบบโดย นางสาวพิชชาภา ปั้นตระกูล — สงวนลิขสิทธิ์"],
    en: ["© 2026 บ้านริมน้ำอพาร์ทเม้นท์ | ออกแบบและพัฒนาระบบโดย นางสาวพิชชาภา ปั้นตระกูล — สงวนลิขสิทธิ์"],
  },
} as const;

/**
 * This installation serves one property only (single-property mode, enforced in the database too).
 * Its names appear on the sign-in page, the menu and the browser tab.
 */
export const SITE = {
  th: "บ้านริมน้ำอพาร์ทเม้นท์",
  en: "Baan Rim Nam Apartment",
  tagline: { th: "ระบบจัดการห้องพักรายวันและรายเดือน", en: "Daily and monthly room management" },
} as const;

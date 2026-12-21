/**
 * Global product configuration for HostFlow itself (not for a property).
 * Property names, logos and the details printed on invoices and receipts come from each property's settings.
 * Change the copyright text here only; every page that shows it reads it from this file.
 */
export const PRODUCT = {
  name: "HostFlow",
  tagline: "Smart Property Management",
  copyright: {
    th: ["© 2026 HostFlow — Ban Rim Nam Apartment", "พัฒนาโดย นางสาวพิชชาภา ปั้นตระกูล", "สงวนลิขสิทธิ์"],
    en: ["© 2026 HostFlow — Ban Rim Nam Apartment", "Developed by Pitchapa Puntragul", "All rights reserved"],
  },
} as const;

/**
 * This installation serves one property only (single-property mode, enforced in the database too).
 * Its names appear on the sign-in page, the menu and the browser tab.
 */
export const SITE = {
  th: "บ้านริมน้ำอพาร์ทเม้นท์",
  en: "Ban Rim Nam Apartment",
  tagline: { th: "ระบบบริหารจัดการที่พักและบริการผู้เข้าพัก", en: "Property management and guest services" },
} as const;

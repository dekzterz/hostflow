/**
 * HostFlow product branding (shared by every property).
 * Property branding (logo, cover, name) comes from each property's own settings, never from here.
 */
export function BrandMark({ className = "size-10" }: { className?: string }) {
  // House roof in one line, two river waves and a small gold porch light. Original HostFlow mark (Deep Riverside Blue).
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden focusable="false">
      {/* Two flat layers instead of a gradient: no element id, so a hidden copy can never blank a visible one. */}
      <rect width="48" height="48" rx="13" fill="#123D68" />
      <path d="M48 13v22a13 13 0 0 1-13 13H13L48 13z" fill="#1677D2" opacity=".85" />
      <path d="M11 24 24 13l13 11" stroke="#fff" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M15.5 22.5V29M32.5 22.5V29" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      <circle cx="24" cy="22" r="2.2" fill="#D4B477" />
      <path d="M9 33.5c3 0 3-2 6-2s3 2 6 2 3-2 6-2 3 2 6 2 3-2 6-2" stroke="#38BDF8" strokeWidth="2.6" fill="none" strokeLinecap="round" />
      <path d="M13 38.5c2.6 0 2.6-1.6 5.5-1.6s2.8 1.6 5.5 1.6 2.6-1.6 5.5-1.6 2.8 1.6 5.5 1.6" stroke="#9FDCFB" strokeWidth="2.2" fill="none" strokeLinecap="round" />
    </svg>
  );
}

/** Unused since 23 Dec 2569 (the property logo is used everywhere). */
export function BrandName({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <BrandMark className="size-10" />
      <span className="flex flex-col leading-tight">
        <span className="text-xl font-semibold tracking-tight">บ้านริมน้ำอพาร์ทเม้นท์</span>
        <span className="text-xs font-normal opacity-75">Baan Rim Nam Apartment</span>
      </span>
    </span>
  );
}

/** Original drawn illustration of a riverside house. It is labelled as a drawing so nobody mistakes it for a photo. */
export function RiversideScene({ label, id, className = "" }: { label: string; id: string; className?: string }) {
  // Gradient ids must be unique on the page: a hidden copy would otherwise blank the visible one.
  return (
    <svg viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice" role="img" aria-label={label} className={className}>
      <defs>
        <linearGradient id={`${id}-sky`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#D6E9FB" /><stop offset="1" stopColor="#EAF5FF" /></linearGradient>
        <linearGradient id={`${id}-river`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#A7D2E6" /><stop offset="1" stopColor="#1677D2" /></linearGradient>
      </defs>
      <rect width="800" height="520" fill={`url(#${id}-sky)`} />
      <circle cx="600" cy="140" r="54" fill="#FBE3B0" /><circle cx="600" cy="140" r="88" fill="#FBE3B0" opacity=".25" />
      <path d="M0 300 C120 260 240 290 360 272 S600 245 800 282 V360 H0z" fill="#B7CCC3" />
      <path d="M0 335 C160 312 300 338 460 322 S700 305 800 326 V380 H0z" fill="#9DB8AD" />
      <rect x="0" y="360" width="800" height="160" fill={`url(#${id}-river)`} />
      <g transform="translate(270 196)">
        <path d="M-10 70 110 10l120 60" fill="#123D68" />
        <rect x="10" y="66" width="200" height="92" fill="#FFFFFF" />
        <rect x="36" y="88" width="36" height="34" rx="3" fill="#A7D2E6" />
        <rect x="148" y="88" width="36" height="34" rx="3" fill="#A7D2E6" />
        <rect x="92" y="102" width="36" height="56" rx="3" fill="#C9B79C" />
        <rect x="-10" y="156" width="240" height="9" fill="#C9B79C" />
        <path d="M10 165v30M110 165v30M210 165v30" stroke="#6B5544" strokeWidth="6" />
      </g>
      <g fill="#9DB8AD"><circle cx="130" cy="262" r="60" /><circle cx="186" cy="288" r="42" /><circle cx="660" cy="276" r="50" /><circle cx="712" cy="300" r="36" /></g>
      <path d="M130 310v56M668 320v44" stroke="#6B5544" strokeWidth="8" />
      <path d="M80 410h140M300 440h200M560 405h150M150 480h120M480 495h160" stroke="#fff" strokeOpacity=".55" strokeWidth="4" strokeLinecap="round" />
    </svg>
  );
}

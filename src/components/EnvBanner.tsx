import { appEnv } from "@/lib/env";

/** Always visible in the Development/Demo environment so sample data is never mistaken for real data. */
export function EnvBanner({ lang }: { lang: "th" | "en" }) {
  if (appEnv !== "demo") return null;
  return (
    <div role="status" className="print:hidden bg-warn-bg px-4 py-1.5 text-center text-xs font-medium text-warn">
      {lang === "en"
        ? "DEMO / DEVELOPMENT — sample data only, not the real property"
        : "โหมดทดลอง (Demo) — ข้อมูลในนี้เป็นข้อมูลจำลอง ไม่ใช่ข้อมูลจริง"}
    </div>
  );
}

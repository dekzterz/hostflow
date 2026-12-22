import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { Inter, Noto_Sans_Thai } from "next/font/google";
import { EnvBanner } from "@/components/EnvBanner";
import { getLang } from "@/lib/i18n";
import "./globals.css";

// Inter for Latin letters and numbers, Noto Sans Thai for Thai (both free, self-hosted by Next.js).
const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
const thai = Noto_Sans_Thai({ variable: "--font-thai", subsets: ["thai"], weight: ["400", "500", "600", "700"] });

export const metadata: Metadata = {
  title: "บ้านริมน้ำอพาร์ทเม้นท์ | Baan Rim Nam Apartment",
  description: "บ้านริมน้ำอพาร์ทเม้นท์ · ระบบจัดการห้องพักรายวันและรายเดือน",
  appleWebApp: { capable: true, title: "บ้านริมน้ำ", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7fafc" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1a2b" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const lang = await getLang();
  const store = await cookies();
  const theme = store.get("hf-theme")?.value;
  const fs = store.get("hf-fs")?.value;
  const accent = store.get("hf-accent")?.value;
  return (
    <html
      lang={lang}
      data-theme={theme === "light" || theme === "dark" ? theme : undefined}
      data-fs={fs === "sm" || fs === "lg" || fs === "xl" || fs === "xxl" ? fs : undefined}
      data-accent={accent && ["emerald", "champagne", "sky", "amber", "violet", "rose"].includes(accent) ? accent : undefined}
      className={`${inter.variable} ${thai.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <EnvBanner lang={lang} />
        {children}
      </body>
    </html>
  );
}

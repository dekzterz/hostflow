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
  title: "HostFlow",
  description: "HostFlow – property management for small stays",
  appleWebApp: { capable: true, title: "HostFlow", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f7f9" },
    { media: "(prefers-color-scheme: dark)", color: "#0f141a" },
  ],
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const lang = await getLang();
  const theme = (await cookies()).get("hf-theme")?.value;
  return (
    <html
      lang={lang}
      data-theme={theme === "light" || theme === "dark" ? theme : undefined}
      className={`${inter.variable} ${thai.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <EnvBanner lang={lang} />
        {children}
      </body>
    </html>
  );
}

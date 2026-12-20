import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { IBM_Plex_Sans_Thai } from "next/font/google";
import { EnvBanner } from "@/components/EnvBanner";
import { getLang } from "@/lib/i18n";
import "./globals.css";

const plex = IBM_Plex_Sans_Thai({
  variable: "--font-plex",
  subsets: ["thai", "latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "HostFlow",
  description: "HostFlow – property management for Ban Rim Nam Apartment",
  appleWebApp: { capable: true, title: "HostFlow", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f8fd" },
    { media: "(prefers-color-scheme: dark)", color: "#121921" },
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
      className={`${plex.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col">
        <EnvBanner lang={lang} />
        {children}
      </body>
    </html>
  );
}

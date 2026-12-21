import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "บ้านริมน้ำอพาร์ทเม้นท์",
    short_name: "บ้านริมน้ำ",
    description: "Ban Rim Nam Apartment · ระบบบริหารจัดการที่พัก (HostFlow)",
    start_url: "/",
    display: "standalone",
    background_color: "#eaf5ff",
    theme_color: "#123d68",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}

import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "บ้านริมน้ำอพาร์ทเม้นท์",
    short_name: "บ้านริมน้ำ",
    description: "Baan Rim Nam Apartment · ระบบจัดการห้องพักรายวันและรายเดือน",
    start_url: "/",
    display: "standalone",
    background_color: "#f7fafc",
    theme_color: "#102a43",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}

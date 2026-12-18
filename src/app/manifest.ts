import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "HostFlow",
    short_name: "HostFlow",
    description: "Ban Rim Nam Apartment – daily operations",
    start_url: "/",
    display: "standalone",
    background_color: "#f6f1e7",
    theme_color: "#5f7d67",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}

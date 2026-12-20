import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "HostFlow",
    short_name: "HostFlow",
    description: "Ban Rim Nam Apartment – daily operations",
    start_url: "/",
    display: "standalone",
    background_color: "#f3f8fd",
    theme_color: "#36699a",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}

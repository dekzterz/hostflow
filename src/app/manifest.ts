import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "HostFlow",
    short_name: "HostFlow",
    description: "HostFlow – property management for small stays",
    start_url: "/",
    display: "standalone",
    background_color: "#f5f7f9",
    theme_color: "#176b91",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}

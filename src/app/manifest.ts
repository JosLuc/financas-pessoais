import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Finanças pessoais",
    short_name: "Finanças",
    start_url: "/",
    display: "standalone",
    background_color: "#0c0c0d",
    theme_color: "#059669",
    lang: "pt-BR",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}

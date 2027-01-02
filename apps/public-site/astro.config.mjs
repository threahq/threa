import { defineConfig } from "astro/config"
import sitemap from "@astrojs/sitemap"

export default defineConfig({
  site: "https://threa.io",
  compressHTML: true,
  devToolbar: { enabled: false },
  integrations: [sitemap()],
  vite: { build: { cssTarget: ["chrome87", "edge88", "firefox78", "safari14"] } },
})

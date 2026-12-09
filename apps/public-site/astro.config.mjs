import { defineConfig } from "astro/config"
import sitemap from "@astrojs/sitemap"

export default defineConfig({
  site: "https://threa.io",
  devToolbar: { enabled: false },
  integrations: [sitemap()],
})

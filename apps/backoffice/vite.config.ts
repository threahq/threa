/// <reference types="vitest" />
import { defineConfig } from "vite"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import path from "path"

const proxyPort = process.env.VITE_API_PROXY_PORT || "3005"
const backofficePort = parseInt(process.env.VITE_PORT || "3004", 10)
const proxyTarget = `http://localhost:${proxyPort}`

export default defineConfig({
  plugins: [tailwindcss(), react()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
  server: {
    host: "0.0.0.0",
    port: backofficePort,
    proxy: {
      "/api": {
        target: proxyTarget,
        changeOrigin: true,
      },
      "/test-auth-login": {
        target: proxyTarget,
        changeOrigin: true,
      },
    },
    watch: {
      usePolling: true,
      interval: 100,
    },
  },
})

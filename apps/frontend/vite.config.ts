/// <reference types="vitest" />
import { defineConfig, type Plugin } from "vite"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { VitePWA } from "vite-plugin-pwa"
import { execSync } from "child_process"
import { createHash } from "node:crypto"
import type { Server } from "node:http"
import { readdir, readFile, stat } from "node:fs/promises"
import path from "path"
import { postHogSourceMapPlugins } from "./scripts/posthog-source-maps"
import { emojiSheetsPlugin } from "./scripts/emoji-sheets/vite-plugin"

const backendPort = process.env.VITE_BACKEND_PORT || "3001"
const socketPort = process.env.VITE_SOCKET_PORT || "3002"
const frontendPort = parseInt(process.env.VITE_PORT?.trim() || "3000", 10)
const backendTarget = `http://localhost:${backendPort}`
const socketTarget = `http://localhost:${socketPort}`
const allowedHosts = (process.env.VITE_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean)

const isE2ETest = !!process.env.VITE_BACKEND_PORT

const buildTimestamp = new Date().toISOString()
let buildVersion: string
try {
  buildVersion = execSync("git rev-parse --short HEAD", { encoding: "utf-8" }).trim()
} catch {
  buildVersion = `build-${Date.parse(buildTimestamp)}`
}

const buildId = `${buildVersion}@${buildTimestamp}`

const MARKDOWN_HTML_PACKAGES = [
  "parse5",
  "hast-util-raw",
  "hast-util-from-parse5",
  "hast-util-to-parse5",
  "hast-util-sanitize",
  "rehype-raw",
  "rehype-sanitize",
]

const REACT_PACKAGES = ["react", "react-dom", "scheduler"]

const PRECACHE_FILE_LIMIT_BYTES = 5 * 1024 * 1024
const PRECACHE_EXTENSIONS = ["js", "mjs", "css", "html", "ico", "png", "svg", "woff", "woff2", "wasm", "webp"]
const PRECACHE_IGNORED_FILE = "recover.html"
const PRECACHE_IGNORED_ASSETS = ["assets/sqlite3-worker1-*", "assets/sqlite3-opfs-async-proxy-*"]
const POSTHOG_CHUNK_ID_RESERVE_BYTES = 1024

let buildOutputDir: string

function katexWoff2OnlyPlugin(): Plugin {
  return {
    name: "katex-woff2-only",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("/katex/") || !id.includes(".css")) return null
      const trimmed = code.replace(/(src:url\([^)]+\.woff2\) format\("woff2"\))[^}]*/g, "$1")
      return trimmed === code ? null : { code: trimmed, map: null }
    },
  }
}

function keepAliveTimeoutPlugin(): Plugin {
  const extend = (httpServer: Server | null) => {
    if (!httpServer) return
    httpServer.keepAliveTimeout = 65_000
    httpServer.headersTimeout = 66_000
  }
  return {
    name: "keep-alive-timeout",
    configureServer: (server) => extend(server.httpServer as Server | null),
    configurePreviewServer: (server) => extend(server.httpServer as Server),
  }
}

function versionJsonPlugin(): Plugin {
  return {
    name: "version-json",
    apply: "build",
    configResolved(config) {
      buildOutputDir = path.resolve(config.root, config.build.outDir)
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({ version: buildVersion, builtAt: buildTimestamp }),
      })
    },
  }
}

function precacheSizeGuardPlugin(reservedBytes: number): Plugin {
  const limitBytes = PRECACHE_FILE_LIMIT_BYTES - reservedBytes
  let outDir: string
  return {
    name: "precache-size-guard",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    async writeBundle() {
      const files = (await readdir(outDir, { recursive: true })).filter(
        (file) =>
          PRECACHE_EXTENSIONS.includes(path.extname(file).slice(1)) && path.basename(file) !== PRECACHE_IGNORED_FILE
      )
      const sizes = await Promise.all(
        files.map(async (file) => ({ file, bytes: (await stat(path.join(outDir, file))).size }))
      )
      const oversized = sizes.filter(({ bytes }) => bytes > limitBytes)
      if (oversized.length === 0) return
      const reserveNote = reservedBytes > 0 ? ` less the ${reservedBytes} bytes reserved for the deploy build` : ""
      this.error(
        `${oversized.map(({ file }) => file).join(", ")} exceeds workbox's ${PRECACHE_FILE_LIMIT_BYTES}-byte precache limit${reserveNote}`
      )
    },
  }
}

function withForwardedHostHeaders() {
  return {
    configure(proxy: {
      on(
        event: "proxyReq",
        listener: (
          proxyReq: { setHeader(name: string, value: string): void },
          req: {
            headers: Record<string, string | string[] | undefined>
          }
        ) => void
      ): void
    }) {
      proxy.on("proxyReq", (proxyReq, req) => {
        const rawHost = req.headers.host
        const host = Array.isArray(rawHost) ? rawHost[0] : rawHost
        if (!host) return

        const forwardedProtoHeader = req.headers["x-forwarded-proto"]
        const forwardedProto = Array.isArray(forwardedProtoHeader) ? forwardedProtoHeader[0] : forwardedProtoHeader
        const port = host.includes(":") ? (host.split(":").at(-1) ?? "") : ""

        proxyReq.setHeader("x-forwarded-host", host)
        proxyReq.setHeader("x-forwarded-proto", forwardedProto ?? "http")
        if (port) {
          proxyReq.setHeader("x-forwarded-port", port)
        }
      })
    },
  }
}

function buildProxyConfig() {
  return {
    "/api": {
      target: backendTarget,
      changeOrigin: true,
      xfwd: true,
      ...withForwardedHostHeaders(),
    },
    "/test-auth-login": {
      target: backendTarget,
      changeOrigin: true,
      xfwd: true,
      ...withForwardedHostHeaders(),
    },
    "/socket.io": {
      target: socketTarget,
      changeOrigin: true,
      xfwd: true,
      ws: true,
      ...withForwardedHostHeaders(),
    },
  }
}

const postHogPlugins = postHogSourceMapPlugins()

export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
    keepAliveTimeoutPlugin(),
    emojiSheetsPlugin(),
    versionJsonPlugin(),
    katexWoff2OnlyPlugin(),
    precacheSizeGuardPlugin(postHogPlugins.length > 0 ? 0 : POSTHOG_CHUNK_ID_RESERVE_BYTES),
    ...postHogPlugins,
    VitePWA({
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectRegister: false,
      manifest: false,
      injectManifest: {
        rollupFormat: "iife",
        globPatterns: isE2ETest ? [] : [`**/*.{${PRECACHE_EXTENSIONS.join(",")}}`],
        globIgnores: [`**/${PRECACHE_IGNORED_FILE}`, ...PRECACHE_IGNORED_ASSETS],
        maximumFileSizeToCacheInBytes: PRECACHE_FILE_LIMIT_BYTES,
        manifestTransforms: [
          async (entries) => ({
            manifest: await Promise.all(
              entries.map(async (entry) => {
                const bytes = await readFile(path.join(buildOutputDir, entry.url))
                const integrity = `sha384-${createHash("sha384").update(bytes).digest("base64")}`
                return { ...entry, integrity }
              })
            ),
            warnings: [],
          }),
        ],
      },
      devOptions: {
        enabled: true,
        type: "module",
      },
    }),
  ],
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion),
    __APP_BUILT_AT__: JSON.stringify(buildTimestamp),
    __APP_BUILD_ID__: JSON.stringify(buildId),
    __E2E_BUILD__: JSON.stringify(isE2ETest),
  },
  optimizeDeps: {
    exclude: ["@sqlite.org/sqlite-wasm"],
  },
  resolve: {
    dedupe: ["react", "react-dom", "katex"],
    alias: [
      { find: "@", replacement: path.resolve(import.meta.dirname, "./src") },
      { find: /^pdfjs-dist$/, replacement: "pdfjs-dist/legacy/build/pdf.mjs" },
      { find: /^pdfjs-dist\/web\/pdf_viewer\.mjs$/, replacement: "pdfjs-dist/legacy/web/pdf_viewer.mjs" },
    ],
  },
  build: {
    sourcemap: "hidden",
    rolldownOptions: {
      ...(isE2ETest
        ? {
            input: {
              index: path.resolve(import.meta.dirname, "index.html"),
              composer: path.resolve(import.meta.dirname, "browser-fixtures/composer.html"),
            },
          }
        : {}),
      output: {
        manualChunks: (id: string) => {
          if (id.includes("/node_modules/katex/")) return "katex"
          if (REACT_PACKAGES.some((name) => id.includes(`/node_modules/${name}/`))) return "react"
          if (MARKDOWN_HTML_PACKAGES.some((name) => id.includes(`/node_modules/${name}/`))) return "markdown-html"
          return undefined
        },
      },
    },
  },
  test: {
    maxWorkers: process.env.CI ? undefined : 2,
    isolate: false,
    testTimeout: 15_000,
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
    projects: [
      {
        extends: true,
        test: {
          name: "frontend",
          globals: true,
          environment: "jsdom",
          setupFiles: ["./src/test/setup.ts"],
          include: ["src/**/*.test.{ts,tsx}"],
          exclude: ["src/**/*.node.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "frontend-sqlite-read-write",
          globals: true,
          environment: "jsdom",
          setupFiles: ["./src/test/setup.ts", "./src/db/sqlite-mirror/read-write.setup.ts"],
          include: [
            "src/db/{database,event-writes}.test.ts",
            "src/lib/sw-prefetch-inbox.test.ts",
            "src/sync/**/*.test.ts",
            "src/stores/**/*.test.{ts,tsx}",
            "src/hooks/use-{all-drafts,draft,stash,stashed,queue-draft,command-dispatch,delete-message,events,unread-counts}*.test.{ts,tsx}",
          ],
          exclude: ["src/**/*.node.test.ts", "src/stores/stream-store.test.ts", "src/sync/stream-sync.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "frontend-node",
          globals: true,
          environment: "node",
          setupFiles: ["./src/test/setup-node.ts"],
          include: ["src/**/*.node.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "scripts",
          globals: true,
          environment: "node",
          setupFiles: ["./src/test/setup-node.ts"],
          include: ["scripts/**/*.test.ts"],
        },
      },
    ],
  },
  server: {
    host: "0.0.0.0",
    port: frontendPort,
    strictPort: true,
    allowedHosts,
    hmr: isE2ETest ? false : undefined,
    proxy: buildProxyConfig(),
    watch: process.env.VITE_USE_POLLING === "true" ? { usePolling: true, interval: 100 } : undefined,
  },
  preview: {
    host: "0.0.0.0",
    port: frontendPort,
    strictPort: true,
    proxy: buildProxyConfig(),
  },
})

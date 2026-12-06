/// <reference types="vitest" />
import { defineConfig, type Plugin } from "vite"
import react from "@vitejs/plugin-react"
import { VitePWA } from "vite-plugin-pwa"
import { execSync } from "child_process"
import { createHash } from "node:crypto"
import type { Server } from "node:http"
import { readdir, readFile, stat } from "node:fs/promises"
import path from "path"
import { postHogSourceMapPlugins } from "./scripts/posthog-source-maps"
import { emojiSheetsPlugin } from "./scripts/emoji-sheets/vite-plugin"

// Ports can be configured via env vars for browser E2E tests
const backendPort = process.env.VITE_BACKEND_PORT || "3001"
const socketPort = process.env.VITE_SOCKET_PORT || "3002"
const frontendPort = parseInt(process.env.VITE_PORT?.trim() || "3000", 10)
const backendTarget = `http://localhost:${backendPort}`
const socketTarget = `http://localhost:${socketPort}`
const allowedHosts = (process.env.VITE_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean)

// Disable HMR during E2E tests to avoid noisy WebSocket errors when Playwright closes tabs
const isE2ETest = !!process.env.VITE_BACKEND_PORT

// Build version from git short hash — used for auto-update detection.
// Falls back to a build timestamp so auto-update still works in gitless CI environments.
const buildTimestamp = new Date().toISOString()
let buildVersion: string
try {
  buildVersion = execSync("git rev-parse --short HEAD", { encoding: "utf-8" }).trim()
} catch {
  buildVersion = `build-${Date.parse(buildTimestamp)}`
}

// Unique artifact identity: same commit rebuilt produces a different id.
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

/** Workbox's per-file precache limit: a larger file fails the deploy build. */
const PRECACHE_FILE_LIMIT_BYTES = 5 * 1024 * 1024
const PRECACHE_EXTENSIONS = ["js", "mjs", "css", "html", "ico", "png", "svg", "woff", "woff2", "wasm", "webp"]
// recover.html is the nuclear-option SW-unregister page (public/recover.html).
// It must stay network-served even when the app shell is broken; precaching
// it would route recovery through the SW it is trying to unregister.
const PRECACHE_IGNORED_FILE = "recover.html"
// sqlite-wasm's own worker1 and OPFS proxy scripts are emitted but never
// loaded (storage uses opfs-sahpool through the mirror worker).
const PRECACHE_IGNORED_ASSETS = ["assets/sqlite3-worker1-*", "assets/sqlite3-opfs-async-proxy-*"]
// The deploy build's PostHog plugins add a chunk-id snippet to every chunk
// (360 bytes measured), which a build without the PostHog secrets never sees.
const POSTHOG_CHUNK_ID_RESERVE_BYTES = 1024

let buildOutputDir: string

/**
 * KaTeX ships each of its 20 faces as ttf, woff and woff2, so a build emits 60
 * font files for the 20 woff2 any browser that can run this app actually
 * fetches. Cloudflare Pages counts files per deploy (#2182), and the service
 * worker would precache the 303 kB of woff twins alongside them.
 */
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

/**
 * Node closes idle keep-alive connections after 5s. Playwright's request context
 * pools them, so a spec that pauses about that long between API calls can send
 * on a socket the server is closing and get ECONNRESET. Matches the backend's 65s.
 */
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

/**
 * E2E builds precache nothing, so workbox never sees an oversized file there and
 * CI passes a build the deploy then refuses. This holds every build to the limit,
 * less `reservedBytes` for what only the deploy build adds.
 */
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
  // /api and /test-auth-login go through the workspace router. Socket.IO
  // normally connects directly to the region URL, but Tailscale remote mode
  // deliberately uses the frontend origin so one HTTPS Serve listener can
  // carry the app, API, and WebSocket without exposing extra ports.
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
      injectRegister: false, // we register manually in main.tsx with updateViaCache: 'none'
      manifest: false, // use existing public/manifest.json
      injectManifest: {
        // E2E serves a fresh build behind `vite preview`, so precaching ~14 MiB
        // of assets into CacheStorage on every test's first load just adds
        // hundreds of background requests per test and competes with the run.
        // The SW still registers (push tests need it) and its navigation handler
        // falls through to the network when nothing is precached.
        globPatterns: isE2ETest ? [] : [`**/*.{${PRECACHE_EXTENSIONS.join(",")}}`],
        globIgnores: [`**/${PRECACHE_IGNORED_FILE}`, ...PRECACHE_IGNORED_ASSETS],
        maximumFileSizeToCacheInBytes: PRECACHE_FILE_LIMIT_BYTES,
        // Add Subresource Integrity to each precache entry. A failed integrity
        // match aborts the install, so a stale HTTP response or mis-served HTML
        // can never silently become the precached shell for the next build.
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
  // Bake the build version into the bundle so the running app can tell whether a
  // reload actually swapped in new code. Same value as the emitted version.json.
  // __APP_BUILD_ID__ is the unique artifact identity used for precache buckets
  // and update notification deduplication.
  define: {
    __APP_VERSION__: JSON.stringify(buildVersion),
    __APP_BUILT_AT__: JSON.stringify(buildTimestamp),
    __APP_BUILD_ID__: JSON.stringify(buildId),
    // True only in the Playwright E2E build (VITE_BACKEND_PORT is set). Lets the
    // app suppress the persistent "new version available" update toast, which
    // otherwise parks over the composer in the aria-live region and intercepts
    // pointer events for the rest of a test. The SW itself still registers.
    __E2E_BUILD__: JSON.stringify(isE2ETest),
  },
  optimizeDeps: {
    exclude: ["@sqlite.org/sqlite-wasm"],
  },
  resolve: {
    dedupe: ["react", "react-dom", "katex"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    // Maps are uploaded to PostHog and deleted before deploy (deploy-cloudflare.yml).
    sourcemap: "hidden",
    rollupOptions: {
      ...(isE2ETest
        ? {
            input: {
              index: path.resolve(__dirname, "index.html"),
              composer: path.resolve(__dirname, "browser-fixtures/composer.html"),
            },
          }
        : {}),
      output: {
        // KaTeX's 261 kB of JS gets its own chunk to keep the entry chunk down.
        // The chunk is still a static import of the entry, so it loads before
        // first paint and math never renders twice.
        // The HTML parser behind GitHub previews (parse5 via rehype-raw) and
        // React's 560 kB sit in their own chunks for the same reason.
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
    // A file pays ~3s to import its module graph and ~1s for jsdom when every
    // file gets a fresh worker; sharing workers drops the suite to a quarter.
    // The setup files put back what a fresh worker would have.
    isolate: false,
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
          // They observe IndexedDB itself: its cursors, and writes made around Dexie as the service worker makes them.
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
    // Bind the port asked for or fail. Vite's default is to slide to the next
    // free one, which leaves the dev stack's readiness probe, its CORS origins
    // and its Tailscale proxy all addressing a server that is not this one.
    strictPort: true,
    allowedHosts,
    hmr: isE2ETest ? false : undefined,
    proxy: buildProxyConfig(),
    // Native inotify by default; polling is opt-in for filesystems without inotify.
    watch: process.env.VITE_USE_POLLING === "true" ? { usePolling: true, interval: 100 } : undefined,
  },
  // E2E runs against a production build served by `vite preview` (see
  // playwright.config.ts). The preview server needs the same proxy as the dev
  // server, since proxy config does not carry over from `server`.
  preview: {
    host: "0.0.0.0",
    port: frontendPort,
    strictPort: true,
    proxy: buildProxyConfig(),
  },
})

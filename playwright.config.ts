import { defineConfig, devices } from "@playwright/test"
import * as path from "path"
import * as net from "net"

const isCI = !!process.env.CI
const DB_PORT = isCI ? 5454 : 5455
const MINIO_PORT = isCI ? 9000 : 9002

function deriveTestDatabaseName(): string {
  const explicitName = process.env.PLAYWRIGHT_TEST_DB_NAME?.trim()
  if (explicitName) {
    return explicitName
  }

  const cwd = process.cwd()
  const dirName = path.basename(cwd)
  const sanitized = dirName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")

  return `${sanitized || "threa"}_browser_test`
}

const allocatedPorts = new Set<number>()

function findFreePortSync(): number {
  for (let attempt = 0; attempt < 100; attempt++) {
    const port = 20000 + Math.floor(Math.random() * 12000)
    if (allocatedPorts.has(port)) continue
    const server = net.createServer().on("error", () => {})
    server.listen(port)
    const bound = server.address() !== null
    server.close()
    if (bound) return port
  }
  throw new Error("No free port found between 20000 and 32000")
}

function getOrAllocatePort(envVar: string): number {
  if (process.env[envVar]) {
    return parseInt(process.env[envVar]!, 10)
  }
  const port = findFreePortSync()
  allocatedPorts.add(port)
  process.env[envVar] = String(port)
  return port
}

const backendPort = getOrAllocatePort("PLAYWRIGHT_BACKEND_PORT")
const controlPlanePort = getOrAllocatePort("PLAYWRIGHT_CONTROL_PLANE_PORT")
const routerPort = getOrAllocatePort("PLAYWRIGHT_ROUTER_PORT")
const routerInspectorPort = getOrAllocatePort("PLAYWRIGHT_ROUTER_INSPECTOR_PORT")
const frontendPort = getOrAllocatePort("PLAYWRIGHT_FRONTEND_PORT")
const fakeCfPort = getOrAllocatePort("FAKE_CF_PORT")
const fakeGithubPort = getOrAllocatePort("FAKE_GITHUB_PORT")
const internalApiKey = "test-internal-key"
process.env.PLAYWRIGHT_INTERNAL_API_KEY = internalApiKey
const dbName = deriveTestDatabaseName()
const cpDbName = `${dbName}_cp`
const setupBrowserInfraCommand = "bun tests/browser/setup-infra.ts"
const webServerTimeout = isCI ? 120000 : 60000

const useProdFrontend = isCI || !!process.env.PLAYWRIGHT_PROD_FRONTEND
const usePrebuiltFrontend = !!process.env.PLAYWRIGHT_FRONTEND_PREBUILT
const frontendCommand = useProdFrontend
  ? `${usePrebuiltFrontend ? "" : "bun run --cwd apps/frontend build:e2e && "}bun run --cwd apps/frontend preview`
  : "bun run test:browser:frontend"
const frontendServerTimeout = useProdFrontend ? 180000 : webServerTimeout

if (!process.env.PLAYWRIGHT_PORTS_LOGGED) {
  console.log(
    `Playwright config: backend=${backendPort}, control-plane=${controlPlanePort}, router=${routerPort}, frontend=${frontendPort}, db=${dbName}, cp_db=${cpDbName}, postgres=${DB_PORT}, minio=${MINIO_PORT}`
  )
  process.env.PLAYWRIGHT_PORTS_LOGGED = "true"
}

const sharedBackendEnv = {
  USE_STUB_AUTH: "true",
  SESSION_COOKIE_NAME: "wos_session_browser_test",
  USE_STUB_COMPANION: "true",
  USE_STUB_BOUNDARY_EXTRACTION: "true",
  USE_STUB_AI: "true",
  SKIP_BACKGROUND_MAINTENANCE: "true",
  THREA_TEST_LOG_FILE: process.env.THREA_TEST_LOG_FILE,
  CLOUDFLARE_REALTIME_APP_ID: "e2e-calls-app",
  CLOUDFLARE_REALTIME_APP_SECRET: "e2e-calls-secret",
  CLOUDFLARE_REALTIME_API_BASE: `http://localhost:${fakeCfPort}/v1/apps`,
  CLOUDFLARE_TURN_KEY_ID: "e2e-turn-key",
  CLOUDFLARE_TURN_KEY_API_TOKEN: "e2e-turn-token",
  CLOUDFLARE_TURN_API_BASE: `http://localhost:${fakeCfPort}/v1`,
  CALL_EMPTY_GRACE_MS: "2000",
  CALL_SWEEP_INTERVAL_MS: "1000",
  GITHUB_API_URL: `http://localhost:${fakeGithubPort}`,
  S3_BUCKET: "threa-browser-test",
  S3_REGION: "us-east-1",
  S3_ACCESS_KEY_ID: "minioadmin",
  S3_SECRET_ACCESS_KEY: "minioadmin",
  S3_ENDPOINT: `http://localhost:${MINIO_PORT}`,
  GLOBAL_RATE_LIMIT_MAX: "10000",
  AUTH_RATE_LIMIT_MAX: "10000",
  CONTROL_PLANE_URL: `http://localhost:${controlPlanePort}`,
  INTERNAL_API_KEY: internalApiKey,
  ENCLAVE_INTERNAL_API_KEY: "test-enclave-key",
  BRIDGE_API_KEY: "test-bridge-key",
  WORKSPACE_ROUTER_URL: `http://localhost:${routerPort}`,
  VAPID_PUBLIC_KEY: "BM1RQ2UEVpAlbEgYOQ3bDrGAOrJGBmmh4_4UkmtGRzhi-5WPFmPuJbA6zv4kCp0iycvTaH6eveCXedCE0xSnZbk",
  VAPID_PRIVATE_KEY: "eHUfakWGHrS4ft0HiSGyhTOBCQJ9VAKWl4XK53qsjMg",
  VAPID_SUBJECT: "mailto:test@threa.app",
}

const routerRegions = {
  local: { apiUrl: `http://localhost:${backendPort}`, wsUrl: `ws://localhost:${backendPort}` },
}

function regionalBackendServer(region: string, port: number, databaseName: string) {
  return {
    command: `${setupBrowserInfraCommand} && bun run test:browser:backend`,
    url: `http://localhost:${port}/readyz`,
    reuseExistingServer: !process.env.CI,
    timeout: webServerTimeout,
    env: {
      ...sharedBackendEnv,
      PORT: String(port),
      DATABASE_URL: `postgresql://threa:threa@localhost:${DB_PORT}/${databaseName}`,
      CORS_ALLOWED_ORIGINS: `http://localhost:${port},http://localhost:${frontendPort}`,
      REGION: region,
    },
  }
}

export default defineConfig({
  testDir: "./tests/browser",
  globalSetup: "./tests/browser/global-setup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [["github"], ["line"], ["html", { open: "never" }]] : "list",
  expect: { timeout: 15_000 },
  timeout: process.env.CI ? 60000 : 30000,

  use: {
    baseURL: `http://localhost:${frontendPort}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "chromium",
      testIgnore: ["**/calls.spec.ts", "**/calls-p2p-groups.spec.ts", "**/p2p-rtc.spec.ts"],
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "calls",
      testMatch: ["**/calls.spec.ts", "**/calls-p2p-groups.spec.ts", "**/p2p-rtc.spec.ts"],
      use: {
        ...devices["Desktop Chrome"],
        permissions: ["microphone", "camera"],
        launchOptions: {
          args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
        },
      },
    },
  ],

  webServer: [
    {
      command: "bun tests/browser/fake-cf-runner.ts",
      url: `http://localhost:${fakeCfPort}/healthz`,
      reuseExistingServer: !process.env.CI,
      timeout: webServerTimeout,
      env: { FAKE_CF_PORT: String(fakeCfPort) },
    },
    {
      command: "bun tests/browser/fake-github-runner.ts",
      url: `http://localhost:${fakeGithubPort}/healthz`,
      reuseExistingServer: !process.env.CI,
      timeout: webServerTimeout,
      env: { FAKE_GITHUB_PORT: String(fakeGithubPort) },
    },
    regionalBackendServer("local", backendPort, dbName),
    {
      command: `${setupBrowserInfraCommand} && bun run test:browser:control-plane`,
      url: `http://localhost:${controlPlanePort}/readyz`,
      reuseExistingServer: !process.env.CI,
      timeout: webServerTimeout,
      env: {
        PORT: String(controlPlanePort),
        DATABASE_URL: `postgresql://threa:threa@localhost:${DB_PORT}/${cpDbName}`,
        USE_STUB_AUTH: "true",
        SESSION_COOKIE_NAME: "wos_session_browser_test",
        INTERNAL_API_KEY: internalApiKey,
        REGIONS: JSON.stringify({
          local: { internalUrl: `http://localhost:${backendPort}` },
        }),
        CORS_ALLOWED_ORIGINS: `http://localhost:${controlPlanePort},http://localhost:${frontendPort}`,
        GLOBAL_RATE_LIMIT_MAX: "10000",
        AUTH_RATE_LIMIT_MAX: "10000",
        WORKSPACE_CREATION_SKIP_INVITE: "true",
      },
    },
    {
      command: `bunx wrangler dev --port ${routerPort} --inspector-port ${routerInspectorPort} --var CONTROL_PLANE_URL:http://localhost:${controlPlanePort} --var INTERNAL_API_KEY:${internalApiKey} --var 'REGIONS:${JSON.stringify(routerRegions)}'`,
      cwd: "./apps/workspace-router",
      url: `http://localhost:${routerPort}/readyz`,
      reuseExistingServer: !process.env.CI,
      timeout: webServerTimeout,
      env: { WRANGLER_LOG_PATH: path.resolve("test-results/workspace-router") },
    },
    {
      command: frontendCommand,
      url: `http://localhost:${frontendPort}`,
      reuseExistingServer: !process.env.CI,
      timeout: frontendServerTimeout,
      env: {
        VITE_BACKEND_PORT: String(routerPort),
        VITE_PORT: String(frontendPort),
        VITE_DRAFT_DEBOUNCE_MS: "5",
        VITE_COORDINATED_REVEAL_CAP_MS: "30000",
      },
    },
  ],
})

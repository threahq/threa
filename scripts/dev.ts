import { $ } from "bun"
import { installDevLifecycle } from "./lib/dev-lifecycle"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"

const POSTGRES_HOST = "localhost"
const FRONTEND_PORT = resolveFrontendPort()

function resolveFrontendPort(): string {
  const raw = process.env.DEV_FRONTEND_PORT?.trim()
  if (!raw) return "3000"
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid DEV_FRONTEND_PORT: ${raw}`)
    process.exit(1)
  }
  return String(port)
}

const POSTGRES_PORT = 5454
const MINIO_HOST = "localhost"
const MINIO_PORT = 9099

function loadEnvFile(filePath: string): Record<string, string> {
  const env: Record<string, string> = {}
  if (!fs.existsSync(filePath)) return env

  const content = fs.readFileSync(filePath, "utf-8")
  for (const line of content.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const eqIndex = trimmed.indexOf("=")
    if (eqIndex === -1) continue
    const key = trimmed.slice(0, eqIndex)
    let value = trimmed.slice(eqIndex + 1)
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    env[key] = value
  }
  return env
}

interface WorktreeInfo {
  path: string
  branch: string
  isMain: boolean
}

async function getWorktrees(): Promise<WorktreeInfo[]> {
  const result = await $`git worktree list --porcelain`.text()
  const worktrees: WorktreeInfo[] = []
  let current: Partial<WorktreeInfo> = {}

  for (const line of result.split("\n")) {
    if (line.startsWith("worktree ")) {
      current.path = line.slice(9)
    } else if (line.startsWith("branch ")) {
      current.branch = line.slice(7)
    } else if (line === "bare") {
      current.isMain = true
    } else if (line === "") {
      if (current.path) {
        worktrees.push({
          path: current.path,
          branch: current.branch || "unknown",
          isMain: current.isMain || false,
        })
      }
      current = {}
    }
  }

  return worktrees
}

function getMainWorktree(worktrees: WorktreeInfo[]): WorktreeInfo | undefined {
  const bare = worktrees.find((w) => w.isMain)
  if (bare) return bare
  const mainBranch = worktrees.find((w) => w.branch.endsWith("/main") || w.branch.endsWith("/master"))
  if (mainBranch) return mainBranch
  const primary = worktrees.find((w) => !path.basename(w.path).includes("."))
  if (primary) return primary
  return worktrees[0]
}

function deriveDatabaseName(dirPath: string): string {
  const dirName = path.basename(dirPath)
  const sanitized = dirName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
  return sanitized || "threa"
}

function getExplicitLanHost(): string | undefined {
  const raw = process.env.LAN_HOST ?? process.env.LAN_IP
  if (!raw) return undefined

  try {
    const url = new URL(raw.includes("://") ? raw : `http://${raw}`)
    return url.hostname
  } catch {
    console.error(`Invalid LAN_HOST/LAN_IP value: ${raw}`)
    process.exit(1)
  }
}

function getDefaultLanHost(): string | undefined {
  return Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i && i.family === "IPv4" && !i.internal)?.address
}

interface TailscaleNode {
  bin: string
  host: string
}

async function getTailscaleNode(): Promise<TailscaleNode | undefined> {
  const candidates = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
  for (const bin of candidates) {
    const result = await $`${bin} status --json`.quiet().nothrow()
    if (result.exitCode !== 0) continue
    try {
      const status = JSON.parse(result.stdout.toString())
      const dnsName: unknown = status?.Self?.DNSName
      if (status?.BackendState === "Running" && typeof dnsName === "string" && dnsName.length > 0) {
        return { bin, host: dnsName.replace(/\.$/, "") }
      }
    } catch {}
  }
  return undefined
}

function replaceUrlOrigin(value: string, origin: string): string {
  try {
    const url = new URL(value)
    const nextOrigin = new URL(origin)
    url.protocol = nextOrigin.protocol
    url.hostname = nextOrigin.hostname
    url.port = nextOrigin.port
    return url.toString()
  } catch {
    console.error(`Invalid URL while configuring remote auth callback: ${value}`)
    process.exit(1)
  }
}

async function ensureWorktreeEnv(): Promise<void> {
  const cwd = process.cwd()
  const backendEnvPath = path.join(cwd, "apps/backend/.env")

  if (fs.existsSync(backendEnvPath)) return

  const worktrees = await getWorktrees()
  const mainWorktree = getMainWorktree(worktrees)

  if (!mainWorktree) {
    console.warn("Could not find main worktree - .env setup skipped")
    return
  }

  if (mainWorktree.path === cwd) return

  const sourceEnvPath = path.join(mainWorktree.path, "apps/backend/.env")
  if (!fs.existsSync(sourceEnvPath)) {
    console.warn(`No .env in main worktree (${sourceEnvPath}) - cannot auto-setup`)
    return
  }

  const dbName = deriveDatabaseName(cwd)
  console.log(`Setting up worktree .env with database: ${dbName}`)

  let content = fs.readFileSync(sourceEnvPath, "utf-8")
  content = content.replace(/(DATABASE_URL=postgresql:\/\/[^/]+\/)([^?\n]+)/, `$1${dbName}`)
  fs.writeFileSync(backendEnvPath, content)

  if (await isPostgresReachable()) {
    const checkResult =
      await $`docker exec threa-postgres-1 psql -U threa -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${dbName}'"`
        .quiet()
        .nothrow()
    if (checkResult.stdout.toString().trim() !== "1") {
      console.log(`Creating database '${dbName}'...`)
      await $`docker exec threa-postgres-1 psql -U threa -d postgres -c "CREATE DATABASE ${dbName}"`.quiet()

      console.log(`Copying data from main database...`)
      const lockWaitTimeout = "10s"
      const copyResult =
        await $`docker exec threa-postgres-1 bash -o pipefail -c "pg_dump -U threa -d threa --no-owner --no-acl --lock-wait-timeout=${lockWaitTimeout} | PGOPTIONS='-c lock_timeout=${lockWaitTimeout}' psql -U threa -d ${dbName}"`
          .quiet()
          .nothrow()

      if (copyResult.exitCode !== 0) {
        const stderr = copyResult.stderr.toString()
        if (
          stderr.includes("canceling statement due to lock timeout") ||
          stderr.includes("canceling statement due to statement timeout")
        ) {
          console.warn(
            `Data copy skipped due to DB lock timeout. Close other processes using 'threa' and rerun setup if you need a cloned dataset.`
          )
        } else {
          console.warn(`Data copy had errors: ${stderr || `exit code ${copyResult.exitCode}`}`)
        }
      } else {
        console.log(`Data copied successfully`)
      }
    }
  }
}

function siblingDatabaseUrl(base: string, suffix: string): string {
  return base.replace(/\/([^/?]+)(\?.*)?$/, `/$1${suffix}$2`)
}

async function ensureDatabase(databaseUrl: string, label: string): Promise<void> {
  if (!(await isPostgresReachable())) return
  const name = databaseUrl.match(/\/([^/?]+?)(?:\?.*)?$/)?.[1]
  if (!name) throw new Error(`No database name in ${label} DATABASE_URL`)
  const checkResult =
    await $`docker exec threa-postgres-1 psql -U threa -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='${name}'"`
      .quiet()
      .nothrow()
  if (checkResult.stdout.toString().trim() !== "1") {
    console.log(`Creating ${label} database '${name}'...`)
    await $`docker exec threa-postgres-1 psql -U threa -d postgres -c "CREATE DATABASE ${name}"`.quiet()
  }
}

async function isPostgresReachable(): Promise<boolean> {
  try {
    const socket = await Bun.connect({
      hostname: POSTGRES_HOST,
      port: POSTGRES_PORT,
      socket: {
        data() {},
        open(socket) {
          socket.end()
        },
        error() {},
        close() {},
      },
    })
    socket.end()
    return true
  } catch {
    return false
  }
}

async function waitForPostgres(maxAttempts = 30): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    if (await isPostgresReachable()) {
      return true
    }
    await Bun.sleep(1000)
  }
  return false
}

async function isMinioReachable(): Promise<boolean> {
  try {
    const response = await fetch(`http://${MINIO_HOST}:${MINIO_PORT}/healthz`)
    return response.ok
  } catch {
    return false
  }
}

async function waitForMinio(maxAttempts = 30): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    if (await isMinioReachable()) {
      return true
    }
    await Bun.sleep(1000)
  }
  return false
}

async function main() {
  const postgresRunning = await isPostgresReachable()
  const minioRunning = await isMinioReachable()

  if (postgresRunning && minioRunning) {
    console.log("PostgreSQL and MinIO are already running")
    await ensureWorktreeEnv()
  } else {
    if (!postgresRunning) {
      console.log("Starting PostgreSQL...")
    }
    if (!minioRunning) {
      console.log("Starting MinIO...")
    }

    const result = await $`docker compose up -d postgres minio`.nothrow()

    if (result.exitCode !== 0) {
      console.error("Failed to start services via docker compose.")
      console.error("If you're in a git worktree, start services from the main threa folder:")
      console.error("  cd /path/to/threa && bun run db:start")
      process.exit(1)
    }

    if (!postgresRunning) {
      console.log("Waiting for PostgreSQL to be ready...")
      const ready = await waitForPostgres()
      if (!ready) {
        console.error("PostgreSQL failed to become ready")
        process.exit(1)
      }
      console.log("PostgreSQL is ready")
    }

    if (!minioRunning) {
      console.log("Waiting for MinIO to be ready...")
      const ready = await waitForMinio()
      if (!ready) {
        console.error("MinIO failed to become ready")
        process.exit(1)
      }
      console.log("MinIO is ready")
    }

    await ensureWorktreeEnv()
  }

  console.log("Starting control-plane, workspace-router, backend, enclave and frontend...")

  const backendEnvPath = path.join(process.cwd(), "apps/backend/.env")
  const backendEnv = loadEnvFile(backendEnvPath)
  const cpEnvPath = path.join(process.cwd(), "apps/control-plane/.env")
  const cpEnv = loadEnvFile(cpEnvPath)

  const dbBase = backendEnv.DATABASE_URL ?? process.env.DATABASE_URL ?? "postgresql://threa:threa@localhost:5454/threa"
  const useStubAuth = backendEnv.USE_STUB_AUTH ?? process.env.USE_STUB_AUTH ?? "false"

  const internalApiKey = backendEnv.INTERNAL_API_KEY ?? "dev-internal-key"
  const enclaveInternalApiKey = backendEnv.ENCLAVE_INTERNAL_API_KEY ?? "dev-enclave-internal-key"
  const bridgeApiKey = backendEnv.BRIDGE_API_KEY ?? "dev-bridge-key"

  const cpDbUrl = siblingDatabaseUrl(dbBase, "_cp")
  await ensureDatabase(cpDbUrl, "control-plane")

  const explicitLanHost = getExplicitLanHost()
  const remoteMode = process.env.TAILSCALE_MODE === "true" || process.argv.includes("--remote")
  const secondRegion = process.env.SECOND_REGION === "true" || process.argv.includes("--second-region")
  if (secondRegion && remoteMode) {
    console.error("--second-region can't run in remote mode")
    process.exit(1)
  }
  const lanMode = remoteMode || process.env.LAN_MODE === "true" || process.argv.includes("--lan") || !!explicitLanHost
  const tailscale = lanMode ? await getTailscaleNode() : undefined
  const tailscaleHttpsPort = Number(process.env.TAILSCALE_HTTPS_PORT ?? "443")
  if (remoteMode && (!Number.isInteger(tailscaleHttpsPort) || tailscaleHttpsPort < 1 || tailscaleHttpsPort > 65535)) {
    console.error(`Invalid TAILSCALE_HTTPS_PORT: ${process.env.TAILSCALE_HTTPS_PORT}`)
    process.exit(1)
  }

  let lanHosts: string[] = []
  let primaryLanHost: string | undefined
  let remoteOrigin: string | undefined

  if (lanMode) {
    const defaultLanIp = getDefaultLanHost()
    lanHosts = [...new Set([explicitLanHost, tailscale?.host, defaultLanIp].filter((h): h is string => !!h))]

    if (lanHosts.length === 0) {
      console.error("LAN mode enabled but no LAN IP or Tailscale host found — are you connected to a network?")
      process.exit(1)
    }

    primaryLanHost = explicitLanHost ?? tailscale?.host ?? defaultLanIp
  }

  if (remoteMode) {
    if (!tailscale) {
      console.error("Remote mode requires a running Tailscale client")
      process.exit(1)
    }
    remoteOrigin =
      tailscaleHttpsPort === 443 ? `https://${tailscale.host}` : `https://${tailscale.host}:${tailscaleHttpsPort}`
    console.log(`Remote mode: ${remoteOrigin}`)
  } else if (lanMode) {
    for (const host of lanHosts) {
      console.log(`LAN mode: http://${host}:${FRONTEND_PORT}${host === primaryLanHost ? "  (auth callbacks)" : ""}`)
    }
  }

  const corsOrigins = [
    `http://localhost:${FRONTEND_PORT}`,
    "http://localhost:3004",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
  ]
  for (const host of lanHosts) corsOrigins.push(`http://${host}:${FRONTEND_PORT}`)
  if (remoteOrigin) corsOrigins.push(remoteOrigin)

  const regions = [{ id: "local", port: "3002", databaseUrl: dbBase }]
  const routerPort = "3001"
  if (secondRegion) {
    const databaseUrl = siblingDatabaseUrl(dbBase, "_r2")
    await ensureDatabase(databaseUrl, "local-2")
    regions.push({ id: "local-2", port: "3012", databaseUrl })
    console.log("Second region: local-2 (pick it when creating a workspace)")
  }

  const cpEnvOverrides: Record<string, string> = {}
  const authOrigin = remoteOrigin ?? (primaryLanHost ? `http://${primaryLanHost}:${FRONTEND_PORT}` : undefined)
  const configuredWorkosRedirectUri = cpEnv.WORKOS_REDIRECT_URI ?? process.env.WORKOS_REDIRECT_URI
  if (authOrigin && configuredWorkosRedirectUri) {
    cpEnvOverrides.WORKOS_REDIRECT_URI = replaceUrlOrigin(configuredWorkosRedirectUri, authOrigin)
  }

  if (remoteMode) {
    console.log("Building frontend for reliable Tailscale delivery...")
    const build = await $`bun run --cwd apps/frontend build`.env({ ...process.env, NODE_ENV: "production" }).nothrow()
    if (build.exitCode !== 0) {
      console.error("Frontend build failed")
      process.exit(build.exitCode)
    }
  }

  const DEV_PLATFORM_ADMIN_EMAIL = "admin@threa.io"
  const devPlatformAdminId = `workos_test_${Buffer.from(DEV_PLATFORM_ADMIN_EMAIL).toString("base64url")}`
  const platformAdminIds =
    cpEnv.PLATFORM_ADMIN_WORKOS_USER_IDS ?? process.env.PLATFORM_ADMIN_WORKOS_USER_IDS ?? devPlatformAdminId

  const controlPlane = Bun.spawn(["bun", "--hot", "apps/control-plane/src/index.ts"], {
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      ...cpEnv,
      ...cpEnvOverrides,
      FAST_SHUTDOWN: "true",
      PORT: "3003",
      DATABASE_URL: cpDbUrl,
      USE_STUB_AUTH: useStubAuth,
      INTERNAL_API_KEY: cpEnv.INTERNAL_API_KEY ?? "dev-internal-key",
      REGIONS: JSON.stringify(
        Object.fromEntries(regions.map((r) => [r.id, { internalUrl: `http://localhost:${r.port}` }]))
      ),
      CORS_ALLOWED_ORIGINS: corsOrigins.join(","),
      WORKSPACE_CREATION_SKIP_INVITE: "true",
      PLATFORM_ADMIN_WORKOS_USER_IDS: platformAdminIds,
    },
  })

  const backends = regions.map((region) =>
    Bun.spawn(["bun", "--hot", "apps/backend/src/index.ts"], {
      stdout: "inherit",
      stderr: "inherit",
      env: {
        ...process.env,
        ...backendEnv,
        FAST_SHUTDOWN: "true",
        PORT: region.port,
        DATABASE_URL: region.databaseUrl,
        USE_STUB_AUTH: useStubAuth,
        CONTROL_PLANE_URL: "http://localhost:3003",
        INTERNAL_API_KEY: internalApiKey,
        ENCLAVE_INTERNAL_API_KEY: enclaveInternalApiKey,
        BRIDGE_API_KEY: bridgeApiKey,
        WORKSPACE_ROUTER_URL: `http://localhost:${routerPort}`,
        CORS_ALLOWED_ORIGINS: corsOrigins.join(","),
        DATABASE_POOL_MAX: process.env.DATABASE_POOL_MAX ?? "8",
        DATABASE_LISTEN_POOL_MAX: process.env.DATABASE_LISTEN_POOL_MAX ?? "4",
        DATABASE_REALTIME_POOL_MAX: process.env.DATABASE_REALTIME_POOL_MAX ?? "4",
        REGION: region.id,
      },
    })
  )

  const routerDir = path.join(process.cwd(), "apps/workspace-router")
  const routerRegions = Object.fromEntries(
    regions.map((r) => [
      r.id,
      { apiUrl: `http://localhost:${r.port}`, wsUrl: remoteOrigin ?? `ws://localhost:${r.port}` },
    ])
  )
  const routerArgs = [
    "bunx",
    "wrangler",
    "dev",
    "--port",
    routerPort,
    "--var",
    `REGIONS:${JSON.stringify(routerRegions)}`,
  ]
  const router = Bun.spawn(routerArgs, {
    cwd: routerDir,
    stdout: "inherit",
    stderr: "inherit",
  })

  const backofficeRouterDir = path.join(process.cwd(), "apps/backoffice-router")
  const backofficeRouter = Bun.spawn(["bunx", "wrangler", "dev", "--port", "3005", "--inspector-port", "9230"], {
    cwd: backofficeRouterDir,
    stdout: "inherit",
    stderr: "inherit",
  })

  const frontend = Bun.spawn(["bun", "run", "--cwd", "apps/frontend", remoteMode ? "preview" : "dev"], {
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...process.env,
      VITE_PORT: FRONTEND_PORT,
      VITE_ALLOWED_HOSTS: [...new Set([...(process.env.VITE_ALLOWED_HOSTS?.split(",") ?? []), ...lanHosts])]
        .map((host) => host.trim())
        .filter(Boolean)
        .join(","),
      ...(tailscale?.host ? { __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: tailscale.host } : {}),
    },
  })

  const backoffice = Bun.spawn(["bun", "run", "--cwd", "apps/backoffice", "dev"], {
    stdout: "inherit",
    stderr: "inherit",
  })

  const enclaveDir = path.join(process.cwd(), "apps/enclave")
  console.log("Building enclave bundle...")
  await $`bun build src/index.ts --development --target=node --format=esm --outfile dist/index.mjs`
    .cwd(enclaveDir)
    .quiet()

  const enclaveBuilder = Bun.spawn(
    [
      "bun",
      "build",
      "src/index.ts",
      "--development",
      "--target=node",
      "--format=esm",
      "--outfile",
      "dist/index.mjs",
      "--watch",
    ],
    {
      cwd: enclaveDir,
      stdout: "inherit",
      stderr: "inherit",
    }
  )

  const enclave = Bun.spawn(["node", "--watch", "dist/index.mjs"], {
    cwd: enclaveDir,
    stdout: "inherit",
    stderr: "inherit",
    env: {
      ...(backendEnv.OPENROUTER_API_KEY ? { OPENROUTER_API_KEY: backendEnv.OPENROUTER_API_KEY } : {}),
      ...process.env,
      PORT: "3011",
      BACKEND_BASE_URL: "http://localhost:3002",
      ENCLAVE_INTERNAL_API_KEY: enclaveInternalApiKey,
      ENCLAVE_KEY_PERSIST_PATH: path.join(enclaveDir, ".enclave-key.dev.json"),
    },
  })

  const tailscaleServe =
    remoteOrigin && tailscale
      ? Bun.spawn([tailscale.bin, "serve", `--https=${tailscaleHttpsPort}`, `http://127.0.0.1:${FRONTEND_PORT}`], {
          stdout: "inherit",
          stderr: "inherit",
        })
      : null

  const processes = [
    controlPlane,
    ...backends,
    router,
    backofficeRouter,
    frontend,
    backoffice,
    enclaveBuilder,
    enclave,
    ...(tailscaleServe ? [tailscaleServe] : []),
  ]
  installDevLifecycle(processes)

  if (remoteOrigin) {
    void announceRemoteReady(remoteOrigin)
  }

  await Promise.all(processes.map((child) => child.exited))
}

async function announceRemoteReady(origin: string): Promise<void> {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    try {
      await fetch(`http://127.0.0.1:${FRONTEND_PORT}/`, { signal: AbortSignal.timeout(2_000) })
      break
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
  }

  const lines = [
    `Open:  ${origin}`,
    "",
    "Ignore the localhost / 192.168.* / 100.* URLs above.",
    "In remote mode those are the port behind the proxy, and",
    "the app cannot work there.",
    "",
    '"tailscale serve status" reporting "No serve config" is',
    "expected: foreground Serve writes none.",
  ]
  const width = Math.max(...lines.map((l) => l.length)) + 2
  const rule = "─".repeat(width)
  console.log(`\n┌${rule}┐`)
  for (const l of lines) console.log(`│ ${l.padEnd(width - 1)}│`)
  console.log(`└${rule}┘\n`)
}

main()

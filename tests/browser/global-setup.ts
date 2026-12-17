import { execSync, spawnSync } from "child_process"
import * as path from "path"

const isCI = !!process.env.CI

const DB_PORT = isCI ? 5454 : 5455
const MINIO_PORT = isCI ? 9000 : 9002

function findContainer(pattern: string): string | null {
  try {
    const result = execSync(`docker ps --format '{{.Names}}' --filter 'name=${pattern}'`, {
      encoding: "utf-8",
    }).trim()
    const containers = result.split("\n").filter(Boolean)
    return containers[0] || null
  } catch {
    return null
  }
}

function getContainerNames(): { postgres: string; minio: string } {
  if (isCI) {
    return { postgres: "postgres", minio: "minio" }
  }

  const postgres = findContainer("postgres-test")
  const minio = findContainer("minio-test")

  if (!postgres) {
    throw new Error("No postgres-test container found. Run 'bun run test:db:start' first.")
  }
  if (!minio) {
    throw new Error("No minio-test container found. Run 'bun run test:db:start' first.")
  }

  return { postgres, minio }
}

export function deriveTestDatabaseName(): string {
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

export function testDatabaseUrl(): string {
  return `postgresql://threa:threa@localhost:${DB_PORT}/${deriveTestDatabaseName()}`
}

function startTestContainers(): void {
  console.log("Starting test containers from docker-compose.test.yml...")

  const result = spawnSync("docker", ["compose", "-f", "docker-compose.test.yml", "up", "-d", "--wait"], {
    encoding: "utf-8",
    stdio: "inherit",
  })

  if (result.status !== 0) {
    throw new Error("Failed to start test containers")
  }

  console.log("Test containers ready")
}

function areTestContainersRunning(): boolean {
  const postgres = findContainer("postgres-test")
  const minio = findContainer("minio-test")
  return postgres !== null && minio !== null
}

async function waitForPostgresReady(container: string, timeoutMs = 120000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastOutput = ""

  while (Date.now() < deadline) {
    const result = spawnSync("docker", ["exec", container, "pg_isready", "-U", "threa", "-d", "postgres"], {
      encoding: "utf-8",
    })

    if (result.status === 0) {
      return
    }

    lastOutput = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim()
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }

  throw new Error(`Postgres test container did not become ready within ${timeoutMs}ms: ${lastOutput}`)
}

async function ensureTestDatabase(dbName: string, container: string): Promise<void> {
  try {
    const result = execSync(
      `docker exec ${container} psql -U threa -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '${dbName}'"`,
      { encoding: "utf-8" }
    ).trim()

    if (result !== "1") {
      console.log(`Creating test database: ${dbName}`)
      execSync(`docker exec ${container} psql -U threa -d postgres -c "CREATE DATABASE ${dbName}"`, {
        encoding: "utf-8",
      })
    } else {
      console.log(`Test database exists: ${dbName}`)
    }
  } catch (error) {
    if (String(error).includes("already exists")) {
      console.log(`Test database already exists: ${dbName}`)
    } else {
      throw error
    }
  }
}

export default async function globalSetup(): Promise<void> {
  console.log("\n=== Browser E2E Global Setup ===\n")

  const dbName = deriveTestDatabaseName()
  console.log(`Test database name: ${dbName}`)
  console.log(`Environment: ${isCI ? "CI" : "Local"}`)
  console.log(`Ports: postgres=${DB_PORT}, minio=${MINIO_PORT}`)

  if (isCI) {
    console.log("CI environment detected - skipping local setup")
  } else {
    if (!areTestContainersRunning()) {
      startTestContainers()
    } else {
      console.log("Test containers already running")
    }

    const containers = getContainerNames()
    console.log(`Using postgres container: ${containers.postgres}`)
    console.log(`Using minio container: ${containers.minio}`)
    await waitForPostgresReady(containers.postgres)
    await ensureTestDatabase(dbName, containers.postgres)
    await ensureTestDatabase(`${dbName}_cp`, containers.postgres)
  }

  console.log("=== Setup Complete ===\n")
}

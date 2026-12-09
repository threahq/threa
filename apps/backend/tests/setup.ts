import { beforeAll, afterAll } from "bun:test"
import { createMigratedTestDatabase, dropTestDatabase } from "./test-database"
import { startTestServer, TestServer } from "./test-server"

let testServer: TestServer | null = null
let templatePromise: Promise<string> | undefined
let ownedTemplateName: string | undefined
const liveCloneCleanups = new Set<() => Promise<void>>()
let tearingDown = false

export function getIsolatedTestTemplate(): Promise<string> {
  if (tearingDown) throw new Error("Test database teardown has started")
  return (templatePromise ??= (async () => {
    const shared = process.env.THREA_TEST_TEMPLATE_DATABASE
    if (shared) return shared
    const databaseName = `threa_test_template_${crypto.randomUUID().replaceAll("-", "")}`
    await createMigratedTestDatabase(databaseName)
    ownedTemplateName = databaseName
    return databaseName
  })())
}

export function trackIsolatedTestDatabase(cleanup: () => Promise<void>): () => void {
  liveCloneCleanups.add(cleanup)
  return () => liveCloneCleanups.delete(cleanup)
}

async function cleanupIsolatedTestTemplate(): Promise<void> {
  if (!templatePromise) return
  await templatePromise.catch(() => {})
  if (!ownedTemplateName) return
  await dropTestDatabase(ownedTemplateName)
  ownedTemplateName = undefined
}

export function getBaseUrl(): string {
  if (!testServer) {
    throw new Error("Test server not started. Ensure setup.ts is loaded via --preload")
  }
  return testServer.url
}

export function getTestIo(): TestServer["io"] {
  if (!testServer) {
    throw new Error("Test server not started. Ensure setup.ts is loaded via --preload")
  }
  return testServer.io
}

beforeAll(
  async () => {
    testServer = await startTestServer()
    process.env.TEST_BASE_URL = testServer.url
    console.log(`Test server started at ${testServer.url}`)
  },
  { timeout: 120_000 }
)

afterAll(async () => {
  tearingDown = true
  const results = await Promise.allSettled([
    (async () => {
      if (testServer) {
        console.log("Stopping test server...")
        await testServer.stop()
        testServer = null
      }
    })(),
    cleanupIsolatedTestTemplate(),
    ...[...liveCloneCleanups].map((cleanup) => cleanup()),
  ])
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
  if (errors.length) throw new AggregateError(errors, "Test resource teardown failed")
}, 120_000)

import { beforeAll, afterAll, setDefaultTimeout } from "bun:test"
import { startTestServer, type TestServer } from "./test-server"

setDefaultTimeout(30_000)

let testServer: TestServer | null = null

export function getBaseUrl(): string {
  if (!testServer) {
    throw new Error("Test server not started. Ensure setup.ts is loaded via --preload")
  }
  return testServer.url
}

beforeAll(async () => {
  testServer = await startTestServer()
  process.env.TEST_BASE_URL = testServer.url
  process.env.TEST_INTERNAL_API_KEY = testServer.internalApiKey
  console.log(`Control-plane test server started at ${testServer.url}`)
})

afterAll(async () => {
  if (testServer) {
    console.log("Stopping control-plane test server...")
    await testServer.stop()
    testServer = null
  }
})

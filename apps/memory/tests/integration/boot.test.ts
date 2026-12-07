import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer } from "node:net"
import { resolve } from "node:path"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { createTestDatabase } from "../database"

const SERVICE_ROOT = resolve(import.meta.dir, "../..")
const READY_TIMEOUT_MS = 20_000

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      if (!address || typeof address === "string") return reject(new Error("No port assigned"))
      probe.close(() => resolvePort(address.port))
    })
  })
}

async function waitForReady(url: string, child: Bun.Subprocess): Promise<Response> {
  const deadline = Date.now() + READY_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Service exited with ${child.exitCode} before it was ready`)
    const response = await fetch(url).catch(() => null)
    if (response?.status === 200) return response
    await Bun.sleep(100)
  }
  throw new Error(`Service not ready within ${READY_TIMEOUT_MS}ms`)
}

describe("memory service boot", () => {
  let db: TestDatabase

  beforeAll(async () => {
    db = await createTestDatabase("boot")
  })

  afterAll(async () => {
    await db?.cleanup()
  })

  test("boots on an empty database with stub AI, answers /readyz and /health, and exits 0 on SIGTERM", async () => {
    const port = await freePort()
    const child = Bun.spawn(["bun", "src/index.ts"], {
      cwd: SERVICE_ROOT,
      env: { ...process.env, DATABASE_URL: db.connectionString, PORT: String(port), USE_STUB_AI: "true" },
      stdout: "ignore",
      stderr: "pipe",
    })
    await expectReadyThenCleanExit(port, child)
  })

  const languagePaths = (modelId: string) =>
    Object.fromEntries(
      [
        "boundary-extraction",
        "memo:classifier",
        "memo:memorizer",
        "memo:reranker",
        "search:expansion",
        "search:refine",
      ].map((path) => [path, { modelId }])
    )
  const embedding = { modelId: "openai:text-embedding-3-small" }
  const directEnv = (
    port: number,
    keys: Record<string, string>,
    overrides: Record<string, { modelId: string; temperature?: number }> = {
      ...languagePaths("anthropic:claude-haiku-5-5"),
      decisions: { modelId: "typesafe:jev-1.13.0" },
      embedding,
    }
  ) => ({
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DATABASE_URL: db.connectionString,
    PORT: String(port),
    USE_STUB_AI: "false",
    ...keys,
    MEMORY_MODEL_OVERRIDES: JSON.stringify(overrides),
  })
  const directKeys = {
    ANTHROPIC_API_KEY: "synthetic-anthropic-key-never-sent",
    TYPESAFE_API_KEY: "synthetic-typesafe-key-never-sent",
    OPENAI_API_KEY: "synthetic-openai-key-never-sent",
  }
  test("boots with no OpenRouter key on the three direct providers' keys", async () => {
    const port = await freePort()
    const child = Bun.spawn(["bun", "src/index.ts"], {
      cwd: SERVICE_ROOT,
      env: directEnv(port, directKeys),
      stdout: "ignore",
      stderr: "pipe",
    })
    await expectReadyThenCleanExit(port, child)
  })

  test("refuses to boot when a direct key is missing, naming the path and the variable", async () => {
    const { TYPESAFE_API_KEY: _typesafe, ...withoutTypesafe } = directKeys
    const child = Bun.spawn(["bun", "src/index.ts"], {
      cwd: SERVICE_ROOT,
      env: directEnv(await freePort(), withoutTypesafe),
      stdout: "pipe",
      stderr: "pipe",
    })
    const exitCode = await child.exited
    const output = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text())
    expect({
      exitCode,
      namesPathAndKey: output.includes(`"decisions" runs typesafe:jev-1.13.0, which needs TYPESAFE_API_KEY`),
    }).toEqual({
      exitCode: 1,
      namesPathAndKey: true,
    })
  })

  test("refuses to boot when a path sets a temperature for a model that takes none", async () => {
    const child = Bun.spawn(["bun", "src/index.ts"], {
      cwd: SERVICE_ROOT,
      env: directEnv(await freePort(), directKeys, {
        ...languagePaths("openai:gpt-6-luna"),
        "memo:memorizer": { modelId: "openai:gpt-6-luna", temperature: 0.2 },
        decisions: { modelId: "openai:gpt-6-luna" },
        embedding,
      }),
      stdout: "pipe",
      stderr: "pipe",
    })
    const exitCode = await child.exited
    const output = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text())
    expect({
      exitCode,
      namesPathAndModel: output.includes(`"memo:memorizer" sets a temperature, which openai:gpt-6-luna does not take`),
    }).toEqual({
      exitCode: 1,
      namesPathAndModel: true,
    })
  })

  test("boots on an OpenAI key alone with a language model on the decisions path", async () => {
    const port = await freePort()
    const child = Bun.spawn(["bun", "src/index.ts"], {
      cwd: SERVICE_ROOT,
      env: directEnv(
        port,
        { OPENAI_API_KEY: directKeys.OPENAI_API_KEY },
        {
          ...languagePaths("openai:gpt-6-luna"),
          decisions: { modelId: "openai:gpt-6-luna" },
          embedding,
        }
      ),
      stdout: "ignore",
      stderr: "pipe",
    })
    await expectReadyThenCleanExit(port, child)
  })
})

async function expectReadyThenCleanExit(port: number, child: Bun.Subprocess<"ignore", "ignore", "pipe">) {
  try {
    const ready = await waitForReady(`http://127.0.0.1:${port}/readyz`, child)
    const health = await fetch(`http://127.0.0.1:${port}/health`)
    expect({ ready: await ready.json(), health: { status: health.status, body: await health.json() } }).toEqual({
      ready: { status: "ok" },
      health: { status: 200, body: { status: "ok" } },
    })

    child.kill("SIGTERM")
    expect(await child.exited).toBe(0)
  } catch (error) {
    child.kill("SIGKILL")
    console.error(await new Response(child.stderr).text())
    throw error
  }
}

import { afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { UsageError } from "../output"
import { loadMemoryConfig, memoryConfigPath } from "./config"

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "memory-config-"))
  mkdirSync(join(home, ".threa"))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

const FILE = { baseUrl: "https://memory.example.com", apiKey: "mem_pk_file", workspaceId: "ws_file" }

function writeConfig(path: string, body: unknown, mode = 0o600): void {
  writeFileSync(path, JSON.stringify(body))
  chmodSync(path, mode)
}

function failureOf(
  env: NodeJS.ProcessEnv,
  platform?: NodeJS.Platform
): { name: string; code: string; message: string } {
  try {
    loadMemoryConfig(env, platform)
  } catch (error) {
    const usage = error as UsageError
    return { name: usage.name, code: usage.code, message: usage.message }
  }
  throw new Error("expected loadMemoryConfig to throw")
}

test("env wins over ~/.threa/memory.json per setting, and the file fills what env leaves out", () => {
  writeConfig(join(home, ".threa", "memory.json"), FILE)

  expect(loadMemoryConfig({ HOME: home, MEMORY_API_KEY: "mem_pk_env" })).toEqual({
    baseUrl: "https://memory.example.com",
    apiKey: "mem_pk_env",
    workspaceId: "ws_file",
  })
})

test("MEMORY_CONFIG names the file in place of ~/.threa/memory.json; a missing one is refused", () => {
  const custom = join(home, "custom.json")
  writeConfig(custom, { ...FILE, apiKey: "mem_pk_custom" })
  writeConfig(join(home, ".threa", "memory.json"), FILE)

  expect({
    path: memoryConfigPath({ HOME: home, MEMORY_CONFIG: custom }),
    config: loadMemoryConfig({ HOME: home, MEMORY_CONFIG: custom }),
    missing: failureOf({ HOME: home, MEMORY_CONFIG: join(home, "nope.json") }).code,
  }).toEqual({ path: custom, config: { ...FILE, apiKey: "mem_pk_custom" }, missing: "CONFIG" })
})

test.each([0o644, 0o640])("a config file readable by group or others (mode %o) is refused", (mode) => {
  const path = join(home, ".threa", "memory.json")
  writeConfig(path, FILE, mode)
  // Windows stats every file as 0o666 whatever chmod asked for, so the expected mode is read back.
  const stored = statSync(path).mode & 0o777

  expect(failureOf({ HOME: home }, "linux")).toEqual({
    name: "UsageError",
    code: "CONFIG",
    message: `[memory] Config file ${path} holds an API key and is readable by other users (mode ${stored.toString(8)}). Run: chmod 600 ${path}`,
  })
})

test("a readable-by-others file is ignored when env supplies every setting", () => {
  writeConfig(join(home, ".threa", "memory.json"), FILE, 0o644)
  const env = {
    HOME: home,
    MEMORY_BASE_URL: "https://memory.example.com",
    MEMORY_API_KEY: "mem_pk_env",
    MEMORY_WORKSPACE_ID: "ws_env",
  }

  expect(loadMemoryConfig(env)).toEqual({
    baseUrl: "https://memory.example.com",
    apiKey: "mem_pk_env",
    workspaceId: "ws_env",
  })
})

test("a default config file that exists but cannot be read is refused, not taken as no file", () => {
  const dir = join(home, ".threa")
  const path = join(dir, "memory.json")
  symlinkSync(path, path)
  const loop = failureOf({ HOME: home })
  rmSync(path)
  writeConfig(path, FILE)
  chmodSync(dir, 0o000)
  const denied = failureOf({ HOME: home })
  chmodSync(dir, 0o700)

  expect({ loop, denied }).toEqual({
    loop: {
      name: "UsageError",
      code: "CONFIG",
      message: `[memory] Config file ${path} exists but could not be read (ELOOP). Check its permissions.`,
    },
    denied: {
      name: "UsageError",
      code: "CONFIG",
      message: `[memory] Config file ${path} exists but could not be read (EACCES). Check its permissions.`,
    },
  })
})

test("on Windows, where mode bits cannot be set, the file is read whatever its mode", () => {
  writeConfig(join(home, ".threa", "memory.json"), FILE, 0o644)

  expect(loadMemoryConfig({ HOME: home }, "win32")).toEqual(FILE)
})

test("nothing configured names all three settings", () => {
  expect(failureOf({ HOME: home }).message).toBe(
    "[memory] Missing required config: MEMORY_BASE_URL, MEMORY_API_KEY, MEMORY_WORKSPACE_ID."
  )
})

test("a self-hosted https host and http on localhost are accepted; plain http elsewhere is refused", () => {
  const env = (baseUrl: string) => ({
    HOME: home,
    MEMORY_BASE_URL: baseUrl,
    MEMORY_API_KEY: "mem_pk_x",
    MEMORY_WORKSPACE_ID: "ws_x",
  })

  expect({
    selfHosted: loadMemoryConfig(env("https://memory.internal.example")).baseUrl,
    laptop: loadMemoryConfig(env("http://localhost:3030")).baseUrl,
    plaintext: failureOf(env("http://memory.internal.example")).code,
  }).toEqual({ selfHosted: "https://memory.internal.example", laptop: "http://localhost:3030", plaintext: "CONFIG" })
})

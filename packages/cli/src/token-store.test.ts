import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { TokenStore } from "./token-store"

let dir: string

type Child = {
  exitCode: number | null
  exited: Promise<number>
  kill(signal?: NodeJS.Signals): void
  stderrText: Promise<string>
  stdoutText: Promise<string>
}

const children = new Set<Child>()

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "threa-token-store-"))
})

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null) child.kill("SIGKILL")
  }
  await Promise.all([...children].map((child) => child.exited))
  children.clear()
  rmSync(dir, { recursive: true, force: true })
})

test("set persists a token that a fresh store instance loads back", () => {
  const path = join(dir, "state.json")
  new TokenStore(path).set("ws_1", "dlg_1", "tok_a")

  expect(new TokenStore(path).get("ws_1", "dlg_1")).toBe("tok_a")
})

test("deleteIfMatches preserves a replacement token", () => {
  const path = join(dir, "state.json")
  const store = new TokenStore(path)
  store.set("ws_1", "dlg_1", "tok_old")
  store.set("ws_1", "dlg_1", "tok_new")

  expect(store.deleteIfMatches("ws_1", "dlg_1", "tok_old")).toBe(false)
  expect(store.get("ws_1", "dlg_1")).toBe("tok_new")
  expect(store.deleteIfMatches("ws_1", "dlg_1", "tok_new")).toBe(true)
  expect(store.get("ws_1", "dlg_1")).toBeUndefined()
})

test("deleteIfMatches reloads under lock so another store's replacement survives", () => {
  const path = join(dir, "state.json")
  const releasingStore = new TokenStore(path)
  releasingStore.set("ws_1", "dlg_1", "tok_old")
  expect(releasingStore.get("ws_1", "dlg_1")).toBe("tok_old")

  new TokenStore(path).set("ws_1", "dlg_1", "tok_new")

  expect(releasingStore.deleteIfMatches("ws_1", "dlg_1", "tok_old")).toBe(false)
  expect(new TokenStore(path).get("ws_1", "dlg_1")).toBe("tok_new")
})

test("an explicit old token compare-delete cannot remove another store's replacement", () => {
  const path = join(dir, "state.json")
  const releaseStore = new TokenStore(path)
  new TokenStore(path).set("ws_1", "dlg_1", "tok_new")

  expect(releaseStore.deleteIfMatches("ws_1", "dlg_1", "tok_explicit_old")).toBe(false)
  expect(new TokenStore(path).get("ws_1", "dlg_1")).toBe("tok_new")
})

test("mutations from stale store instances preserve unrelated tokens", () => {
  const path = join(dir, "state.json")
  const first = new TokenStore(path)
  const second = new TokenStore(path)
  first.set("ws_1", "dlg_1", "tok_a")
  second.set("ws_1", "dlg_2", "tok_b")
  first.set("ws_2", "dlg_3", "tok_c")

  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
    claimTokens: { ws_1: { dlg_1: "tok_a", dlg_2: "tok_b" }, ws_2: { dlg_3: "tok_c" } },
  })
})

const moduleUrl = pathToFileURL(join(import.meta.dir, "token-store.ts")).href

async function waitForFile(path: string, child: Child): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!existsSync(path)) {
    if (child.exitCode !== null) {
      throw new Error(`child exited before creating ${path}: ${await child.stderrText}`)
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`)
    await Bun.sleep(5)
  }
}

function spawnChild(args: string[]): Child {
  const process = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" })
  const child: Child = {
    get exitCode() {
      return process.exitCode
    },
    exited: process.exited,
    kill: (signal) => process.kill(signal),
    stderrText: new Response(process.stderr).text(),
    stdoutText: new Response(process.stdout).text(),
  }
  children.add(child)
  return child
}

function spawnHolder(path: string, ready: string): Child {
  return spawnChild([
    process.execPath,
    "-e",
    `import { writeFileSync } from "node:fs";
       import { TokenStore } from ${JSON.stringify(moduleUrl)};
       const [path, ready] = process.argv.slice(1);
       const unlock = new TokenStore(path).lock();
       writeFileSync(ready, "");
       while (!(await Bun.file(ready + ".release").exists())) await Bun.sleep(5);
       unlock();`,
    path,
    ready,
  ])
}

function spawnSet(path: string, delegationId: string, token: string): Child {
  return spawnChild([
    process.execPath,
    "-e",
    `import { TokenStore } from ${JSON.stringify(moduleUrl)};
       const [path, delegationId, token] = process.argv.slice(1);
       new TokenStore(path).set("ws_1", delegationId, token);`,
    path,
    delegationId,
    token,
  ])
}

function spawnTimedSet(path: string): Child {
  return spawnChild([
    process.execPath,
    "-e",
    `import { TokenStore } from ${JSON.stringify(moduleUrl)};
     const started = Date.now();
     try {
       new TokenStore(process.argv[1]).set("ws_1", "dlg_timeout", "tok_timeout");
     } catch {
       console.log(Date.now() - started);
       process.exit(1);
     }`,
    path,
  ])
}

test("a child transaction blocks another mutation until release", async () => {
  const path = join(dir, "state.json")
  const ready = join(dir, "owner-ready")
  const owner = spawnHolder(path, ready)
  try {
    await waitForFile(ready, owner)
    const waiter = spawnSet(path, "dlg_1", "tok_1")
    await Bun.sleep(100)
    expect(waiter.exitCode).toBeNull()

    writeFileSync(`${ready}.release`, "")
    await Promise.all([owner.exited, waiter.exited])
    expect(waiter.exitCode).toBe(0)
    expect(new TokenStore(path).get("ws_1", "dlg_1")).toBe("tok_1")
  } finally {
    if (owner.exitCode === null) owner.kill("SIGKILL")
    await owner.exited
  }
})

test("killing a holder releases the OS lock and concurrent recoverers preserve every token", async () => {
  const path = join(dir, "state.json")
  const ready = join(dir, "owner-ready")
  const owner = spawnHolder(path, ready)
  const recoverers: Child[] = []
  try {
    await waitForFile(ready, owner)
    owner.kill("SIGKILL")
    await owner.exited

    recoverers.push(...Array.from({ length: 4 }, (_, index) => spawnSet(path, `dlg_${index}`, `tok_${index}`)))
    await Promise.all(recoverers.map((child) => child.exited))
    expect(recoverers.map((child) => child.exitCode)).toEqual([0, 0, 0, 0])
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      claimTokens: { ws_1: { dlg_0: "tok_0", dlg_1: "tok_1", dlg_2: "tok_2", dlg_3: "tok_3" } },
    })
  } finally {
    for (const child of [owner, ...recoverers]) {
      if (child.exitCode === null) child.kill("SIGKILL")
    }
    await Promise.all([owner, ...recoverers].map((child) => child.exited))
  }
}, 10_000)

test("lock timeout is bounded and the failed acquisition closes cleanly", async () => {
  const path = join(dir, "state.json")
  const ready = join(dir, "owner-ready")
  const owner = spawnHolder(path, ready)
  try {
    await waitForFile(ready, owner)
    const timedOut = spawnTimedSet(path)
    await timedOut.exited
    const elapsed = Number(await timedOut.stdoutText)
    expect(timedOut.exitCode).not.toBe(0)
    expect(elapsed).toBeGreaterThanOrEqual(4_000)
    expect(elapsed).toBeLessThan(8_000)

    writeFileSync(`${ready}.release`, "")
    await owner.exited
    new TokenStore(path).set("ws_1", "dlg_after", "tok_after")
    expect(new TokenStore(path).get("ws_1", "dlg_after")).toBe("tok_after")
  } finally {
    if (owner.exitCode === null) owner.kill("SIGKILL")
    await owner.exited
  }
}, 20_000)

test("a corrupt state file warns once on stderr and starts empty rather than throwing", () => {
  const path = join(dir, "state.json")
  writeFileSync(path, "{ not json")
  const warn = spyOn(process.stderr, "write").mockImplementation(() => true)

  try {
    const store = new TokenStore(path)
    expect(store.get("ws_1", "dlg_1")).toBeUndefined()
    expect(store.get("ws_1", "dlg_2")).toBeUndefined()
    const warnings = warn.mock.calls.filter((c) => String(c[0]).includes("corrupt"))
    expect(warnings.length).toBe(1)
  } finally {
    warn.mockRestore()
  }
})

test("the persisted file is written with 0600 permissions", () => {
  const path = join(dir, "state.json")
  new TokenStore(path).set("ws_1", "dlg_1", "tok_a")

  expect(existsSync(path)).toBe(true)
  expect(statSync(path).mode & 0o777).toBe(0o600)
})

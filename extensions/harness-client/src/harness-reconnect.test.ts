import { describe, expect, it, mock } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import {
  harnessReconnectAvailable,
  prepareHarnessClear,
  prepareHarnessDone,
  prepareHarnessReconnect,
  prepareHarnessSpawn,
} from "./harness-reconnect"
import { writeSpawnBrief } from "./spawn-command"

const filesystem = (events: unknown[]) => ({
  mkdir: (path: string, options: unknown) => events.push(["mkdir", path, options]),
  open: (path: string, flags: string, mode: number) => {
    events.push(["open", path, flags, mode])
    return 41
  },
  chmod: (path: string, mode: number) => events.push(["chmod", path, mode]),
  close: (fd: number) => events.push(["close", fd]),
  appendFile: (path: string, data: string, options: unknown) => events.push(["appendFile", path, data, options]),
})

describe("prepareHarnessReconnect", () => {
  it("reports availability only for the exact harness entrypoint", () => {
    expect(
      harnessReconnectAvailable({ entrypoint: "/exact/harnessd.ts", exists: (path) => path === "/exact/harnessd.ts" })
    ).toBe(true)
    expect(harnessReconnectAvailable({ entrypoint: "/missing/harnessd.ts", exists: () => false })).toBe(false)
  })

  it("starts detached with exact routing and private append-log stdio", () => {
    const events: unknown[] = []
    const unref = mock(() => events.push(["unref"]))
    const spawn = mock((...args: unknown[]) => {
      events.push(["spawn", ...args])
      return { on: () => undefined, unref }
    })
    const start = prepareHarnessReconnect("runtime_exact", "stream_exact", {
      force: true,
      entrypoint: "/repo/harnessd.ts",
      bunExecutable: "/bun",
      logPath: "/private/harnessd/reconnect.log",
      exists: () => true,
      fs: filesystem(events),
      spawn: spawn as never,
    })

    expect(events).toEqual([])
    start()
    expect(events).toEqual([
      ["mkdir", "/private/harnessd", { recursive: true, mode: 0o700 }],
      ["chmod", "/private/harnessd", 0o700],
      ["open", "/private/harnessd/reconnect.log", "a", 0o600],
      ["chmod", "/private/harnessd/reconnect.log", 0o600],
      [
        "spawn",
        "/bun",
        ["/repo/harnessd.ts", "reconnect", "runtime_exact", "--root-stream-id", "stream_exact", "--force"],
        { detached: true, stdio: ["ignore", 41, 41] },
      ],
      ["unref"],
      ["close", 41],
    ])
    expect(() => start()).toThrow("already started")
  })

  it("logs a sanitized asynchronous spawn error without crashing after acknowledgement", async () => {
    const events: unknown[] = []
    let emitError: ((error: Error & { code?: unknown }) => void) | undefined
    const start = prepareHarnessReconnect("runtime_secret", "stream_secret", {
      entrypoint: "/secret/harnessd.ts",
      bunExecutable: "/secret/bun",
      logPath: "/logs/reconnect.log",
      exists: () => true,
      fs: filesystem(events),
      spawn: (() => ({
        on: (_event: "error", listener: typeof emitError) => {
          emitError = listener
        },
        unref: () => undefined,
      })) as never,
    })

    start()
    queueMicrotask(() => emitError?.(Object.assign(new Error("/secret/bun runtime_secret"), { code: "ENOENT" })))
    await Promise.resolve()

    expect(events.slice(-2)).toEqual([
      ["close", 41],
      ["appendFile", "/logs/reconnect.log", "Harness reconnect launch failed (ENOENT)\n", { mode: 0o600 }],
    ])
    expect(JSON.stringify(events)).not.toContain("runtime_secret")
  })

  it("closes the parent log fd when spawn fails", () => {
    const events: unknown[] = []
    const start = prepareHarnessReconnect("runtime", "root", {
      entrypoint: "/harnessd.ts",
      logPath: "/logs/reconnect.log",
      exists: () => true,
      fs: filesystem(events),
      spawn: (() => {
        throw new Error("spawn failed")
      }) as never,
    })
    expect(() => start()).toThrow("spawn failed")
    expect(events.at(-1)).toEqual(["close", 41])
  })
})

describe("prepareHarnessClear", () => {
  it("starts detached with the bare clear routing and private append-log stdio", () => {
    const events: unknown[] = []
    const unref = mock(() => events.push(["unref"]))
    const spawn = mock((...args: unknown[]) => {
      events.push(["spawn", ...args])
      return { on: () => undefined, unref }
    })
    const start = prepareHarnessClear("runtime_exact", {
      entrypoint: "/repo/harnessd.ts",
      bunExecutable: "/bun",
      logPath: "/private/harnessd/clear.log",
      exists: () => true,
      fs: filesystem(events),
      spawn: spawn as never,
    })

    expect(events).toEqual([])
    start()
    expect(events).toEqual([
      ["mkdir", "/private/harnessd", { recursive: true, mode: 0o700 }],
      ["chmod", "/private/harnessd", 0o700],
      ["open", "/private/harnessd/clear.log", "a", 0o600],
      ["chmod", "/private/harnessd/clear.log", 0o600],
      ["spawn", "/bun", ["/repo/harnessd.ts", "clear", "runtime_exact"], { detached: true, stdio: ["ignore", 41, 41] }],
      ["unref"],
      ["close", 41],
    ])
    expect(() => start()).toThrow("already started")
  })
})

describe("prepareHarnessSpawn", () => {
  const spec = {
    runtime: "claude" as const,
    name: "fix sidebar",
    rootStreamId: "stream_exact",
    anchorId: "evt_exact",
  }

  it("starts detached with the attach routing and its own private append log", () => {
    const events: unknown[] = []
    const unref = mock(() => events.push(["unref"]))
    const spawn = mock((...args: unknown[]) => {
      events.push(["spawn", ...args])
      return { on: () => undefined, unref }
    })
    const start = prepareHarnessSpawn(spec, {
      entrypoint: "/repo/harnessd.ts",
      bunExecutable: "/bun",
      logPath: "/private/harnessd/spawn.log",
      exists: () => true,
      fs: filesystem(events),
      spawn: spawn as never,
    })

    expect(events).toEqual([])
    start()
    expect(events).toEqual([
      ["mkdir", "/private/harnessd", { recursive: true, mode: 0o700 }],
      ["chmod", "/private/harnessd", 0o700],
      ["open", "/private/harnessd/spawn.log", "a", 0o600],
      ["chmod", "/private/harnessd/spawn.log", 0o600],
      [
        "spawn",
        "/bun",
        [
          "/repo/harnessd.ts",
          "spawn",
          "claude",
          "--name",
          "fix sidebar",
          "--attach",
          "stream_exact",
          "--anchor",
          "evt_exact",
        ],
        { detached: true, stdio: ["ignore", 41, 41] },
      ],
      ["unref"],
      ["close", 41],
    ])
    expect(() => start()).toThrow("already started")
  })

  it("deletes the brief when the launch fails after the child was handed off", () => {
    const dir = mkdtempSync(join(tmpdir(), "threa-brief-"))
    const briefFile = writeSpawnBrief("the prompt", { dir })
    let onError: ((error: Error & { code?: unknown }) => void) | undefined
    const spawn = mock(() => ({
      on: (_event: "error", listener: (error: Error & { code?: unknown }) => void) => {
        onError = listener
      },
      unref: () => undefined,
    }))
    prepareHarnessSpawn(
      { ...spec, briefFile },
      {
        entrypoint: "/repo/harnessd.ts",
        bunExecutable: "/bun",
        logPath: join(dir, "spawn.log"),
        exists: () => true,
        fs: filesystem([]),
        spawn: spawn as never,
      }
    )()

    expect(existsSync(briefFile)).toBe(true)
    onError?.(Object.assign(new Error("spawn /bun ENOENT"), { code: "ENOENT" }))
    expect(existsSync(briefFile)).toBe(false)
    rmSync(dir, { recursive: true, force: true })
  })
})

describe("prepareHarnessDone", () => {
  it("starts detached with the bare done routing and its own private append log", () => {
    const events: unknown[] = []
    const unref = mock(() => events.push(["unref"]))
    const spawn = mock((...args: unknown[]) => {
      events.push(["spawn", ...args])
      return { on: () => undefined, unref }
    })
    const start = prepareHarnessDone("runtime_exact", "stream_root", {
      entrypoint: "/repo/harnessd.ts",
      bunExecutable: "/bun",
      logPath: "/private/harnessd/done.log",
      exists: () => true,
      fs: filesystem(events),
      spawn: spawn as never,
    })

    expect(events).toEqual([])
    start()
    expect(events).toEqual([
      ["mkdir", "/private/harnessd", { recursive: true, mode: 0o700 }],
      ["chmod", "/private/harnessd", 0o700],
      ["open", "/private/harnessd/done.log", "a", 0o600],
      ["chmod", "/private/harnessd/done.log", 0o600],
      [
        "spawn",
        "/bun",
        ["/repo/harnessd.ts", "done", "runtime_exact", "--root-stream-id", "stream_root"],
        { detached: true, stdio: ["ignore", 41, 41] },
      ],
      ["unref"],
      ["close", 41],
    ])
    expect(() => start()).toThrow("already started")
  })

  it("passes the command claim file through and discards it when the launch itself fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-done-claim-"))
    const claimFile = join(dir, "claim.json")
    writeFileSync(claimFile, "{}")
    const events: unknown[] = []
    let emitError: ((error: Error & { code?: unknown }) => void) | undefined
    const start = prepareHarnessDone("runtime_exact", "stream_root", {
      claimFile,
      entrypoint: "/repo/harnessd.ts",
      bunExecutable: "/bun",
      logPath: "/private/harnessd/done.log",
      exists: () => true,
      fs: filesystem(events),
      spawn: ((_executable: string, args: string[]) => {
        events.push(["spawn", args])
        return {
          on: (_event: "error", listener: typeof emitError) => {
            emitError = listener
          },
          unref: () => undefined,
        }
      }) as never,
    })

    start()
    expect(events).toContainEqual([
      "spawn",
      ["/repo/harnessd.ts", "done", "runtime_exact", "--root-stream-id", "stream_root", "--claim-file", claimFile],
    ])
    expect(existsSync(claimFile)).toBe(true)
    queueMicrotask(() => emitError?.(Object.assign(new Error("boom"), { code: "ENOENT" })))
    await Promise.resolve()
    expect(existsSync(claimFile)).toBe(false)
  })
})

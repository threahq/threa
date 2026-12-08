import { describe, expect, spyOn, test } from "bun:test"
import * as commandRuntime from "./command-runtime"
import { StepBatcher, resolveConfig, runMentions, runScratchpad } from "./run"

describe("StepBatcher", () => {
  test("coalesces lines into serialized flushes, chunked at the frame cap, and reports send failures", async () => {
    const sent: number[] = []
    let inFlight = 0
    let peak = 0
    const errors: string[] = []
    const batcher = new StepBatcher({ flushMs: 10, onError: (_id, error) => errors.push(String(error)) })
    batcher.begin("binv_1", async (frames) => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 5))
      inFlight -= 1
      sent.push(frames.length)
      if (sent.length === 2) throw new Error("socket hiccup")
    })
    for (let i = 0; i < 120; i++) batcher.push("binv_1", `line ${i}`)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await batcher.finish("binv_1")
    expect(sent.reduce((a, b) => a + b, 0)).toBe(120)
    expect(Math.max(...sent)).toBeLessThanOrEqual(50)
    expect(peak).toBe(1)
    expect(errors).toEqual(["Error: socket hiccup"])
  })

  test("one stuck send blocks the whole process, later turns drop their lines at the deadline instead of starting more", async () => {
    const errors: string[] = []
    let calls = 0
    const stuck = async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 60_000))
    }
    const batcher = new StepBatcher({
      flushMs: 60_000,
      onError: (id, error) => errors.push(`${id}: ${(error as Error).message}`),
    })
    batcher.begin("binv_1", stuck)
    // The first 50 go out in the one stuck send; 570 more arrive, the cap keeps 500 of them.
    for (let i = 0; i < 620; i++) batcher.push("binv_1", `line ${i}`)
    expect(batcher.dropped.get("binv_1")).toBe(70)
    const started = Date.now()
    await batcher.finish("binv_1", 50)
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(calls).toBe(1)
    expect(errors).toEqual([`binv_1: ${70 + 500} trace lines dropped`])
    batcher.push("binv_1", "late")
    expect(batcher.dropped.has("binv_1")).toBe(false)

    let secondSends = 0
    batcher.begin("binv_2", async () => void (secondSends += 1))
    batcher.push("binv_2", "hello")
    await batcher.finish("binv_2", 50)
    expect(secondSends).toBe(0)
    expect(calls).toBe(1)
    expect(errors.at(-1)).toBe("binv_2: 1 trace lines dropped")
  })
})

describe("resolveConfig", () => {
  const deps = { cwd: "/tmp/project", log: () => undefined }

  test("--session widens the identity so two sessions share a directory, and the same name resumes", () => {
    const env = { THREA_WORKSPACE_ID: "ws_1", THREA_API_KEY: "threa_bk_x" }
    const base = resolveConfig({ kind: "run", command: ["agent"], mode: "scratchpad" }, { ...deps, env })
    const red = resolveConfig({ kind: "run", command: ["agent"], mode: "scratchpad", session: "red" }, { ...deps, env })
    const redAgain = resolveConfig(
      { kind: "run", command: ["agent"], mode: "scratchpad", session: "red" },
      { ...deps, env }
    )
    const blue = resolveConfig(
      { kind: "run", command: ["agent"], mode: "scratchpad", session: "blue" },
      { ...deps, env }
    )
    const ids = new Set([base.instanceId, red.instanceId, blue.instanceId])
    expect(ids.size).toBe(3)
    expect(red).toMatchObject({
      instanceId: redAgain.instanceId,
      runtimeSessionId: redAgain.runtimeSessionId,
      displayName: "agent (red) - project",
    })
    expect(blue.displayName).toBe("agent (blue) - project")
  })
})

describe("agent command env", () => {
  test("should withhold THREA_API_KEY from the agent command env when running a scratchpad or mentions", async () => {
    const constructed: commandRuntime.CommandRuntimeOptions[] = []
    const runtimeModule = commandRuntime as unknown as {
      CommandRuntime: (options: commandRuntime.CommandRuntimeOptions) => never
    }
    const spy = spyOn(runtimeModule, "CommandRuntime").mockImplementation((options) => {
      constructed.push(options)
      throw new Error("stop after the runtime is built")
    })
    try {
      const deps = {
        env: { THREA_WORKSPACE_ID: "ws_1", THREA_API_KEY: "threa_bk_x", PATH: "/usr/bin" },
        cwd: "/tmp/project",
        log: () => undefined,
      }
      await runScratchpad({ kind: "run", command: ["agent"], mode: "scratchpad" }, deps).catch(() => undefined)
      await runMentions({ kind: "run", command: ["agent"], mode: "mention" }, deps).catch(() => undefined)
    } finally {
      spy.mockRestore()
    }

    expect(constructed.map(({ env }) => env)).toEqual([
      { THREA_WORKSPACE_ID: "ws_1", PATH: "/usr/bin" },
      { THREA_WORKSPACE_ID: "ws_1", PATH: "/usr/bin" },
    ])
  })
})

import { describe, expect, test } from "bun:test"

import { DormantLink } from "./dormant-link"

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

const MINUTE = 60_000

function harness(
  options: {
    revive?: (rootStreamId: string) => Promise<void>
    windDown?: () => Promise<void>
    holdPresence?: () => Promise<void>
    stops?: boolean
    target?: string
  } = {}
) {
  const state = {
    archived: true,
    revived: [] as string[],
    watchers: 0,
    open: 0,
    logs: [] as string[],
    busy: false,
    now: 0,
    events: [] as string[],
  }
  let nudge: (runtimeSessionId?: string) => void = () => {}
  let check: Promise<boolean> | undefined
  const { stops } = options
  const link = new DormantLink({
    runtimeSessionId: "rts_ours",
    watch: (onNudge) => {
      nudge = onNudge
      state.watchers += 1
      state.open += 1
      return { disconnect: () => void (state.open -= 1) }
    },
    isArchived: async () => (check ? check : state.archived),
    revive: async (rootStreamId) => {
      await options.revive?.(rootStreamId)
      state.revived.push(rootStreamId)
      state.events.push("revived")
    },
    isBusy: () => state.busy,
    windDownTarget: () => options.target,
    windDown: async () => {
      await options.windDown?.()
      state.events.push("wound down")
    },
    holdPresence: async () => {
      await options.holdPresence?.()
      state.events.push("held")
    },
    ...(stops === undefined
      ? {}
      : {
          stopAfterWindDown: (rootStreamId: string) => {
            state.events.push(`stopping on ${rootStreamId}`)
            return stops
          },
        }),
    archivedWhileIdle: (rootStreamId) => {
      state.events.push(`archived ${rootStreamId}`)
      link.sleep(rootStreamId)
    },
    idleAfterMs: 90 * MINUTE,
    now: () => state.now,
    log: (message) => state.logs.push(message),
  })
  return {
    link,
    state,
    nudge: async (runtimeSessionId?: string) => {
      nudge(runtimeSessionId)
      await tick()
    },
    holdCheck: (pending: Promise<boolean> | undefined) => (check = pending),
  }
}

describe("DormantLink", () => {
  test("links the scratchpad again once it is restored, passing over pushes for other sessions", async () => {
    const { link, state, nudge } = harness()
    link.sleep("stream_root")

    await nudge()
    await nudge("rts_ours")
    state.archived = false
    await nudge("rts_other")
    const beforeRestore = [...state.revived]
    await nudge("rts_ours")
    await nudge("rts_ours")

    expect({ beforeRestore, revived: state.revived, open: state.open }).toEqual({
      beforeRestore: [],
      revived: ["stream_root"],
      open: 0,
    })
  })

  test("a restore that lands while an earlier check is running is not lost", async () => {
    const { link, state, nudge, holdCheck } = harness()
    link.sleep("stream_root")
    const check = deferred<boolean>()
    holdCheck(check.promise)

    await nudge()
    holdCheck(undefined)
    state.archived = false
    await nudge("rts_ours")
    check.resolve(true)
    await tick()

    expect(state.revived).toEqual(["stream_root"])
  })

  test("a failed relink keeps watching and retries on the next message", async () => {
    let attempts = 0
    const { link, state, nudge } = harness({
      revive: async () => {
        attempts += 1
        if (attempts === 1) throw new Error("409 SCRATCHPAD_ARCHIVED")
      },
    })
    link.sleep("stream_root")
    state.archived = false

    await nudge("rts_ours")
    const afterFailure = { revived: [...state.revived], open: state.open }
    await nudge("rts_ours")

    expect({ afterFailure, revived: state.revived, open: state.open, watchers: state.watchers }).toEqual({
      afterFailure: { revived: [], open: 1 },
      revived: ["stream_root"],
      open: 0,
      watchers: 1,
    })
  })

  test("should hold an idle session's presence and link it again when work names it, not another session", async () => {
    const { link, state, nudge } = harness({ target: "stream_root" })
    state.archived = false

    state.now = 89 * MINUTE
    await link.tick()
    const beforeWindow = [...state.events]
    state.now = 90 * MINUTE
    await link.tick()
    const beforeSubscribed = [...state.events]
    await nudge()
    state.now = 91 * MINUTE
    await link.tick()
    await nudge("rts_other")
    const beforeMessage = { events: [...state.events], open: state.open }
    await nudge("rts_ours")
    state.now = 180 * MINUTE
    await link.tick()

    expect({ beforeWindow, beforeSubscribed, beforeMessage, events: state.events, open: state.open }).toEqual({
      beforeWindow: [],
      beforeSubscribed: [],
      beforeMessage: { events: ["wound down", "held", "held"], open: 1 },
      events: ["wound down", "held", "held", "revived"],
      open: 0,
    })
  })

  test("should link an idle session when its watcher reconnects, and wind it down on the next tick when nothing was queued", async () => {
    const { link, state, nudge } = harness({ target: "stream_root" })
    state.archived = false
    state.now = 90 * MINUTE
    await link.tick()
    await nudge()

    await nudge()
    const afterReconnect = { events: [...state.events], open: state.open }
    state.now = 91 * MINUTE
    await link.tick()
    await nudge()

    expect({ afterReconnect, events: state.events, open: state.open }).toEqual({
      afterReconnect: { events: ["wound down", "held", "revived"], open: 0 },
      events: ["wound down", "held", "revived", "wound down", "held"],
      open: 1,
    })
  })

  test("should stay linked after a watcher reconnect when the link claimed a turn", async () => {
    const { link, state, nudge } = harness({ target: "stream_root" })
    state.archived = false
    state.now = 90 * MINUTE
    await link.tick()
    await nudge()

    await nudge()
    state.now = 91 * MINUTE
    link.touch()
    await link.tick()

    expect({ events: state.events, open: state.open }).toEqual({
      events: ["wound down", "held", "revived"],
      open: 0,
    })
  })

  test("an idle session whose scratchpad is archived stops holding presence and waits for the restore", async () => {
    const { link, state, nudge } = harness({ target: "stream_root" })
    state.archived = false
    state.now = 90 * MINUTE
    await link.tick()
    await nudge()
    state.archived = true
    state.now = 91 * MINUTE
    await link.tick()
    await link.tick()
    state.archived = false
    await nudge()

    expect(state.events).toEqual(["wound down", "held", "archived stream_root", "revived"])
  })

  test("a wake that starts while an idle archive check is out keeps the session, whatever that check saw", async () => {
    const linking = deferred<void>()
    const { link, state, nudge, holdCheck } = harness({ target: "stream_root", revive: () => linking.promise })
    state.archived = false
    state.now = 90 * MINUTE
    await link.tick()
    await nudge()
    const stale = deferred<boolean>()
    holdCheck(stale.promise)
    state.now = 91 * MINUTE
    const ticking = link.tick()
    await tick()
    holdCheck(undefined)
    await nudge("rts_ours")
    stale.resolve(true)
    await ticking
    linking.resolve()
    await tick()

    expect(state.events).toEqual(["wound down", "held", "revived"])
  })

  test("a message during the wind-down waits for it before linking again", async () => {
    const shutdown = deferred<void>()
    const { link, state, nudge } = harness({ target: "stream_root", windDown: () => shutdown.promise })
    state.archived = false
    state.now = 90 * MINUTE

    await link.tick()
    await nudge()
    await nudge("rts_ours")
    const whileShuttingDown = [...state.events]
    shutdown.resolve()
    await tick()

    expect({ whileShuttingDown, events: state.events }).toEqual({
      whileShuttingDown: [],
      events: ["wound down", "held", "revived"],
    })
  })
})

describe("DormantLink stopping an idle session", () => {
  test("should stop after the wind-down without holding presence, and then not link again when work names it", async () => {
    const { link, state, nudge } = harness({ target: "stream_root", stops: true })
    state.archived = false
    state.now = 90 * MINUTE
    await link.tick()
    await nudge()

    state.now = 91 * MINUTE
    await link.tick()
    await nudge("rts_ours")
    const awake = await link.ensureAwake()

    expect({ events: state.events, open: state.open, awake }).toEqual({
      events: ["wound down", "stopping on stream_root"],
      open: 0,
      awake: false,
    })
  })

  test("should hold presence in-process and link again on a message when the stop is refused", async () => {
    const { link, state, nudge } = harness({ target: "stream_root", stops: false })
    state.archived = false
    state.now = 90 * MINUTE
    await link.tick()
    await nudge()

    state.now = 91 * MINUTE
    await link.tick()
    await nudge("rts_ours")

    expect(state.events).toEqual(["wound down", "stopping on stream_root", "held", "held", "revived"])
  })

  test("should not stop when a message arrives during the wind-down", async () => {
    const shutdown = deferred<void>()
    const { link, state, nudge } = harness({
      target: "stream_root",
      stops: true,
      windDown: () => shutdown.promise,
    })
    state.archived = false
    state.now = 90 * MINUTE

    await link.tick()
    await nudge()
    await nudge("rts_ours")
    shutdown.resolve()
    await tick()

    expect(state.events).toEqual(["wound down", "held", "revived"])
  })
})

test("should wake an idle link for adoption after its wind-down settles", async () => {
  const ending = deferred<void>()
  const { link, state, nudge } = harness({ target: "stream_root", windDown: () => ending.promise })
  state.archived = false
  state.now = 91 * MINUTE
  await link.tick()
  await nudge()
  const waking = link.ensureAwake()
  await tick()
  expect(state.revived).toEqual([])
  ending.resolve()
  expect(await waking).toBe(true)
  expect(state.events).toEqual(["wound down", "held", "revived"])
  await link.stop()
})

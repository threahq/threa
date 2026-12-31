import sqlite3InitModule from "@sqlite.org/sqlite-wasm"
import { sharedMessageSlotKey, type StreamEvent } from "@threahq/types"
import Dexie from "dexie"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { ThreaDatabase, accountDbName, db, type CachedStream } from "@/db/database"
import { appendPrefetch, deletePrefetches, queuedPrefetches, type PrefetchPayload } from "@/db/prefetch-inbox"
import { mirroredDatabases } from "@/db/sqlite-mirror/mirrored-databases"
import { createBus } from "@/db/sqlite-mirror/test-harness"
import { browserPrefetchStore, storePrefetch } from "./sw-bootstrap-prefetch"
import { drainPrefetchInbox } from "./sw-prefetch-inbox"

const WS = "ws_1"

async function hasPrefetches(dbName: string): Promise<boolean> {
  return (await queuedPrefetches(dbName)).length > 0
}
const FETCHED_AT = Date.now()
let streams = 0

const missingSlot = (messageId: string) => ({ type: "sharedMessage", state: "missing", messageId }) as const

function event(id: string, streamId: string, sequence: number, content: string): StreamEvent {
  return {
    id,
    streamId,
    sequence: String(sequence),
    eventType: "message_created",
    payload: { messageId: `msg_${id}`, contentMarkdown: content },
    actorId: "user_1",
    actorType: "user",
    createdAt: new Date(sequence * 1000).toISOString(),
  } as StreamEvent
}

function bootstrap(streamId: string, events: StreamEvent[], fetchedAt = FETCHED_AT): PrefetchPayload {
  return {
    kind: "streamBootstrap",
    workspaceId: WS,
    streamId,
    fetchedAt,
    bootstrap: {
      stream: { id: streamId },
      events,
      slots: { [sharedMessageSlotKey("msg_boot")]: missingSlot("msg_boot") },
    },
  }
}

function around(streamId: string, events: StreamEvent[], fetchedAt = FETCHED_AT): PrefetchPayload {
  return {
    kind: "eventsAround",
    workspaceId: WS,
    streamId,
    fetchedAt,
    around: { events, slots: { [sharedMessageSlotKey("msg_around")]: missingSlot("msg_around") } },
  }
}

function twoPrefetches(streamId: string): PrefetchPayload[] {
  return [
    bootstrap(streamId, [event(`${streamId}_1`, streamId, 1, "first"), event(`${streamId}_2`, streamId, 2, "draft")]),
    around(streamId, [event(`${streamId}_2`, streamId, 2, "edited"), event(`${streamId}_3`, streamId, 3, "third")]),
  ]
}

async function streamState(database: ThreaDatabase, streamId: string) {
  const key: [string, string] = [WS, streamId]
  return {
    events: await database.events.where("[workspaceId+streamId]").equals(key).sortBy("_sequenceNum"),
    slots: await database.slots.where("[workspaceId+streamId]").equals(key).sortBy("slotKey"),
    stream: await database.streams.get(key),
  }
}

const nextStream = () => `stream_inbox_${++streams}`

const owned: Array<() => void> = []
afterEach(() => {
  for (const cleanup of owned.splice(0)) cleanup()
})

describe("drainPrefetchInbox", () => {
  it("applies prefetches oldest first through the app's database and empties the inbox", async () => {
    const streamId = nextStream()
    for (const payload of twoPrefetches(streamId)) await appendPrefetch(db.name, payload)

    await drainPrefetchInbox(db)

    const { events, slots, stream } = await streamState(db, streamId)
    expect({
      events: events.map((e) => [e.id, (e.payload as { contentMarkdown: string }).contentMarkdown, e._cachedAt]),
      slots: slots.map((s) => s.slotKey),
      preview: stream?.lastMessagePreview?.content,
      queued: await hasPrefetches(db.name),
    }).toEqual({
      events: [
        [`${streamId}_1`, "first", FETCHED_AT],
        [`${streamId}_2`, "edited", FETCHED_AT],
        [`${streamId}_3`, "third", FETCHED_AT],
      ],
      slots: [sharedMessageSlotKey("msg_around"), sharedMessageSlotKey("msg_boot")].sort(),
      preview: "draft",
      queued: false,
    })
  })

  it("should preview the newest message that still exists when the last one was deleted", async () => {
    const streamId = nextStream()
    const deleted = event(`${streamId}_2`, streamId, 2, "")
    deleted.payload = { ...(deleted.payload as object), deletedAt: "2026-01-01T00:00:00.000Z" }
    await appendPrefetch(db.name, bootstrap(streamId, [event(`${streamId}_1`, streamId, 1, "still here"), deleted]))

    await drainPrefetchInbox(db)

    expect((await streamState(db, streamId)).stream?.lastMessagePreview?.content).toBe("still here")
  })

  it("should keep a cached stream's notificationLevel when a stream bootstrap prefetch is applied", async () => {
    const streamId = nextStream()
    await db.streams.put({ id: streamId, workspaceId: WS, notificationLevel: "muted", _cachedAt: 0 } as CachedStream)
    await appendPrefetch(db.name, bootstrap(streamId, [event(`${streamId}_1`, streamId, 1, "hello")]))

    await drainPrefetchInbox(db)

    const { stream } = await streamState(db, streamId)
    expect({ notificationLevel: stream?.notificationLevel, preview: stream?.lastMessagePreview?.content }).toEqual({
      notificationLevel: "muted",
      preview: "hello",
    })
  })

  it("keeps every entry when a write fails, and applies them on the next drain", async () => {
    const streamId = nextStream()
    for (const payload of twoPrefetches(streamId)) await appendPrefetch(db.name, payload)
    const queued = await queuedPrefetches(db.name)
    const failing = vi.spyOn(Dexie.prototype, "transaction").mockRejectedValueOnce(new Error("disk full"))

    await expect(drainPrefetchInbox(db)).rejects.toThrow("disk full")
    failing.mockRestore()
    expect({ queued: await queuedPrefetches(db.name), events: (await streamState(db, streamId)).events }).toEqual({
      queued,
      events: [],
    })

    await drainPrefetchInbox(db)
    expect((await streamState(db, streamId)).events.map((e) => e.id)).toEqual([
      `${streamId}_1`,
      `${streamId}_2`,
      `${streamId}_3`,
    ])
  })

  it("keeps only the latest prefetch of a stream and kind", async () => {
    const streamId = nextStream()
    const [first, second] = [1, 2].map((n) => around(streamId, [event(`${streamId}_${n}`, streamId, n, "x")]))
    await appendPrefetch(db.name, first)
    await appendPrefetch(db.name, bootstrap(streamId, []))
    await appendPrefetch(db.name, second)

    const queued = await queuedPrefetches(db.name)
    await deletePrefetches(queued.map((entry) => entry.key))
    expect(queued.map((entry) => entry.payload)).toEqual([bootstrap(streamId, []), second])
  })
})

describe("service-worker prefetch under SQLite storage", () => {
  let openMirrored: ReturnType<typeof mirroredDatabases>["openMirrored"]
  beforeAll(async () => {
    ;({ openMirrored } = mirroredDatabases(await sqlite3InitModule(), owned))
  })

  it("never writes the account's IndexedDB, and reaches SQLite once the app drains the inbox", async () => {
    const workosUserId = `user_rw_${++streams}`
    const name = accountDbName(workosUserId)
    const tab = openMirrored({ name, bus: createBus() })
    await tab.database.open()
    expect(tab.mirror.readWrite).toBe(true)

    const browser = browserPrefetchStore()
    const writeNative = vi.fn(browser.writeNative)
    const announce = vi.fn(async () => {})
    const streamId = nextStream()
    const [payload] = twoPrefetches(streamId)
    const opens = vi.spyOn(indexedDB, "open")
    await storePrefetch(workosUserId, payload, { ...browser, sqliteCapable: true, writeNative, announce })
    const opened = opens.mock.calls.map(([opening]) => opening)
    opens.mockRestore()

    expect({
      opened,
      native: writeNative.mock.calls.length,
      announced: announce.mock.calls,
      queued: (await queuedPrefetches(name)).map((entry) => entry.payload),
      sqlite: (await streamState(tab.database, streamId)).events,
    }).toEqual({
      opened: ["threa-sw-inbox"],
      native: 0,
      announced: [[name]],
      queued: [payload],
      sqlite: [],
    })

    await drainPrefetchInbox(tab.database)

    expect({
      serving: tab.mirror.readWrite,
      events: (await streamState(tab.database, streamId)).events.map((e) => e.id),
      queued: await hasPrefetches(name),
    }).toEqual({ serving: true, events: [`${streamId}_1`, `${streamId}_2`], queued: false })
  })
})

import { beforeEach, describe, expect, it } from "vitest"
import { db } from "@/db"
import { sharedMessageSlotKey, type SharedMessageSlot, type SlotMap } from "@threahq/types"
import { writeSlotCarrier, deleteStreamSlots, deleteSlotsForStreams } from "./slot-store"

function slot(messageId: string, contentMarkdown = "body"): SharedMessageSlot {
  return {
    type: "sharedMessage",
    state: "ok",
    messageId,
    streamId: "stream_src",
    authorId: "usr_1",
    authorType: "user",
    authorName: null,
    contentJson: { type: "doc", content: [] },
    contentMarkdown,
    editedAt: null,
    createdAt: "2026-04-23T10:00:00Z",
    attachments: [],
  }
}

function privateSlot(messageId: string): SharedMessageSlot {
  return {
    type: "sharedMessage",
    state: "private",
    messageId,
    sourceStreamKind: "channel",
    sourceVisibility: "private",
  }
}

function truncatedSlot(messageId: string): SharedMessageSlot {
  return { type: "sharedMessage", state: "truncated", messageId, streamId: "stream_src" }
}

function deletedSlot(messageId: string, deletedAt = "2026-04-24T00:00:00Z"): SharedMessageSlot {
  return { type: "sharedMessage", state: "deleted", messageId, deletedAt }
}

function missingSlot(messageId: string): SharedMessageSlot {
  return { type: "sharedMessage", state: "missing", messageId }
}

/** A window event whose content references the given source messages. */
function eventReferencing(...messageIds: string[]): { payload: unknown } {
  return {
    payload: {
      contentJson: {
        type: "doc",
        content: messageIds.map((messageId) => ({
          type: "sharedMessage",
          attrs: { messageId, streamId: "stream_src" },
        })),
      },
    },
  }
}

async function readMap(streamId: string, workspaceId = "ws_1"): Promise<SlotMap> {
  const rows = await db.slots.where("[workspaceId+streamId]").equals([workspaceId, streamId]).toArray()
  const map: SlotMap = {}
  for (const row of rows) map[row.slotKey] = row.value
  return map
}

beforeEach(async () => {
  await db.slots.clear()
})

describe("writeSlotCarrier — write-boundary normalization", () => {
  it("writes canonical carrier rows keyed by their canonical slot key", async () => {
    await writeSlotCarrier({
      database: db,
      workspaceId: "ws_1",
      streamId: "stream_a",
      carrier: { slots: { [sharedMessageSlotKey("msg_1")]: slot("msg_1") } },
      mode: "merge",
      cachedAt: 1,
    })

    expect(await readMap("stream_a")).toEqual({ [sharedMessageSlotKey("msg_1")]: slot("msg_1") })
    const row = await db.slots.where("[workspaceId+streamId]").equals(["ws_1", "stream_a"]).first()
    expect(row).toMatchObject({ workspaceId: "ws_1", streamId: "stream_a", slotKey: "shared:msg_1" })
  })

  it("rekeys a legacy-only carrier from each value's own messageId", async () => {
    await writeSlotCarrier({
      database: db,
      workspaceId: "ws_1",
      streamId: "stream_a",
      // A stale/wrong legacy key must not inject a wrong canonical entry — the
      // value's messageId is authoritative.
      carrier: { sharedMessages: { wrong_key: slot("msg_1") } },
      mode: "merge",
      cachedAt: 1,
    })

    expect(await readMap("stream_a")).toEqual({ [sharedMessageSlotKey("msg_1")]: slot("msg_1") })
  })

  it("treats an empty canonical map as authoritative — does not fall through to legacy", async () => {
    await writeSlotCarrier({
      database: db,
      workspaceId: "ws_1",
      streamId: "stream_a",
      carrier: { slots: {}, sharedMessages: { msg_1: slot("msg_1") } },
      mode: "merge",
      cachedAt: 1,
    })

    expect(await readMap("stream_a")).toEqual({})
  })
})

describe("writeSlotCarrier — merge vs replace", () => {
  it("merge upserts incoming keys and leaves others intact (last-writer-wins per key)", async () => {
    await db.slots.bulkPut([
      {
        workspaceId: "ws_1",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_1"),
        value: slot("msg_1", "old"),
        _cachedAt: 1,
      },
      {
        workspaceId: "ws_1",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_2"),
        value: slot("msg_2"),
        _cachedAt: 1,
      },
    ])

    await writeSlotCarrier({
      database: db,
      workspaceId: "ws_1",
      streamId: "stream_a",
      carrier: { slots: { [sharedMessageSlotKey("msg_1")]: slot("msg_1", "new") } },
      mode: "merge",
      cachedAt: 2,
    })

    expect(await readMap("stream_a")).toEqual({
      [sharedMessageSlotKey("msg_1")]: slot("msg_1", "new"),
      [sharedMessageSlotKey("msg_2")]: slot("msg_2"),
    })
  })

  it("should leave the same stream id and slot key in another workspace untouched when replacing", async () => {
    await db.slots.bulkPut([
      {
        workspaceId: "ws_a",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_1"),
        value: slot("msg_1", "in a"),
        _cachedAt: 1,
      },
      {
        workspaceId: "ws_b",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_1"),
        value: slot("msg_1", "in b"),
        _cachedAt: 1,
      },
    ])

    await writeSlotCarrier({
      database: db,
      workspaceId: "ws_a",
      streamId: "stream_a",
      carrier: { slots: {} },
      mode: "replace",
      windowEvents: [eventReferencing("msg_1")],
      cachedAt: 2,
    })

    expect({ a: await readMap("stream_a", "ws_a"), b: await readMap("stream_a", "ws_b") }).toEqual({
      a: {},
      b: { [sharedMessageSlotKey("msg_1")]: slot("msg_1", "in b") },
    })
  })
})

describe("writeSlotCarrier — merge richness guard (B1)", () => {
  const key = sharedMessageSlotKey("msg_1")

  async function mergeOver(existing: SharedMessageSlot, incoming: SharedMessageSlot): Promise<SlotMap> {
    await db.slots.put({ workspaceId: "ws_1", streamId: "stream_a", slotKey: key, value: existing, _cachedAt: 1 })
    await writeSlotCarrier({
      database: db,
      workspaceId: "ws_1",
      streamId: "stream_a",
      carrier: { slots: { [key]: incoming } },
      mode: "merge",
      cachedAt: 2,
    })
    return readMap("stream_a")
  }

  const cases: Array<{
    name: string
    existing: SharedMessageSlot
    incoming: SharedMessageSlot
    expected: SharedMessageSlot
  }> = [
    {
      name: "ok + private keeps the rendered ok",
      existing: slot("msg_1"),
      incoming: privateSlot("msg_1"),
      expected: slot("msg_1"),
    },
    {
      name: "ok + truncated keeps the rendered ok",
      existing: slot("msg_1"),
      incoming: truncatedSlot("msg_1"),
      expected: slot("msg_1"),
    },
    {
      name: "ok + deleted converges to the objective tombstone",
      existing: slot("msg_1"),
      incoming: deletedSlot("msg_1"),
      expected: deletedSlot("msg_1"),
    },
    {
      name: "ok + missing converges to missing",
      existing: slot("msg_1"),
      incoming: missingSlot("msg_1"),
      expected: missingSlot("msg_1"),
    },
    {
      name: "ok + ok takes the fresher incoming content",
      existing: slot("msg_1", "old"),
      incoming: slot("msg_1", "new"),
      expected: slot("msg_1", "new"),
    },
    {
      name: "private + ok upgrades to the rendered content",
      existing: privateSlot("msg_1"),
      incoming: slot("msg_1"),
      expected: slot("msg_1"),
    },
    {
      name: "truncated + ok upgrades to the rendered content",
      existing: truncatedSlot("msg_1"),
      incoming: slot("msg_1"),
      expected: slot("msg_1"),
    },
    {
      name: "deleted + ok keeps the terminal tombstone (no resurrection)",
      existing: deletedSlot("msg_1"),
      incoming: slot("msg_1"),
      expected: deletedSlot("msg_1"),
    },
    {
      name: "missing + ok keeps the terminal missing state",
      existing: missingSlot("msg_1"),
      incoming: slot("msg_1"),
      expected: missingSlot("msg_1"),
    },
    {
      name: "deleted + deleted takes the fresher tombstone",
      existing: deletedSlot("msg_1"),
      incoming: deletedSlot("msg_1", "2026-05-01T00:00:00Z"),
      expected: deletedSlot("msg_1", "2026-05-01T00:00:00Z"),
    },
  ]

  it.each(cases)("$name", async ({ existing, incoming, expected }) => {
    expect(await mergeOver(existing, incoming)).toEqual({ [key]: expected })
  })
})

describe("writeSlotCarrier — replace window-scoping (B2)", () => {
  it("refreshes in-window keys (including ones an out-of-window page also holds) and leaves the rest intact", async () => {
    await db.slots.bulkPut([
      {
        workspaceId: "ws_1",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_in_window"),
        value: slot("msg_in_window", "old"),
        _cachedAt: 1,
      },
      {
        workspaceId: "ws_1",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_out_of_window"),
        value: slot("msg_out_of_window", "older page"),
        _cachedAt: 1,
      },
      {
        workspaceId: "ws_1",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_orphan"),
        value: slot("msg_orphan", "orphan"),
        _cachedAt: 1,
      },
    ])

    await writeSlotCarrier({
      database: db,
      workspaceId: "ws_1",
      streamId: "stream_a",
      carrier: {
        slots: {
          [sharedMessageSlotKey("msg_in_window")]: slot("msg_in_window", "new"),
          // Nested hydration entries ride the carrier without being referenced
          // by any window event — written, never deleted.
          [sharedMessageSlotKey("msg_nested")]: slot("msg_nested", "nested"),
        },
      },
      mode: "replace",
      windowEvents: [eventReferencing("msg_in_window")],
      cachedAt: 2,
    })

    expect(await readMap("stream_a")).toEqual({
      [sharedMessageSlotKey("msg_in_window")]: slot("msg_in_window", "new"),
      [sharedMessageSlotKey("msg_out_of_window")]: slot("msg_out_of_window", "older page"),
      [sharedMessageSlotKey("msg_orphan")]: slot("msg_orphan", "orphan"),
      [sharedMessageSlotKey("msg_nested")]: slot("msg_nested", "nested"),
    })
  })
})

describe("slot eviction helpers", () => {
  it.each([
    ["deleteStreamSlots", () => deleteStreamSlots(db, "ws_a", "stream_a")],
    ["deleteSlotsForStreams", () => deleteSlotsForStreams(db, "ws_a", ["stream_a"])],
  ])("%s leaves the same stream id in another workspace untouched", async (_name, evict) => {
    await db.slots.bulkPut([
      {
        workspaceId: "ws_a",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_1"),
        value: slot("msg_1", "in a"),
        _cachedAt: 1,
      },
      {
        workspaceId: "ws_b",
        streamId: "stream_a",
        slotKey: sharedMessageSlotKey("msg_1"),
        value: slot("msg_1", "in b"),
        _cachedAt: 1,
      },
    ])

    await evict()

    expect(await readMap("stream_a", "ws_a")).toEqual({})
    expect(await readMap("stream_a", "ws_b")).toEqual({ [sharedMessageSlotKey("msg_1")]: slot("msg_1", "in b") })
  })
})

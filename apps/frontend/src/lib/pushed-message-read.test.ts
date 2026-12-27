import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import {
  accountDbName,
  getActiveDb,
  setActiveDb,
  ThreaDatabase,
  type CachedEvent,
  type CachedUnreadState,
} from "@/db/database"
import { isPushedMessageRead } from "./pushed-message-read"

const ACCOUNT = "user_push_read"
const MESSAGE = { workspaceId: "ws_1", streamId: "stream_1", messageId: "msg_2", workosUserId: ACCOUNT }

const previousDb = getActiveDb()
const db = new ThreaDatabase(accountDbName(ACCOUNT))

function messageEvent(sequence: string, messageId: string): CachedEvent {
  return {
    id: `event_${sequence}`,
    workspaceId: "ws_1",
    streamId: "stream_1",
    sequence,
    _sequenceNum: Number(sequence),
    eventType: "message_created",
    payload: { messageId, contentMarkdown: "hi" },
    actorId: "usr_2",
    actorType: "user",
    createdAt: "2026-01-01T00:00:00.000Z",
    _cachedAt: 1,
  }
}

function unreadState(overrides: Partial<CachedUnreadState>): CachedUnreadState {
  return {
    id: "ws_1",
    workspaceId: "ws_1",
    unreadCounts: {},
    mentionCounts: {},
    activityCounts: {},
    unreadActivityCount: 0,
    mutedStreamIds: [],
    _cachedAt: 1,
    ...overrides,
  }
}

async function readUpTo(lastReadSequence: string) {
  await db.streamReadState.put({
    id: "ws_1:stream_1",
    workspaceId: "ws_1",
    streamId: "stream_1",
    lastReadEventId: `event_${lastReadSequence}`,
    lastReadSequence,
    lastReadAt: "2026-01-01T00:00:00.000Z",
    _cachedAt: 1,
  })
}

describe("isPushedMessageRead", () => {
  beforeAll(() => setActiveDb(db))
  afterAll(async () => {
    setActiveDb(previousDb)
    await db.delete()
  })
  beforeEach(async () => {
    await Promise.all([db.events.clear(), db.streamReadState.clear(), db.unreadState.clear()])
  })

  it("should be read when the read position covers the message", async () => {
    await db.events.put(messageEvent("10", "msg_2"))
    await readUpTo("10")

    expect(await isPushedMessageRead(MESSAGE)).toBe(true)
  })

  it("should be unread when the message is past the read position", async () => {
    await db.events.put(messageEvent("10", "msg_2"))
    await readUpTo("9")

    expect(await isPushedMessageRead(MESSAGE)).toBe(false)
  })

  it("should be unread when the push arrives before the page has the message", async () => {
    await readUpTo("9")
    await db.unreadState.put(unreadState({ unreadCounts: { stream_1: 0 } }))

    expect(await isPushedMessageRead(MESSAGE)).toBe(false)
  })

  it("should be read when the message was marked read on its own", async () => {
    await db.unreadState.put(unreadState({ readMessageIds: { stream_1: ["msg_2"] } }))

    expect(await isPushedMessageRead(MESSAGE)).toBe(true)
  })

  it("should be unread when the push is for another signed-in account", async () => {
    await db.events.put(messageEvent("10", "msg_2"))
    await readUpTo("10")

    expect(await isPushedMessageRead({ ...MESSAGE, workosUserId: "user_other" })).toBe(false)
  })
})

import { describe, it, expect, beforeEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { db, type CachedConversationMessage } from "@/db"
import type { BoardPostMessage } from "@threahq/types"
import {
  __resetConversationMessageSnapshots,
  conversationMessagesPrimed,
  patchConversationMessage,
  primeConversationMessages,
  pruneConversationMessagesToMembership,
  seedConversationMessages,
  useConversationBackfillMessages,
} from "./conversation-messages-store"

const WS = "ws_1"
const CONV_A = "conv_a"
const CONV_B = "conv_b"

function message(id: string, overrides: Partial<BoardPostMessage> = {}): BoardPostMessage {
  return {
    id,
    streamId: "stream_1",
    authorId: "usr_1",
    authorType: "user",
    contentMarkdown: `body ${id}`,
    reactions: {},
    attachments: [],
    linkPreviews: [],
    createdAt: "2026-07-01T10:00:00.000Z",
    editedAt: null,
    ...overrides,
  }
}

/** The persisted row minus its write-time cache stamp, so a whole-row comparison
 *  (INV-24) doesn't depend on the clock. */
function rowsOf(rows: CachedConversationMessage[]): Omit<CachedConversationMessage, "_cachedAt">[] {
  return rows.map(({ _cachedAt: _ignored, ...row }) => row).sort((a, b) => (a.messageId < b.messageId ? -1 : 1))
}

beforeEach(async () => {
  await db.conversationMessages.clear()
  __resetConversationMessageSnapshots()
})

describe("seedConversationMessages", () => {
  it("replaces the conversation's prior rows — a stale member drops, the new one lands", async () => {
    await seedConversationMessages(WS, CONV_A, [message("m1"), message("m_stale")])
    await seedConversationMessages(WS, CONV_A, [message("m1", { contentMarkdown: "edited" }), message("m_new")])

    expect(rowsOf(await db.conversationMessages.toArray())).toEqual([
      { ...message("m1", { contentMarkdown: "edited" }), messageId: "m1", conversationId: CONV_A, workspaceId: WS },
      { ...message("m_new"), messageId: "m_new", conversationId: CONV_A, workspaceId: WS },
    ])
  })

  it("clears the conversation's rows when the fetch comes back empty (replace, not skip)", async () => {
    await seedConversationMessages(WS, CONV_A, [message("m1")])
    await seedConversationMessages(WS, CONV_B, [message("b1")])

    await seedConversationMessages(WS, CONV_A, [])

    expect(rowsOf(await db.conversationMessages.toArray())).toEqual([
      { ...message("b1"), messageId: "b1", conversationId: CONV_B, workspaceId: WS },
    ])
  })
})

describe("patchConversationMessage", () => {
  it("merges the patch onto an existing row", async () => {
    await seedConversationMessages(WS, CONV_A, [message("m1")])
    await patchConversationMessage(WS, "m1", { contentMarkdown: "edited", editedAt: "2026-07-02T10:00:00.000Z" })

    expect(rowsOf(await db.conversationMessages.toArray())).toEqual([
      {
        ...message("m1", { contentMarkdown: "edited", editedAt: "2026-07-02T10:00:00.000Z" }),
        messageId: "m1",
        conversationId: CONV_A,
        workspaceId: WS,
      },
    ])
  })

  it("does not write when the resolved patch changes nothing — a duplicate reaction", async () => {
    // A re-delivered reaction resolves to `{}`; writing it anyway would bump
    // `_cachedAt` and wake every liveQuery watching this conversation.
    await seedConversationMessages(WS, CONV_A, [message("m1", { reactions: { "👍": ["usr_1"] } })])
    // Age the stamp so any write is visible: seeding and patching can land in the
    // same millisecond, which would make an identical `_cachedAt` prove nothing.
    await db.conversationMessages.update([WS, "m1"], { _cachedAt: 1 })
    const before = await db.conversationMessages.get([WS, "m1"])

    await patchConversationMessage(WS, "m1", (row) => {
      const reactions = { ...row.reactions }
      if ((reactions["👍"] ?? []).includes("usr_1")) return {}
      reactions["👍"] = [...(reactions["👍"] ?? []), "usr_1"]
      return { reactions }
    })

    expect(await db.conversationMessages.get([WS, "m1"])).toEqual(before)
  })
})

describe("useConversationBackfillMessages", () => {
  it("returns the primed snapshot in its FIRST render, before the live query emits", async () => {
    await seedConversationMessages(WS, CONV_A, [message("a1"), message("a2")])
    await primeConversationMessages(WS, [CONV_A])

    const renders: string[][] = []
    const { result } = renderHook(() => {
      const rows = useConversationBackfillMessages(WS, CONV_A, { enabled: true })
      renders.push(rows.map((row) => row.messageId))
      return rows
    })

    // The frame the board reveals in — no waiting, no second render.
    expect(renders[0]).toEqual(["a1", "a2"])
    // The live query then takes ownership of the value.
    await waitFor(() => expect(result.current.map((row) => row.messageId)).toEqual(["a1", "a2"]))
  })
})

describe("primeConversationMessages", () => {
  it("fills only ABSENT keys — a conversation the live query already owns is not clobbered", async () => {
    await seedConversationMessages(WS, CONV_A, [message("a1")])
    await primeConversationMessages(WS, [CONV_A])
    // A later write that the primed snapshot must NOT pick up: the live query owns
    // this conversation now, and a re-prime is always the older read.
    await seedConversationMessages(WS, CONV_A, [message("a1", { contentMarkdown: "edited" }), message("a2")])

    await primeConversationMessages(WS, [CONV_A, CONV_B])

    const renders: string[][] = []
    renderHook(() => {
      const rows = useConversationBackfillMessages(WS, CONV_A, { enabled: true })
      renders.push(rows.map((row) => row.contentMarkdown))
      return rows
    })
    // First frame is the snapshot from the first prime, untouched by the second.
    expect(renders[0]).toEqual(["body a1"])
    // And the conversation with no rows still counts as primed (read, not found).
    expect(conversationMessagesPrimed(WS, [CONV_A, CONV_B])).toBe(true)
  })
})

describe("pruneConversationMessagesToMembership", () => {
  it("drops rows the new membership no longer names, keeping the rest", async () => {
    await seedConversationMessages(WS, CONV_A, [message("m1"), message("r_old"), message("r_moved")])
    await seedConversationMessages(WS, CONV_B, [message("b1")])

    await pruneConversationMessagesToMembership(WS, CONV_A, new Set(["m1", "r_old"]))

    expect(rowsOf(await db.conversationMessages.toArray())).toEqual([
      { ...message("b1"), messageId: "b1", conversationId: CONV_B, workspaceId: WS },
      { ...message("m1"), messageId: "m1", conversationId: CONV_A, workspaceId: WS },
      { ...message("r_old"), messageId: "r_old", conversationId: CONV_A, workspaceId: WS },
    ])
  })
})

describe("workspace isolation — a copied stream keeps its conversation and message ids in the partner workspace", () => {
  const WS_A = "ws_a"
  const WS_B = "ws_b"

  function bodies(rows: CachedConversationMessage[]) {
    return rows
      .map((row) => ({ workspaceId: row.workspaceId, messageId: row.messageId, body: row.contentMarkdown }))
      .sort((a, b) => (a.workspaceId + a.messageId < b.workspaceId + b.messageId ? -1 : 1))
  }

  async function seedBothWorkspaces() {
    await seedConversationMessages(WS_A, CONV_A, [message("m1", { contentMarkdown: "in a" })])
    await seedConversationMessages(WS_B, CONV_A, [
      message("m1", { contentMarkdown: "in b" }),
      message("m2", { contentMarkdown: "only in b" }),
    ])
  }

  it("seeds the same conversation id per workspace without replacing the other workspace's rows", async () => {
    await seedBothWorkspaces()
    await seedConversationMessages(WS_A, CONV_A, [message("m1", { contentMarkdown: "in a, refetched" })])

    expect(bodies(await db.conversationMessages.toArray())).toEqual([
      { workspaceId: WS_A, messageId: "m1", body: "in a, refetched" },
      { workspaceId: WS_B, messageId: "m1", body: "in b" },
      { workspaceId: WS_B, messageId: "m2", body: "only in b" },
    ])
  })

  it("does not serve another workspace's primed snapshot to a conversation id it shares", async () => {
    await seedConversationMessages(WS_A, CONV_A, [message("m1", { contentMarkdown: "in a" })])
    await primeConversationMessages(WS_A, [CONV_A])

    const renders: string[][] = []
    renderHook(() => {
      const rows = useConversationBackfillMessages(WS_B, CONV_A, { enabled: true })
      renders.push(rows.map((row) => row.messageId))
      return rows
    })

    expect({ firstFrame: renders[0], primedInA: conversationMessagesPrimed(WS_A, [CONV_A]) }).toEqual({
      firstFrame: [],
      primedInA: true,
    })
    expect(conversationMessagesPrimed(WS_B, [CONV_A])).toBe(false)
  })
})

describe("conversation backfill reads across a workspace switch", () => {
  it("should return no rows right after the workspace changes and never prime the new workspace from the held rows", async () => {
    await seedConversationMessages("ws_a", CONV_A, [message("a1", { contentMarkdown: "in a" })])
    await seedConversationMessages("ws_b", CONV_A, [message("b1", { contentMarkdown: "in b" })])
    const { result, rerender } = renderHook(
      ({ workspaceId }) => useConversationBackfillMessages(workspaceId, CONV_A, { enabled: true }),
      { initialProps: { workspaceId: "ws_a" } }
    )
    await waitFor(() => expect(result.current.map((row) => row.messageId)).toEqual(["a1"]))

    rerender({ workspaceId: "ws_b" })
    const rightAfterSwitch = {
      rows: result.current.map((row) => row.messageId),
      wsBPrimed: conversationMessagesPrimed("ws_b", [CONV_A]),
    }

    expect(rightAfterSwitch).toEqual({ rows: [], wsBPrimed: false })
    await waitFor(() => expect(result.current.map((row) => row.messageId)).toEqual(["b1"]))
  })
})

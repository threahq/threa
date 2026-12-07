import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool } from "pg"
import * as streamsModule from "../streams"
import { createMessageHandlers } from "./handlers"

afterEach(() => mock.restore())

function removeFromCopy(latest: { eventType: string; sequence: bigint } | null) {
  const find = spyOn(streamsModule.StreamEventRepository, "findLatestReactionEvent").mockResolvedValue(latest as never)
  const message = { id: "msg_1", streamId: "stream_copy", ciphertext: null }
  const handlers = createMessageHandlers({
    pool: {} as Pool,
    eventService: { getMessageById: mock(async () => message) } as never,
    streamService: {
      tryAccess: mock(async () => ({ id: "stream_copy", originWorkspaceId: "ws_host" })),
      resolveMessageWriteTarget: mock(async () => ({ stream: { id: "stream_copy" } })),
    } as never,
    enqueuedMessageService: {} as never,
    streamConnectionForwardService: { removeReaction: mock(async () => message) } as never,
  })
  let body: unknown
  const response = {
    json(value: unknown) {
      body = value
      return this
    },
  }
  return {
    find,
    run: async () => {
      await handlers.removeReaction(
        { user: { id: "usr_1" }, workspaceId: "ws_1", params: { messageId: "msg_1", emoji: ":wave:" } } as never,
        response as never
      )
      return (body as { reaction: unknown }).reaction
    },
  }
}

describe("reaction on a shared channel copy", () => {
  it("answers with the copy's own reaction event sequence when the latest event is the requested change", async () => {
    const { find, run } = removeFromCopy({ eventType: "reaction_removed", sequence: 7n })

    expect({ reaction: await run(), lookups: find.mock.calls.map(([, ...args]) => args) }).toEqual({
      reaction: { emoji: ":wave:", userId: "usr_1", sequence: "7" },
      lookups: [["ws_1", "stream_copy", { messageId: "msg_1", emoji: ":wave:", userId: "usr_1" }]],
    })
  })

  it("answers without a sequence when the latest event is the opposite change", async () => {
    const { run } = removeFromCopy({ eventType: "reaction_added", sequence: 8n })

    expect(await run()).toEqual({ emoji: ":wave:", userId: "usr_1", sequence: undefined })
  })
})

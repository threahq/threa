import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { OutboxEvent } from "../../lib/outbox"
import * as cursorLockModule from "@threahq/backend-common"
import { OutboxRepository, type ProcessResult } from "@threahq/backend-common"
import { EmojiUsageHandler } from "./usage-outbox-handler"
import { EmojiUsageRepository } from "./usage-repository"
import { CustomEmojiRepository } from "./custom-emoji-repository"
import { E2eStreamsRepository } from "../e2e-streams"
import { StreamRepository } from "../streams"

function makeFakeCursorLock() {
  return () => ({
    run: mock(async (processor: (cursor: bigint, processedIds: bigint[]) => Promise<ProcessResult>) => {
      await processor(0n, [])
    }),
  })
}

function createHandler() {
  ;(spyOn(cursorLockModule, "CursorLock") as any).mockImplementation(makeFakeCursorLock())
  spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
  spyOn(StreamRepository, "isSharedCopy").mockResolvedValue(false)
  const insert = spyOn(EmojiUsageRepository, "insert").mockResolvedValue(undefined as any)
  const insertBatch = spyOn(EmojiUsageRepository, "insertBatch").mockResolvedValue(undefined as any)
  const handler = new EmojiUsageHandler({} as any)
  return { handler, insert, insertBatch }
}

function messageEvent() {
  return {
    id: 1n,
    eventType: "message:created",
    payload: {
      workspaceId: "ws_test",
      streamId: "stream_test",
      event: {
        actorType: "user",
        actorId: "usr_author",
        payload: { messageId: "msg_test", contentMarkdown: "ship it :tada:" },
      },
    },
    createdAt: new Date(),
  }
}

function reactionEvent(overrides: Record<string, unknown>) {
  return {
    id: 1n,
    eventType: "reaction:added",
    payload: {
      workspaceId: "ws_test",
      streamId: "stream_test",
      messageId: "msg_test",
      emoji: ":tada:",
      userId: "usr_reactor",
      ...overrides,
    },
    createdAt: new Date(),
  }
}

afterEach(() => {
  mock.restore()
})

describe("EmojiUsageHandler — reaction attribution", () => {
  it("records emoji usage for a human reactor", async () => {
    const { handler, insert } = createHandler()
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([reactionEvent({ actorType: "user" })] as any)

    handler.handle()
    await new Promise((r) => setTimeout(r, 300))

    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert.mock.calls[0][1]).toMatchObject({ userId: "usr_reactor", shortcode: "tada" })
  })

  it("skips persona reactions so they don't pollute a user's emoji personalization", async () => {
    const { handler, insert } = createHandler()
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([
      reactionEvent({ actorType: "persona", userId: "persona_ariadne" }),
    ] as any)

    handler.handle()
    await new Promise((r) => setTimeout(r, 300))

    expect(insert).not.toHaveBeenCalled()
  })
})

class TestableEmojiUsageHandler extends EmojiUsageHandler {
  run(event: OutboxEvent): Promise<void> {
    return this.processEvent(event)
  }
}

describe("EmojiUsageHandler — shared copies", () => {
  function createTestableHandler(sharedCopy: boolean) {
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    spyOn(StreamRepository, "isSharedCopy").mockResolvedValue(sharedCopy)
    const insert = spyOn(EmojiUsageRepository, "insert").mockResolvedValue(undefined as any)
    const insertBatch = spyOn(EmojiUsageRepository, "insertBatch").mockResolvedValue(undefined as any)
    return { handler: new TestableEmojiUsageHandler({} as any), insert, insertBatch }
  }

  it("should record nothing when a message lands in a shared copy", async () => {
    const { handler, insertBatch } = createTestableHandler(true)

    await handler.run(messageEvent() as unknown as OutboxEvent)

    expect(insertBatch).not.toHaveBeenCalled()
  })
})

describe("EmojiUsageHandler — E2E streams", () => {
  it("should record nothing when a reaction lands in an E2E stream", async () => {
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(true)
    spyOn(StreamRepository, "isSharedCopy").mockResolvedValue(false)
    spyOn(CustomEmojiRepository, "findByNames").mockResolvedValue([])
    const insert = spyOn(EmojiUsageRepository, "insert").mockResolvedValue(undefined as any)

    await new TestableEmojiUsageHandler({} as any).run(reactionEvent({ actorType: "user" }) as unknown as OutboxEvent)

    expect(insert.mock.calls).toEqual([])
  })
})

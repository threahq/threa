import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import * as cursorLockModule from "@threahq/backend-common"
import { OutboxRepository, type ProcessResult } from "@threahq/backend-common"
import { AuthorTypes } from "@threahq/types"
import { E2eStreamsRepository } from "../e2e-streams"
import { StreamRepository } from "../streams"
import { PersonaRepository } from "./persona-repository"
import { MentionInvokeHandler } from "./mention-invoke-outbox-handler"
import { JobQueues } from "../../lib/queue"
import type { ThreaQueueManager } from "../../lib/queue"
import { MESSAGE_METADATA_COMMAND_KEY } from "../messaging"

function makeFakeCursorLock(onRun?: (result: ProcessResult) => void) {
  return () => ({
    run: mock(async (processor: (cursor: bigint, processedIds: bigint[]) => Promise<ProcessResult>) => {
      const result = await processor(0n, [])
      onRun?.(result)
    }),
  })
}

function createHandler() {
  // `handle()` is fire-and-forget through the debouncer, so tests await `ran`
  // — resolved when the (mocked) cursor lock finishes one processing pass —
  // instead of sleeping past the debounce window (deterministic on slow CI).
  let resolveRan!: () => void
  const ran = new Promise<void>((resolve) => {
    resolveRan = resolve
  })
  ;(spyOn(cursorLockModule, "CursorLock") as any).mockImplementation(makeFakeCursorLock(() => resolveRan()))
  const send = mock(async () => {})
  const jobQueue = { send } as unknown as ThreaQueueManager
  const handler = new MentionInvokeHandler({} as any, jobQueue)
  return { handler, send, ran }
}

// Mirrors what the composer/API path emits AFTER ingestion resolution (INV-64):
// mention nodes carry the resolved actor id as the authoritative reference; the
// slug is a display label. Each entry is `[personaId, slug]`.
function mentionDoc(...mentions: Array<[id: string, slug: string]>) {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: mentions.flatMap(([id, slug], i) => [
          { type: "text", text: i === 0 ? "hey " : " and " },
          { type: "mention", attrs: { id, slug, mentionType: "persona" } },
        ]),
      },
    ],
  }
}

function makeMessageCreatedEvent(
  id: bigint,
  overrides?: {
    actorType?: string
    contentMarkdown?: string
    contentJson?: unknown
    metadata?: Record<string, string>
  }
) {
  return {
    id,
    eventType: "message:created" as const,
    payload: {
      workspaceId: "ws_test",
      streamId: "stream_test",
      event: {
        id: "event_1",
        sequence: "1",
        actorType: overrides?.actorType ?? AuthorTypes.USER,
        actorId: "usr_author",
        payload: {
          messageId: "msg_test",
          metadata: overrides?.metadata ?? {},
          contentMarkdown: overrides?.contentMarkdown ?? "hey @ariadne",
          contentJson:
            "contentJson" in (overrides ?? {}) ? overrides!.contentJson : mentionDoc(["persona_ariadne", "ariadne"]),
        },
      },
    },
    createdAt: new Date(),
  }
}

const ACTIVE_PERSONA = { id: "persona_ariadne", slug: "ariadne", status: "active" }

describe("MentionInvokeHandler", () => {
  beforeEach(() => {
    spyOn(StreamRepository, "isSharedCopy").mockResolvedValue(false)
  })

  afterEach(() => {
    mock.restore()
  })

  it("dispatches one persona job per mentioned id from contentJson nodes, deduped", async () => {
    const event = makeMessageCreatedEvent(1n, {
      contentMarkdown: "hey @ariadne and @ariadne",
      contentJson: mentionDoc(["persona_ariadne", "ariadne"], ["persona_ariadne", "ariadne"]),
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event] as any)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    const findByIds = spyOn(PersonaRepository, "findByIds").mockResolvedValue([ACTIVE_PERSONA] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    expect(findByIds).toHaveBeenCalledWith(expect.anything(), "ws_test", ["persona_ariadne"])
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(JobQueues.PERSONA_AGENT, {
      workspaceId: "ws_test",
      streamId: "stream_test",
      messageId: "msg_test",
      personaId: ACTIVE_PERSONA.id,
      triggeredBy: "usr_author",
      trigger: "mention",
    })
  })

  it("should dispatch nothing when the message is in a shared copy", async () => {
    const event = makeMessageCreatedEvent(1n, {
      contentMarkdown: "hey @ariadne",
      contentJson: mentionDoc(["persona_ariadne", "ariadne"]),
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event] as any)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    spyOn(StreamRepository, "isSharedCopy").mockResolvedValue(true)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([ACTIVE_PERSONA] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    expect(send).not.toHaveBeenCalled()
  })

  it("selects personas by resolved id regardless of slug script (INV-54)", async () => {
    const event = makeMessageCreatedEvent(1n, {
      contentMarkdown: "hej @лена",
      contentJson: mentionDoc(["persona_lena", "лена"]),
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event] as any)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    const findByIds = spyOn(PersonaRepository, "findByIds").mockResolvedValue([
      { ...ACTIVE_PERSONA, id: "persona_lena", slug: "лена" },
    ] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    expect(findByIds).toHaveBeenCalledWith(expect.anything(), "ws_test", ["persona_lena"])
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("dispatches nothing for an unresolved (bare-slug) mention id", async () => {
    const event = makeMessageCreatedEvent(1n, {
      contentMarkdown: "hey @ariadne",
      contentJson: mentionDoc(["ariadne", "ariadne"]),
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event] as any)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    const findByIds = spyOn(PersonaRepository, "findByIds").mockResolvedValue([ACTIVE_PERSONA] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    expect(findByIds).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it("skips inactive personas", async () => {
    const event = makeMessageCreatedEvent(1n)
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event] as any)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([{ ...ACTIVE_PERSONA, status: "archived" }] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    expect(send).not.toHaveBeenCalled()
  })

  it("skips a personal persona mentioned by a non-owner while still dispatching other mentioned personas", async () => {
    const event = makeMessageCreatedEvent(1n, {
      contentJson: mentionDoc(["persona_theirs", "theirs"], ["persona_ariadne", "ariadne"]),
    })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event] as any)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([
      { id: "persona_theirs", slug: "theirs", status: "active", managedBy: "user", ownerUserId: "usr_someone_else" },
      { ...ACTIVE_PERSONA },
    ] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    // The other user's personal persona is skipped; the workspace built-in still runs.
    expect(send).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith(
      JobQueues.PERSONA_AGENT,
      expect.objectContaining({ personaId: "persona_ariadne" })
    )
  })

  it("skips non-user actors and E2E streams", async () => {
    const personaEvent = makeMessageCreatedEvent(1n, { actorType: AuthorTypes.PERSONA })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([personaEvent] as any)
    const e2eSpy = spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(true)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([ACTIVE_PERSONA] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    expect(send).not.toHaveBeenCalled()
    expect(e2eSpy).toHaveBeenCalled()
  })

  it("should dispatch nothing when the message carries slash-command metadata", async () => {
    const event = makeMessageCreatedEvent(1n, { metadata: { [MESSAGE_METADATA_COMMAND_KEY]: "spawn" } })
    spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([event] as any)
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([ACTIVE_PERSONA] as any)

    const { handler, send, ran } = createHandler()
    handler.handle()
    await ran

    expect(send).not.toHaveBeenCalled()
  })
})

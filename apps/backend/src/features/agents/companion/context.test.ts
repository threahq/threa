import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import * as memosModule from "@threahq/memory"
import type { PreparedRecallParams } from "@threahq/memory"
import { DEFAULT_USER_PREFERENCES, StreamTypes, Visibilities, type DeviceContext } from "@threahq/types"
import { StreamBriefRepository, StreamMemberRepository, type StreamBrief } from "../../streams"
import { MessageRepository, SharedMessageRepository } from "../../messaging"
import { UserDeviceContextRepository } from "../../device-context"
import { UserRepository } from "../../workspaces"
import { buildAgentContext } from "./context"
import type { Persona } from "../persona-repository"
import { PersonaAttachmentRepository } from "../persona-attachment-repository"
import { joinSystemPrompt } from "./prompt/system-prompt"
import * as contextBuilder from "../context-builder"
import * as docsModule from "../../docs"

const persona: Persona = {
  id: "persona_1",
  workspaceId: null,
  slug: "ariadne",
  name: "Ariadne",
  description: null,
  avatarEmoji: null,
  avatarUrl: null,
  systemPrompt: "Base system prompt",
  model: "openrouter:anthropic/claude-sonnet-4.6",
  escalationModel: null,
  temperature: 0,
  maxTokens: null,
  enabledTools: [],
  tonePreset: null,
  brevityPreset: null,
  tonePrompt: null,
  brevityPrompt: null,
  managedBy: "system",
  ownerUserId: null,
  status: "active",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
}

/** Every unstubbed repository read sees an empty database. */
const emptyDb = { query: async () => ({ rows: [], rowCount: 0 }) } as never

beforeEach(() => {
  spyOn(memosModule, "audienceBrowses").mockResolvedValue(true)
})

const deps = {
  db: emptyDb,
  userPreferencesService: { getPreferences: mock(async () => undefined) } as never,
  conversationSummaryService: { updateForContext: mock(async () => null) } as never,
  preparedRecall: { recall: mock(async () => ({ outcome: "nothing_relevant", memos: [] })) } as never,
}

describe("buildAgentContext doc audience", () => {
  afterEach(() => mock.restore())

  for (const hasTrigger of [true, false]) {
    it(`should list docs for the authorizing user ${hasTrigger ? "when the trigger has another author" : "when a follow-up has no trigger"}`, async () => {
      if (hasTrigger) {
        spyOn(MessageRepository, "findById").mockResolvedValue({
          id: "msg_trigger",
          authorType: "user",
          authorId: "usr_author",
          contentMarkdown: "Original request",
          contentJson: { type: "doc", content: [] },
        } as never)
      }
      spyOn(docsModule, "listHostedDocs").mockImplementation(async (_db, _workspaceId, hostStreamId, userId) => [
        { docId: hostStreamId, title: `Visible to ${userId}`, firstLine: null, open: false },
      ])

      const context = await buildAgentContext(deps, {
        workspaceId: "ws_1",
        streamId: "stream_host",
        stream: {
          id: "stream_host",
          workspaceId: "ws_1",
          type: StreamTypes.DOC,
          rootStreamId: null,
          parentStreamId: null,
          createdBy: "usr_author",
        } as never,
        messageId: hasTrigger ? "msg_trigger" : "followup_synthetic",
        persona,
        purpose: hasTrigger ? { kind: "catch_up" } : { kind: "follow_up", followUpId: "followup_1" },
        policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
        docScope: { hostStreamId: "stream_host", userId: "usr_editor" },
      })

      expect({ invokingUserId: context.invokingUserId, docs: context.streamContext.docs }).toEqual({
        invokingUserId: hasTrigger ? "usr_author" : undefined,
        docs: [{ docId: "stream_host", title: "Visible to usr_editor", firstLine: null, open: false }],
      })
    })
  }
})

function fakeBrief(streamId: string): StreamBrief {
  return {
    id: "sbrf_01",
    workspaceId: "ws_1",
    streamId,
    content: "Root brief: prefer Bun over Node",
    version: 2,
    updatedByKind: "user",
    updatedById: "usr_1",
    createdAt: new Date("2026-07-01T00:00:00Z"),
    updatedAt: new Date("2026-07-05T00:00:00Z"),
  }
}

describe("buildAgentContext stream brief (roadmap 4.1)", () => {
  afterEach(() => mock.restore())

  it("loads a thread turn's brief off the ROOT stream and injects it into the system prompt (INV-62 thread → root)", async () => {
    const findByStreamId = spyOn(StreamBriefRepository, "findByStreamId").mockResolvedValue(fakeBrief("stream_root"))

    const thread = {
      id: "stream_thread",
      workspaceId: "ws_1",
      type: StreamTypes.THREAD,
      rootStreamId: "stream_root",
      parentStreamId: "stream_root",
      displayName: "A thread",
      createdBy: "usr_1",
    } as never

    const context = await buildAgentContext(deps, {
      workspaceId: "ws_1",
      streamId: "stream_thread",
      stream: thread,
      messageId: "msg_1",
      persona,
      purpose: { kind: "catch_up" },
      policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
    })

    expect(findByStreamId.mock.calls.at(-1)?.slice(1)).toEqual(["ws_1", "stream_root"])

    const prompt = joinSystemPrompt(context.composeSystemPrompt([], { kind: "catch_up" }))
    expect(prompt).toContain("## Stream Brief")
    expect(prompt).toContain("Root brief: prefer Bun over Node")
  })
})

describe("buildAgentContext prepared recall", () => {
  afterEach(() => mock.restore())

  it("recalls against the invoking user's message and puts the memos the window doesn't carry in the volatile prompt", async () => {
    const trigger = {
      id: "msg_1",
      streamId: "stream_pad",
      authorType: "user",
      authorId: "usr_1",
      contentMarkdown: "What should I bring to the picnic?",
      contentJson: { type: "doc", content: [] },
      createdAt: new Date("2026-10-01T10:00:00Z"),
      reactions: {},
    }
    spyOn(MessageRepository, "findById").mockResolvedValue(trigger as never)
    spyOn(UserRepository, "findById").mockResolvedValue({ name: "Alice Ek", timezone: "America/New_York" } as never)
    const buildStreamContext = contextBuilder.buildStreamContext
    spyOn(contextBuilder, "buildStreamContext").mockImplementation(async (...args) => ({
      ...(await buildStreamContext(...args)),
      conversationHistory: [trigger as never],
    }))
    const memo = (id: string, sourceMessageIds: string[], latestSourceAt: Date | null = null) => ({
      id,
      title: id,
      abstract: `${id} abstract`,
      knowledgeType: "context" as const,
      sourceMessageIds,
      latestSourceAt,
      createdAt: new Date("2026-09-30T10:00:00Z"),
      score: 1,
    })
    const recall = mock(async (_params: PreparedRecallParams) => ({
      outcome: "recalled" as const,
      memos: [
        memo("memo_allergy", ["msg_elsewhere"]),
        memo("memo_picnic", ["msg_1"], trigger.createdAt),
        memo("memo_undated", ["msg_1"]),
        // Written from a later message elsewhere; the window holds only a source it inherited.
        memo("memo_reversal", ["msg_later", "msg_1"], new Date("2026-10-05T10:00:00Z")),
      ],
    }))

    const context = await buildAgentContext(
      {
        ...deps,
        preparedRecall: { recall } as never,
        userPreferencesService: { getPreferences: async () => ({ timezone: "Europe/Stockholm" }) } as never,
      },
      {
        workspaceId: "ws_1",
        streamId: "stream_pad",
        stream: {
          id: "stream_pad",
          workspaceId: "ws_1",
          type: StreamTypes.SCRATCHPAD,
          rootStreamId: null,
          parentStreamId: null,
          displayName: "Pad",
          createdBy: "usr_1",
        } as never,
        messageId: "msg_1",
        currentTime: new Date("2026-10-08T09:00:00Z"),
        persona,
        purpose: { kind: "catch_up" },
        policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
      }
    )

    expect({
      query: recall.mock.calls[0]?.[0],
      volatile: context.composeSystemPrompt([], { kind: "catch_up" }).volatile,
      recalled: context.recalledMemos.map((m) => m.id),
    }).toEqual({
      query: expect.objectContaining({
        invokingUserId: "usr_1",
        query: "What should I bring to the picnic?",
        asker: { name: "Alice Ek", askedAt: new Date("2026-10-08T09:00:00Z"), timezone: "America/New_York" },
      }),
      volatile: expect.stringMatching(/## Recalled from memory[\s\S]*<memo id="memo_allergy"/),
      recalled: ["memo_allergy", "memo_reversal"],
    })
  })
})

describe("buildAgentContext prepared recall audience", () => {
  afterEach(() => mock.restore())

  it("should recall for the audience the stream's access spec names when the turn runs in an aside, a DM or a channel", async () => {
    const trigger = {
      id: "msg_1",
      streamId: "stream_x",
      authorType: "user",
      authorId: "usr_1",
      contentMarkdown: "What did we decide?",
      contentJson: { type: "doc", content: [] },
      createdAt: new Date("2026-10-01T10:00:00Z"),
      reactions: {},
    }
    spyOn(MessageRepository, "findById").mockResolvedValue(trigger as never)
    spyOn(UserRepository, "findById").mockResolvedValue({ name: "Alice Ek", timezone: null } as never)
    spyOn(StreamMemberRepository, "list").mockResolvedValue([{ memberId: "usr_1" }, { memberId: "usr_2" }] as never)

    const recalledAudienceIn = async (stream: { id: string; type: string; visibility: string }) => {
      const recall = mock(async (_params: PreparedRecallParams) => ({
        outcome: "nothing_relevant" as const,
        memos: [],
      }))
      await buildAgentContext(
        { ...deps, preparedRecall: { recall } as never },
        {
          workspaceId: "ws_1",
          streamId: stream.id,
          stream: {
            ...stream,
            workspaceId: "ws_1",
            rootStreamId: null,
            parentStreamId: null,
            createdBy: "usr_1",
          } as never,
          messageId: "msg_1",
          persona,
          purpose: { kind: "catch_up" },
          policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
        }
      )
      return recall.mock.calls[0]?.[0].memoAudience
    }

    expect({
      aside: await recalledAudienceIn({
        id: "stream_aside",
        type: StreamTypes.ASIDE,
        visibility: Visibilities.PRIVATE,
      }),
      dm: await recalledAudienceIn({ id: "stream_dm", type: StreamTypes.DM, visibility: Visibilities.PRIVATE }),
      channel: await recalledAudienceIn({
        id: "stream_channel",
        type: StreamTypes.CHANNEL,
        visibility: Visibilities.PUBLIC,
      }),
    }).toEqual({
      aside: { kind: "users", userIds: ["usr_1"] },
      dm: { kind: "users", userIds: ["usr_1", "usr_2"] },
      channel: { kind: "room", roomStreamId: "stream_channel" },
    })
  })
})

describe("buildAgentContext device context", () => {
  afterEach(() => mock.restore())

  const phone: DeviceContext = { layout: "mobile", os: "android", installed: true, openDocIds: [] }

  async function volatilePrompt(shareDeviceWithAgents: boolean) {
    spyOn(MessageRepository, "findById").mockResolvedValue({
      id: "msg_1",
      streamId: "stream_pad",
      authorType: "user",
      authorId: "usr_1",
      contentMarkdown: "Where do I change my theme?",
      contentJson: { type: "doc", content: [] },
      createdAt: new Date("2026-10-01T10:00:00Z"),
      reactions: {},
    } as never)
    const getPreferences = mock(async () => ({ ...DEFAULT_USER_PREFERENCES, shareDeviceWithAgents }) as never)
    const context = await buildAgentContext(
      { ...deps, userPreferencesService: { getPreferences } as never },
      {
        workspaceId: "ws_1",
        streamId: "stream_pad",
        stream: {
          id: "stream_pad",
          workspaceId: "ws_1",
          type: StreamTypes.SCRATCHPAD,
          rootStreamId: null,
          parentStreamId: null,
          displayName: "Pad",
          createdBy: "usr_1",
        } as never,
        messageId: "msg_1",
        persona,
        purpose: { kind: "catch_up" },
        policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
      }
    )
    return context.composeSystemPrompt([], { kind: "catch_up" }).volatile
  }

  it("neither reads nor renders the device once sharing is off", async () => {
    const find = spyOn(UserDeviceContextRepository, "find").mockResolvedValue(phone)

    const volatile = await volatilePrompt(false)

    expect(find).not.toHaveBeenCalled()
    expect(volatile).not.toContain("## Device")
  })
})

describe("buildAgentContext people viewer", () => {
  afterEach(() => mock.restore())

  it("should scope people reads to the invoker in a solo private scratchpad and to the room in a channel", async () => {
    const viewerIn = async (stream: { id: string; type: string; visibility: string }) => {
      const context = await buildAgentContext(deps, {
        workspaceId: "ws_1",
        streamId: stream.id,
        stream: {
          ...stream,
          workspaceId: "ws_1",
          rootStreamId: null,
          parentStreamId: null,
          createdBy: "usr_1",
        } as never,
        messageId: "msg_1",
        invokingUserOverride: "usr_1",
        persona,
        purpose: { kind: "catch_up" },
        policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
      })
      return context.peopleViewer
    }

    expect({
      soloScratchpad: await viewerIn({
        id: "stream_pad",
        type: StreamTypes.SCRATCHPAD,
        visibility: Visibilities.PRIVATE,
      }),
      channel: await viewerIn({ id: "stream_channel", type: StreamTypes.CHANNEL, visibility: Visibilities.PUBLIC }),
    }).toEqual({
      soloScratchpad: { kind: "user", userId: "usr_1" },
      channel: { kind: "room", roomStreamId: "stream_channel" },
    })
  })
})

describe("buildAgentContext persona knowledge (context attachments, decision 7)", () => {
  afterEach(() => mock.restore())

  const scratchpad = {
    id: "stream_pad",
    workspaceId: "ws_1",
    type: StreamTypes.SCRATCHPAD,
    rootStreamId: null,
    parentStreamId: null,
    displayName: "Pad",
    createdBy: "usr_1",
  } as never

  it("skips the attachment query entirely for a built-in persona (managed_by system → zero reads)", async () => {
    const listWithContent = spyOn(PersonaAttachmentRepository, "listForPersonaWithContent")

    const context = await buildAgentContext(deps, {
      workspaceId: "ws_1",
      streamId: "stream_pad",
      stream: scratchpad,
      messageId: "msg_1",
      persona, // managedBy: "system"
      purpose: { kind: "catch_up" },
      policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
    })

    expect(listWithContent).not.toHaveBeenCalled()
    expect(joinSystemPrompt(context.composeSystemPrompt([], { kind: "catch_up" }))).not.toContain("## Knowledge")
  })
  it("should leave the persona's attachments home when another workspace reads the room", async () => {
    const listWithContent = spyOn(PersonaAttachmentRepository, "listForPersonaWithContent")
    const sharedRoomDb = {
      query: async (config: { text: string }) =>
        config.text.includes("AS shared") ? { rows: [{ shared: true }], rowCount: 1 } : { rows: [], rowCount: 0 },
    } as never
    const sharedChannel = {
      id: "stream_shared",
      workspaceId: "ws_1",
      type: StreamTypes.CHANNEL,
      visibility: Visibilities.PUBLIC,
      rootStreamId: null,
      parentStreamId: null,
      displayName: "Launch",
      createdBy: "usr_1",
    } as never

    const context = await buildAgentContext(
      { ...deps, db: sharedRoomDb },
      {
        workspaceId: "ws_1",
        streamId: "stream_shared",
        stream: sharedChannel,
        messageId: "msg_1",
        persona: { ...persona, id: "persona_custom", managedBy: "workspace", workspaceId: "ws_1" },
        purpose: { kind: "catch_up" },
        policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
      }
    )

    expect({
      roomShared: context.roomShared,
      attachmentsListed: listWithContent.mock.calls.length,
      knowledgeInPrompt: joinSystemPrompt(context.composeSystemPrompt([], { kind: "catch_up" })).includes(
        "## Knowledge"
      ),
    }).toEqual({ roomShared: true, attachmentsListed: 0, knowledgeInPrompt: false })
  })
})

describe("buildAgentContext bot-turn source gating", () => {
  afterEach(() => mock.restore())

  it("should not expand quoted or shared sources from another stream when a bot turn has no invoking user", async () => {
    const message = (id: string, streamId: string, contentMarkdown: string, content: unknown[] = []) => ({
      id,
      streamId,
      authorType: "user",
      authorId: "usr_author",
      contentMarkdown,
      contentJson: { type: "doc", content },
      createdAt: new Date("2026-10-01T10:00:00Z"),
      reactions: {},
    })
    const sources = new Map([
      ["msg_quote_local", message("msg_quote_local", "stream_pad", "LOCAL QUOTE BODY")],
      ["msg_quote_other", message("msg_quote_other", "stream_other", "OTHER QUOTE BODY")],
      ["msg_share_local", message("msg_share_local", "stream_pad", "LOCAL SHARE BODY")],
      ["msg_share_other", message("msg_share_other", "stream_other", "OTHER SHARE BODY")],
    ])
    const seed = message("msg_seed", "stream_pad", "seed", [
      { type: "quoteReply", attrs: { messageId: "msg_quote_local" } },
      { type: "quoteReply", attrs: { messageId: "msg_quote_other" } },
      { type: "sharedMessage", attrs: { messageId: "msg_share_local" } },
      { type: "sharedMessage", attrs: { messageId: "msg_share_other" } },
    ])
    const trigger = { ...message("msg_bot", "stream_pad", "bot trigger"), authorType: "persona", authorId: "persona_x" }
    spyOn(MessageRepository, "findById").mockResolvedValue(trigger as never)
    const pick = (ids: string[], streamIds?: string[]) =>
      new Map(
        ids.flatMap((id) => {
          const source = sources.get(id)
          return source && (!streamIds || streamIds.includes(source.streamId)) ? [[id, source]] : []
        })
      ) as never
    spyOn(MessageRepository, "findByIdsInStreams").mockImplementation(async (_db, _ws, ids, streamIds) =>
      pick(ids, streamIds)
    )
    spyOn(MessageRepository, "findByIds").mockImplementation(async (_db, _ws, ids) => pick(ids))
    spyOn(SharedMessageRepository, "listBySourceMessageIds").mockResolvedValue([])
    const buildStreamContext = contextBuilder.buildStreamContext
    spyOn(contextBuilder, "buildStreamContext").mockImplementation(async (...args) => ({
      ...(await buildStreamContext(...args)),
      conversationHistory: [seed as never],
    }))

    const context = await buildAgentContext(deps, {
      workspaceId: "ws_1",
      streamId: "stream_pad",
      stream: {
        id: "stream_pad",
        workspaceId: "ws_1",
        type: StreamTypes.SCRATCHPAD,
        rootStreamId: null,
        parentStreamId: null,
        createdBy: "usr_author",
      } as never,
      messageId: "msg_bot",
      persona,
      purpose: { kind: "catch_up" },
      policy: { episode: { kind: "stream" }, maxMessages: 10, maxChars: 10_000, carryDigests: false },
    })

    const rendered = context.streamContext.conversationHistory.map((m) => m.contentMarkdown).join("\n")
    expect({
      invokingUserId: context.invokingUserId,
      localQuote: rendered.includes("LOCAL QUOTE BODY"),
      otherQuote: rendered.includes("OTHER QUOTE BODY"),
      localShare: rendered.includes("LOCAL SHARE BODY"),
      otherShare: rendered.includes("OTHER SHARE BODY"),
    }).toEqual({ invokingUserId: undefined, localQuote: true, otherQuote: false, localShare: true, otherShare: false })
  })
})

/**
 * The readers of memo content pass who reads them. Every case uses three agent memos located in
 * the guest_public stream `loc`, sourced from `loc`, `pub` and `priv` respectively, so a reader that
 * only checks location (the pre-gate behaviour) returns all three and one that passes its audience
 * returns only those whose source it reads. Real rows, real statements (INV-68).
 *
 * `loc` is guest_public, so a guest passes the location filter for every memo here.
 */

import {
  MemoExplorerService,
  MemoRepository,
  StubEmbeddingService,
  StubReranker,
  type MemoAudience,
  PreparedRecall,
  unpinnedResidency,
} from "@threahq/memory"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { AuthoredByKinds, StreamTypes, Visibilities, type Visibility } from "@threahq/types"
import { memoAudienceForSpec } from "../../src/features/agents"
import { createMemoHandlers, createThreaMemoryHost } from "../../src/features/memos"
import { MessageRepository } from "../../src/features/messaging"
import { StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { createStreamContextService, StreamContextRepository } from "../../src/features/stream-context"
import { LinkPreviewService } from "../../src/features/link-previews"
import { getAppOrigins } from "../../src/features/link-previews/config"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { memoId, messageId, streamContextItemId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupTestDatabase, testMessageContent, withTransaction } from "./setup"

const memoryHost = createThreaMemoryHost({ residency: unpinnedResidency })

const TOKEN = "zephyrquartz"

function axis(index: number): number[] {
  const vector = new Array(1536).fill(0)
  vector[index] = 1
  return vector
}

describe("memo readers pass their audience", () => {
  let pool: Pool
  let ws: string
  let member: string
  let guest: string

  const stream = {
    loc: streamId(),
    pub: streamId(),
    priv: streamId(),
    roomGuest: streamId(),
    roomAll: streamId(),
    roomGuestThread: streamId(),
  }

  const memos = {} as Record<"visible" | "leaksPublic" | "leaksPrivate", string>
  const labelOf = (id: string) => Object.entries(memos).find(([, memo]) => memo === id)?.[0] ?? id
  const labels = (ids: string[]) => ids.map(labelOf).sort()

  let explorer: MemoExplorerService
  let sequence = 1n

  async function seedMemo(label: keyof typeof memos, sources: string[]): Promise<void> {
    const id = memoId()
    const msgId = messageId()
    memos[label] = id
    await withTransaction(pool, async (client) => {
      await MessageRepository.insert(client, {
        workspaceId: ws,
        id: msgId,
        streamId: stream.loc,
        sequence: sequence++,
        authorId: member,
        authorType: "user",
        ...testMessageContent("source"),
      })
      await MemoRepository.insert(client, {
        id,
        workspaceId: ws,
        memoType: "message",
        sourceMessageId: msgId,
        title: `${TOKEN} ${label}`,
        abstract: "abstract",
        keyPoints: [],
        sourceMessageIds: [msgId],
        participantIds: [member],
        knowledgeType: "decision",
        tags: [],
        status: "active",
        authoredByKind: AuthoredByKinds.AGENT,
        sourceStreamIds: sources,
      })
      await MemoRepository.updateEmbedding(client, ws, id, axis(0))
    })
  }

  const permissionsFor = (audience: MemoAudience, viewer: string) => ({
    accessibleStreamIds: [stream.loc],
    userId: viewer,
    audiences: [audience],
  })

  const memoLandmark = (refId: string, room: string, root: string) => ({
    id: streamContextItemId(),
    workspaceId: ws,
    streamId: room,
    rootStreamId: root,
    category: "memo" as const,
    refKind: "memo" as const,
    refId,
    groupKey: refId,
    sourceMessageId: null,
    authorId: member,
    occurredAt: new Date(),
    sequence: null,
    snippet: "memo",
    detail: {},
  })

  beforeAll(async () => {
    pool = await setupTestDatabase()
    ws = workspaceId()
    const owner = userId()

    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: ws,
        name: "Memo Readers",
        slug: `memo-readers-${ws}`,
        createdBy: owner,
      })
      member = (await addTestMember(client, ws, owner)).id
      guest = (await addTestMember(client, ws, userId(), "guest")).id

      const channels: [string, Visibility][] = [
        [stream.loc, Visibilities.GUEST_PUBLIC],
        [stream.pub, Visibilities.PUBLIC],
        [stream.priv, Visibilities.PRIVATE],
        [stream.roomGuest, Visibilities.PRIVATE],
        [stream.roomAll, Visibilities.PRIVATE],
      ]
      for (const [id, visibility] of channels) {
        await StreamRepository.insert(client, {
          id,
          workspaceId: ws,
          type: StreamTypes.CHANNEL,
          visibility,
          slug: `s-${id.slice(-8)}`,
          createdBy: member,
        })
      }
      await StreamRepository.insert(client, {
        id: stream.roomGuestThread,
        workspaceId: ws,
        type: StreamTypes.THREAD,
        visibility: Visibilities.PRIVATE,
        parentStreamId: stream.roomGuest,
        rootStreamId: stream.roomGuest,
        createdBy: member,
      })
      const memberships: [string, string][] = [
        [stream.priv, member],
        [stream.roomGuest, member],
        [stream.roomGuest, guest],
        [stream.roomAll, member],
      ]
      for (const [roomId, memberId] of memberships) {
        await StreamMemberRepository.insert(client, ws, roomId, memberId)
      }
    })

    await seedMemo("visible", [stream.loc])
    await seedMemo("leaksPublic", [stream.pub])
    await seedMemo("leaksPrivate", [stream.priv])

    explorer = new MemoExplorerService({
      host: memoryHost,
      pool,
      embeddingService: new StubEmbeddingService(),
      reranker: new StubReranker(),
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should hide a memo from a guest in search and by id while a member gets it", async () => {
    const guestAudience: MemoAudience = { kind: "users", userIds: [guest] }
    const memberAudience: MemoAudience = { kind: "users", userIds: [member] }
    const search = (audience: MemoAudience, viewer: string) =>
      explorer.search({
        workspaceId: ws,
        permissions: permissionsFor(audience, viewer),
        query: TOKEN,
        embedding: axis(0),
        mode: "fast",
        semanticDistanceThreshold: null,
      })
    const detail = async (audience: MemoAudience, viewer: string) =>
      Object.fromEntries(
        await Promise.all(
          Object.entries(memos).map(async ([label, id]) => [
            label,
            (await explorer.getById(ws, id, permissionsFor(audience, viewer)))?.memo.id === id,
          ])
        )
      )

    const [guestHits, memberHits, guestDetail, memberDetail] = await Promise.all([
      search(guestAudience, guest),
      search(memberAudience, member),
      detail(guestAudience, guest),
      detail(memberAudience, member),
    ])

    expect({
      guestHits: labels(guestHits.map((hit) => hit.memo.id)),
      memberHits: labels(memberHits.map((hit) => hit.memo.id)),
      guestDetail,
      memberDetail,
    }).toEqual({
      guestHits: ["visible"],
      memberHits: ["leaksPrivate", "leaksPublic", "visible"],
      guestDetail: { visible: true, leaksPublic: false, leaksPrivate: false },
      memberDetail: { visible: true, leaksPublic: true, leaksPrivate: true },
    })
  })

  test("should recall for a room only what every reader of the room can read", async () => {
    const recall = new PreparedRecall({
      memoExplorerService: explorer,
      scorer: { score: async (_query, candidates) => candidates.map(() => 1) },
      analyticsReporter: new DisabledAnalyticsReporter(),
    })
    const recallFor = async (roomStreamId: string) => {
      const result = await recall.recall({
        workspaceId: ws,
        invokingUserId: member,
        surface: "companion",
        query: TOKEN,
        accessibleStreamIds: new Set([stream.loc]),
        memoViewerUserId: undefined,
        memoAudience: memoAudienceForSpec({ type: "room_readable", roomStreamId }),
        asker: undefined,
      })
      return labels(result.memos.map((memo) => memo.id))
    }

    const [guestRoom, memberRoom] = await Promise.all([recallFor(stream.roomGuest), recallFor(stream.roomAll)])

    expect({ guestRoom, memberRoom }).toEqual({
      guestRoom: ["visible"],
      memberRoom: ["leaksPublic", "visible"],
    })
  })

  test("should list the memo landmarks in a room that the viewer reads, whoever else is in the room", async () => {
    const service = createStreamContextService({ pool })
    const landmarks = Object.values(memos).flatMap((id) =>
      [stream.roomGuest, stream.roomAll].map((room) => memoLandmark(id, room, room))
    )
    await StreamContextRepository.insertMany(pool, landmarks)

    const feed = async (viewer: string, room: string) => {
      const response = await service.list({
        workspaceId: ws,
        userId: viewer,
        streamId: room,
        scope: "tree",
        category: "memo",
        limit: 40,
      })
      return { shown: labels(response.items.map((item) => item.refId)), counted: response.counts?.memo }
    }

    const [memberInGuestRoom, memberInMemberRoom, guestInGuestRoom] = await Promise.all([
      feed(member, stream.roomGuest),
      feed(member, stream.roomAll),
      feed(guest, stream.roomGuest),
    ])

    expect({ memberInGuestRoom, memberInMemberRoom, guestInGuestRoom }).toEqual({
      memberInGuestRoom: { shown: ["leaksPrivate", "leaksPublic", "visible"], counted: 3 },
      memberInMemberRoom: { shown: ["leaksPrivate", "leaksPublic", "visible"], counted: 3 },
      guestInGuestRoom: { shown: ["visible"], counted: 1 },
    })
  })

  test("should list a thread's memo landmarks by what the viewer reads", async () => {
    const service = createStreamContextService({ pool })
    await StreamContextRepository.insertMany(
      pool,
      Object.values(memos).map((id) => memoLandmark(id, stream.roomGuestThread, stream.roomGuest))
    )

    const feed = async (viewer: string) => {
      const response = await service.list({
        workspaceId: ws,
        userId: viewer,
        streamId: stream.roomGuestThread,
        scope: "stream",
        category: "memo",
        limit: 40,
      })
      return labels(response.items.map((item) => item.refId))
    }

    const [memberView, guestView] = await Promise.all([feed(member), feed(guest)])

    expect({ memberView, guestView }).toEqual({
      memberView: ["leaksPrivate", "leaksPublic", "visible"],
      guestView: ["visible"],
    })
  })

  test("should hide from an anchored memo search what the anchor room cannot read when the member could", async () => {
    const handlers = createMemoHandlers({ pool, memoExplorerService: explorer })
    const search = async (anchorStreamId?: string) => {
      let sent: { results: Array<{ memo: { id: string } }> } | undefined
      const res = {
        locals: {},
        json: (body: typeof sent) => {
          sent = body
        },
      } as unknown as Response
      const req = {
        user: { id: member },
        workspaceId: ws,
        body: { query: TOKEN, exact: true, anchorStreamId },
      } as unknown as Request
      await handlers.search(req, res)
      return labels((sent?.results ?? []).map((result) => result.memo.id))
    }

    const [anchored, unanchored] = await Promise.all([search(stream.roomGuest), search()])

    expect({ anchored, unanchored }).toEqual({
      anchored: ["visible"],
      unanchored: ["leaksPrivate", "leaksPublic", "visible"],
    })
  })

  test("should preview a memo link as private to a guest who cannot read its sources and in full to a member", async () => {
    const previews = new LinkPreviewService({
      pool,
      memoExplorerService: explorer,
      streamService: {} as never,
      delegationService: {} as never,
    })
    const url = `${getAppOrigins()[0]}/w/${ws}/memos/${memos.leaksPrivate}`

    const [guestPreview, memberPreview] = await Promise.all([
      previews.resolveInAppLinkByUrl(ws, guest, url),
      previews.resolveInAppLinkByUrl(ws, member, url),
    ])

    expect({ guestPreview, memberPreview }).toEqual({
      guestPreview: { kind: "memo", accessTier: "private" },
      memberPreview: {
        kind: "memo",
        accessTier: "full",
        title: `${TOKEN} leaksPrivate`,
        abstract: "abstract",
        knowledgeType: "decision",
        sourceStreamName: `s-${stream.loc.slice(-8)}`,
      },
    })
  })
})

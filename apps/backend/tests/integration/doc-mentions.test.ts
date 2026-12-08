import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import * as Y from "yjs"
import { AuthorTypes, type JSONContent, type Stream } from "@threahq/types"
import {
  DOC_MENTION_QUIET_MS,
  DocAgentService,
  DocMentionService,
  DocRepository,
  DocService,
  decodeUpdateBase64,
  encodeUpdateBase64,
  writeContentJson,
  ydocToContentJson,
} from "../../src/features/docs"
import { docMentionSettleJobId } from "../../src/features/docs/mention-service"
import { StreamEventRepository, StreamService } from "../../src/features/streams"
import { BotChannelService } from "../../src/features/api-keys"
import { EventService } from "../../src/features/messaging/event-service"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { JobQueues } from "../../src/lib/queue"
import { blockId, personaId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupIsolatedTestDatabase, withTransaction } from "./setup"

let pool: Pool
let cleanup: () => Promise<void>
let streamService: StreamService
let docService: DocService
let eventService: EventService
let wsId: string
let owner: string
let peer: string
let peerSlug: string

beforeAll(async () => {
  const db = await setupIsolatedTestDatabase("doc-mentions")
  pool = db.pool
  cleanup = db.cleanup
  streamService = new StreamService(pool)
  docService = new DocService({ pool })
  eventService = new EventService(pool)
  wsId = workspaceId()
  await withTransaction(pool, async (client) => {
    owner = (await addTestMember(client, wsId, userId())).id
    const peerUser = await addTestMember(client, wsId, userId())
    peer = peerUser.id
    peerSlug = peerUser.slug
    await WorkspaceRepository.insert(client, {
      id: wsId,
      name: "Doc Mentions Workspace",
      slug: `doc-mentions-${wsId.toLowerCase()}`,
      createdBy: owner,
    })
  })
})

afterAll(async () => {
  await cleanup()
})

const text = (value: string): JSONContent => ({ type: "text", text: value })
const mention = (id: string): JSONContent => ({ type: "mention", attrs: { id, slug: `slug-${id}` } })

function block(id: string, ...content: JSONContent[]): JSONContent {
  return { type: "paragraph", attrs: { blockId: id }, content }
}

async function write(docId: string, blocks: JSONContent[], author = owner): Promise<void> {
  const { state } = await docService.get({ workspaceId: wsId, userId: owner, docId })
  const ydoc = new Y.Doc()
  Y.applyUpdate(ydoc, decodeUpdateBase64(state))
  const update = encodeUpdateBase64(writeContentJson(ydoc, { ...ydocToContentJson(ydoc), content: blocks }))
  await docService.postUpdate({ workspaceId: wsId, userId: author, docId, update })
}

let slugCounter = 0
async function createDoc(visibility: "public" | "private" = "public", memberIds: string[] = []): Promise<Stream> {
  const host = await streamService.createChannel({
    workspaceId: wsId,
    slug: `doc-mentions-${visibility}-${++slugCounter}`,
    visibility,
    createdBy: owner,
    memberIds,
  })
  return streamService.create({ workspaceId: wsId, type: "doc", parentStreamId: host.id, createdBy: owner })
}

/** "quiet": the doc's edits so far are moved back past the quiet window first; "typing": they stay fresh. */
type Clock = "quiet" | "typing"

async function ageEdits(docId: string): Promise<void> {
  await pool.query(
    `UPDATE stream_events SET created_at = created_at - make_interval(secs => $3)
     WHERE workspace_id = $1 AND stream_id = $2 AND event_type = 'doc:edited'`,
    [wsId, docId, (DOC_MENTION_QUIET_MS * 2) / 1000]
  )
}

function buildService() {
  const sent: unknown[][] = []
  const send = async (...args: unknown[]) => {
    sent.push(args)
    return "queued"
  }
  return { service: new DocMentionService({ pool, jobQueue: { send } as never }), sent }
}

async function settle(docId: string, clock: Clock, actorId = owner) {
  if (clock === "quiet") await ageEdits(docId)
  return buildService().service.settle({ workspaceId: wsId, docId, actorId })
}

async function docMentions(docId: string) {
  const result = await pool.query<{
    id: string
    user_id: string
    message_id: string
    actor_id: string
    actor_type: string
    context: Record<string, unknown>
  }>(
    `SELECT id, user_id, message_id, actor_id, actor_type, context FROM user_activity
     WHERE workspace_id = $1 AND stream_id = $2 AND activity_type = 'doc_mention' ORDER BY created_at, id`,
    [wsId, docId]
  )
  return result.rows.map((row) => ({
    userId: row.user_id,
    blockId: row.message_id,
    actorId: row.actor_id,
    actorType: row.actor_type,
    context: row.context,
  }))
}

async function firstLine(docId: string, id: string): Promise<string> {
  const section = await DocRepository.findSection(pool, wsId, docId, id)
  return section!.markdown.split("\n")[0]!
}

async function lastEdit(docId: string) {
  return (await StreamEventRepository.list(pool, wsId, docId, { types: ["doc:edited"] })).at(-1)!
}

describe("doc mention settle", () => {
  test("should notify the mentioned user once the author has left the block alone for the quiet window", async () => {
    const doc = await createDoc()
    const id = blockId()
    await write(doc.id, [block(id, text("Ping "), mention(peer), text(" about rotation"))])

    const result = await settle(doc.id, "quiet")
    const rows = await docMentions(doc.id)
    const outbox = await pool.query<{ activity_id: string; target: string }>(
      `SELECT payload->'activity'->>'id' AS activity_id, payload->>'targetUserId' AS target FROM outbox
       WHERE event_type = 'activity:created' AND payload->'activity'->>'streamId' = $1`,
      [doc.id]
    )

    expect({ result, rows, outbox: outbox.rows }).toEqual({
      result: { status: "settled", activityIds: [expect.any(String)] },
      rows: [
        {
          userId: peer,
          blockId: id,
          actorId: owner,
          actorType: AuthorTypes.USER,
          context: { contentPreview: await firstLine(doc.id, id), streamName: null },
        },
      ],
      outbox: [{ activity_id: result.status === "settled" ? result.activityIds[0]! : "", target: peer }],
    })
  })

  test("should notify nobody and requeue at the quiet deadline while the author is still in the block", async () => {
    const doc = await createDoc()
    await write(doc.id, [block(blockId(), text("Ping "), mention(peer))])
    const edit = await lastEdit(doc.id)
    const { service, sent } = buildService()

    const result = await service.settle({ workspaceId: wsId, docId: doc.id, actorId: owner })
    const processAfter = new Date(edit.createdAt.getTime() + DOC_MENTION_QUIET_MS)

    expect({ result, sent, rows: await docMentions(doc.id) }).toEqual({
      result: { status: "requeued", processAfter, activityIds: [] },
      sent: [
        [
          JobQueues.DOC_MENTION_SETTLE,
          { workspaceId: wsId, docId: doc.id, actorId: owner, hop: 1 },
          { processAfter, messageId: docMentionSettleJobId(doc.id, owner, processAfter, 1) },
        ],
      ],
      rows: [],
    })
  })

  test("should mint a settle id distinct from the hop-0 id when a requeue lands in the same quiet window", async () => {
    const doc = await createDoc()
    await write(doc.id, [block(blockId(), text("Ping "), mention(peer))])
    const edit = await lastEdit(doc.id)
    const { service, sent } = buildService()

    await service.settle({ workspaceId: wsId, docId: doc.id, actorId: owner })
    const processAfter = new Date(edit.createdAt.getTime() + DOC_MENTION_QUIET_MS)
    const requeuedId = (sent[0]?.[2] as { messageId?: string } | undefined)?.messageId

    expect({
      requeued: requeuedId !== undefined,
      sameAsHop0: requeuedId === docMentionSettleJobId(doc.id, owner, processAfter),
    }).toEqual({ requeued: true, sameAsHop0: false })
  })

  test("should not notify a mentioned user who cannot read the doc", async () => {
    const doc = await createDoc("private")
    await write(doc.id, [block(blockId(), text("Ping "), mention(peer))])

    expect({ result: await settle(doc.id, "quiet"), rows: await docMentions(doc.id) }).toEqual({
      result: { status: "nothing" },
      rows: [],
    })
  })

  test("should notify a mentioned user who reads the doc through a share grant", async () => {
    const doc = await createDoc("private")
    const open = await streamService.createChannel({
      workspaceId: wsId,
      slug: `doc-mentions-share-${++slugCounter}`,
      visibility: "public",
      createdBy: owner,
    })
    await eventService.createMessage({
      workspaceId: wsId,
      streamId: open.id,
      authorId: owner,
      authorType: "user",
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "docEmbed", attrs: { docId: doc.id, title: "Plan" } }] }],
      },
      contentMarkdown: "shared",
      confirmedPrivacyWarning: true,
    })
    await write(doc.id, [block(blockId(), text("Ping "), mention(peer))])

    await settle(doc.id, "quiet")

    expect((await docMentions(doc.id)).map((row) => row.userId)).toEqual([peer])
  })

  test("should notify at once for an agent rewrite, attributed to the agent", async () => {
    const doc = await createDoc()
    await write(doc.id, [block(blockId(), text("Owner: TBD"))])
    const agent = new DocAgentService({
      pool,
      docService,
      streamService,
      botChannelService: new BotChannelService({ pool }),
    })
    const persona = personaId()
    const written = await agent.editDoc(
      {
        workspaceId: wsId,
        hostStreamId: doc.parentStreamId,
        principal: { kind: "user", userId: owner },
        actor: { actorId: persona, actorType: AuthorTypes.PERSONA },
      },
      { docId: doc.id, reason: "Assign owner", edits: [{ old: "TBD", new: `[@${peerSlug}](user:${peer})` }] }
    )

    const result = await settle(doc.id, "typing", persona)

    expect({
      written: written.status,
      status: result.status,
      rows: (await docMentions(doc.id)).map(({ userId: user, actorId, actorType }) => ({ user, actorId, actorType })),
    }).toEqual({
      written: "applied",
      status: "settled",
      rows: [{ user: peer, actorId: persona, actorType: AuthorTypes.PERSONA }],
    })
  })
})

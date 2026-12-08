/**
 * Doc create and edit paths against the real schema (INV-68): creation under a
 * host, Yjs updates from concurrent clients converging on the server state,
 * server-stamped block ids, the write gate, snapshot replay, and the outbox
 * rows each write leaves for the dispatcher.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import * as Y from "yjs"
import type { DocCreatedEventPayload, JSONContent, Stream } from "@threahq/types"
import {
  DocRepository,
  DocService,
  decodeUpdateBase64,
  encodeUpdateBase64,
  loadDocState,
  projectDoc,
  writeContentJson,
  ydocToContentJson,
} from "../../src/features/docs"
import { StreamEventRepository, StreamService } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { MessageRepository } from "../../src/features/messaging"
import { AttachmentRepository, type InsertAttachmentParams } from "../../src/features/attachments"
import { resolveDeliveryGroups, docReadersGroup, streamGroup, type OutboxEvent } from "../../src/lib/outbox"
import { attachmentId, blockId, messageId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupIsolatedTestDatabase, testMessageContent, withTransaction } from "./setup"

let pool: Pool
let cleanup: () => Promise<void>
let streamService: StreamService
let docService: DocService
let wsId: string
let owner: string
let peer: string
let outsider: string

beforeAll(async () => {
  const db = await setupIsolatedTestDatabase("docs-service")
  pool = db.pool
  cleanup = db.cleanup
  streamService = new StreamService(pool)
  docService = new DocService({ pool })
  wsId = workspaceId()
  await withTransaction(pool, async (client) => {
    owner = (await addTestMember(client, wsId, userId())).id
    peer = (await addTestMember(client, wsId, userId())).id
    outsider = (await addTestMember(client, wsId, userId())).id
    await WorkspaceRepository.insert(client, {
      id: wsId,
      name: "Docs Service Test Workspace",
      slug: `docs-service-ws-${wsId.toLowerCase()}`,
      createdBy: owner,
    })
  })
})

afterAll(async () => {
  await cleanup()
})

let slugCounter = 0
function createChannel(visibility: "public" | "private"): Promise<Stream> {
  return streamService.createChannel({
    workspaceId: wsId,
    slug: `docs-${visibility}-${++slugCounter}`,
    visibility,
    createdBy: owner,
    memberIds: [peer],
  })
}

function createDoc(hostId: string, createdBy = owner): Promise<Stream> {
  return streamService.create({ workspaceId: wsId, type: "doc", parentStreamId: hostId, createdBy })
}

const paragraph = (text: string, id?: string): JSONContent => ({
  type: "paragraph",
  ...(id && { attrs: { blockId: id } }),
  content: [{ type: "text", text }],
})

function appendBlock(ydoc: Y.Doc, block: JSONContent): string {
  const json = ydocToContentJson(ydoc)
  return encodeUpdateBase64(writeContentJson(ydoc, { ...json, content: [...(json.content ?? []), block] }))
}

/** A client that tracks the server's log the way a reconnecting tab does. */
async function openClient(docId: string, userIdForClient: string) {
  const { state, seq } = await docService.get({ workspaceId: wsId, userId: userIdForClient, docId })
  const ydoc = new Y.Doc()
  Y.applyUpdate(ydoc, decodeUpdateBase64(state))
  let seen = seq
  return {
    ydoc,
    async sync() {
      const { updates } = await docService.listUpdates({
        workspaceId: wsId,
        userId: userIdForClient,
        docId,
        after: seen,
      })
      for (const update of updates) Y.applyUpdate(ydoc, decodeUpdateBase64(update.update))
      seen = updates.at(-1)?.seq ?? seen
    },
  }
}

async function seedAttachment(
  uploadedBy: string,
  overrides: Partial<Pick<InsertAttachmentParams, "safetyStatus" | "streamId" | "e2eOnly">> = {}
): Promise<string> {
  const id = attachmentId()
  await AttachmentRepository.insert(pool, {
    id,
    workspaceId: wsId,
    uploadedBy,
    filename: "diagram.png",
    mimeType: "image/png",
    sizeBytes: 12,
    storagePath: `${wsId}/${id}/diagram.png`,
    safetyStatus: "clean",
    ...overrides,
  })
  return id
}

const attachmentParagraph = (ids: string[]): JSONContent => ({
  type: "paragraph",
  content: ids.map((id) => ({
    type: "attachmentReference",
    attrs: {
      id,
      filename: "diagram.png",
      mimeType: "image/png",
      sizeBytes: 12,
      status: "uploaded",
      imageIndex: null,
      error: null,
      display: "inline",
    },
  })),
})

function post(docId: string, update: string, userIdForPost = owner) {
  return docService.postUpdate({ workspaceId: wsId, userId: userIdForPost, docId, update })
}

async function serverJson(docId: string): Promise<JSONContent> {
  const { state } = await docService.get({ workspaceId: wsId, userId: owner, docId })
  return ydocToContentJson(loadDocState({ snapshot: decodeUpdateBase64(state), updates: [] }))
}

async function outboxRows(eventType: string, streamId: string): Promise<OutboxEvent[]> {
  const result = await pool.query<{ id: string; event_type: string; payload: Record<string, unknown> }>(
    `SELECT id, event_type, payload FROM outbox WHERE event_type = $1 AND payload->>'streamId' = $2 ORDER BY id`,
    [eventType, streamId]
  )
  return result.rows.map(
    (row) =>
      ({ id: BigInt(row.id), eventType: row.event_type, payload: row.payload, createdAt: new Date() }) as OutboxEvent
  )
}

describe("DocService", () => {
  test("should converge two clients and the stored projection when they post interleaved updates", async () => {
    const channel = await createChannel("public")
    const doc = await createDoc(channel.id)
    const alice = await openClient(doc.id, owner)
    const bob = await openClient(doc.id, peer)

    await post(doc.id, appendBlock(alice.ydoc, paragraph("Alice one", blockId())), owner)
    await post(doc.id, appendBlock(bob.ydoc, paragraph("Bob one", blockId())), peer)
    await alice.sync()
    await post(doc.id, appendBlock(alice.ydoc, paragraph("Alice two", blockId())), owner)
    await post(doc.id, appendBlock(bob.ydoc, paragraph("Bob two", blockId())), peer)
    await alice.sync()
    await bob.sync()

    const server = await serverJson(doc.id)
    const projection = projectDoc(server, doc.id)
    expect({
      alice: ydocToContentJson(alice.ydoc),
      bob: ydocToContentJson(bob.ydoc),
      blocks: server.content?.length,
      body: (await DocRepository.findHead(pool, wsId, doc.id))?.bodyMarkdown,
      sections: await DocRepository.listSections(pool, wsId, doc.id),
    }).toEqual({
      alice: server,
      bob: server,
      blocks: 4,
      body: projection.bodyMarkdown,
      sections: projection.sections,
    })
  })

  test("should hide a doc under a private channel when a non-member reads or writes it", async () => {
    const channel = await createChannel("private")
    const doc = await createDoc(channel.id)
    const client = await openClient(doc.id, owner)
    const update = appendBlock(client.ydoc, paragraph("Members only", blockId()))

    await expect(docService.get({ workspaceId: wsId, userId: outsider, docId: doc.id })).rejects.toMatchObject({
      status: 404,
    })
    await expect(post(doc.id, update, outsider)).rejects.toMatchObject({ status: 404 })
  })

  test("should refuse a doc when the host is a thread or end-to-end encrypted", async () => {
    const channel = await createChannel("public")
    const anchor = messageId()
    await withTransaction(pool, (client) =>
      MessageRepository.insert(client, {
        workspaceId: wsId,
        id: anchor,
        streamId: channel.id,
        sequence: 1n,
        authorId: owner,
        authorType: "user",
        ...testMessageContent("anchor"),
      })
    )
    const thread = await streamService.createThreadInternal({
      workspaceId: wsId,
      parentStreamId: channel.id,
      parentAnchorId: anchor,
      createdBy: owner,
    })
    const sealed = await streamService.createScratchpad({
      workspaceId: wsId,
      createdBy: owner,
      e2e: { ownerKeyId: "e2ek_docs_test" },
    })

    await expect(createDoc(thread.id)).rejects.toMatchObject({ status: 400, code: "DOC_HOST_TYPE_INVALID" })
    await expect(createDoc(sealed.id)).rejects.toMatchObject({ status: 400, code: "DOC_E2E_HOST_NOT_ALLOWED" })
  })

  test("should store nothing when the same update is posted twice", async () => {
    const channel = await createChannel("public")
    const doc = await createDoc(channel.id)
    const client = await openClient(doc.id, owner)
    const update = appendBlock(client.ydoc, paragraph("Sent twice", blockId()))

    const first = await post(doc.id, update)
    const second = await post(doc.id, update)

    const edited = (await StreamEventRepository.list(pool, wsId, doc.id, { viewerId: owner })).filter(
      (event) => event.eventType === "doc:edited"
    )
    expect({
      second,
      stored: (await DocRepository.listUpdatesAfter(pool, wsId, doc.id, 0)).map(({ seq, update }) => ({
        seq,
        update: encodeUpdateBase64(update),
      })),
      edited: edited.map((event) => event.payload),
      outbox: (await outboxRows("doc:updated", doc.id)).map((row) => (row.payload as { seq: number }).seq),
    }).toEqual({
      second: { seq: first.seq, applied: false, touchedBlockIds: [] },
      stored: [{ seq: first.seq, update }],
      edited: [{ seq: first.seq, touchedBlockIds: first.touchedBlockIds }],
      outbox: [first.seq],
    })
  })

  test("should refuse the update and leave the head when the bytes are not an applicable Yjs update", async () => {
    const channel = await createChannel("public")
    const doc = await createDoc(channel.id)
    const origin = await openClient(doc.id, owner)
    await post(doc.id, appendBlock(origin.ydoc, paragraph("Seen", blockId())))
    appendBlock(origin.ydoc, paragraph("Never posted", blockId()))
    const dependent = appendBlock(origin.ydoc, paragraph("Depends on it", blockId()))

    await expect(post(doc.id, Buffer.from("not a yjs update").toString("base64"))).rejects.toMatchObject({
      status: 400,
      code: "DOC_UPDATE_INVALID",
    })
    await expect(post(doc.id, dependent)).rejects.toMatchObject({ status: 400, code: "DOC_UPDATE_NOT_APPLICABLE" })
    const head = await DocRepository.findHead(pool, wsId, doc.id)
    expect({
      updateSeq: head?.updateSeq,
      bodyMarkdown: head?.bodyMarkdown,
      storedSeqs: (await DocRepository.listUpdatesAfter(pool, wsId, doc.id, 0)).map((update) => update.seq),
    }).toEqual({ updateSeq: 1, bodyMarkdown: "Seen", storedSeqs: [1] })
  })

  test("should repair the merged state and keep the later client in sync when two valid edits merge into a schema-invalid doc", async () => {
    const channel = await createChannel("public")
    const doc = await createDoc(channel.id)
    const setup = await openClient(doc.id, owner)
    const list: JSONContent = {
      type: "bulletList",
      attrs: { blockId: blockId() },
      content: [{ type: "listItem", content: [paragraph("a", blockId()), paragraph("b", blockId())] }],
    }
    const tail = paragraph("tail", blockId())
    await post(doc.id, encodeUpdateBase64(writeContentJson(setup.ydoc, { type: "doc", content: [list, tail] })))

    const alice = await openClient(doc.id, owner)
    const bob = await openClient(doc.id, peer)
    const withListItem = (content: JSONContent[]): JSONContent => ({
      type: "doc",
      content: [{ ...list, content: [{ type: "listItem", content }] }, tail],
    })
    const [first, second] = list.content![0]!.content!
    await post(doc.id, encodeUpdateBase64(writeContentJson(alice.ydoc, withListItem([second!]))), owner)
    const codeBlock: JSONContent = { type: "codeBlock", content: [{ type: "text", text: "b" }] }
    const merged = await post(
      doc.id,
      encodeUpdateBase64(writeContentJson(bob.ydoc, withListItem([first!, codeBlock]))),
      peer
    )
    await bob.sync()
    const later = await post(doc.id, appendBlock(bob.ydoc, paragraph("Bob later", blockId())), peer)
    await bob.sync()

    const { updates } = await docService.listUpdates({ workspaceId: wsId, userId: owner, docId: doc.id, after: 2 })
    const server = await serverJson(doc.id)
    const head = await DocRepository.findHead(pool, wsId, doc.id)
    const { sections } = await docService.get({ workspaceId: wsId, userId: owner, docId: doc.id })
    expect({
      merged: merged.seq,
      later: later.seq,
      actors: updates.map(({ seq, actorType }) => ({ seq, actorType })),
      server: server.content?.map((block) => block.type),
      bob: ydocToContentJson(bob.ydoc),
      projected: {
        bodyJson: head?.bodyJson,
        sections: sections.map(({ blockId, markdown }) => ({ blockId, markdown })),
      },
    }).toEqual({
      merged: 4,
      later: 5,
      actors: [
        { seq: 3, actorType: "user" },
        { seq: 4, actorType: "system" },
        { seq: 5, actorType: "user" },
      ],
      server: ["paragraph", "paragraph"],
      bob: server,
      projected: {
        bodyJson: server,
        sections: projectDoc(server, doc.id).sections.map(({ blockId, markdown }) => ({ blockId, markdown })),
      },
    })
  })

  test("should store both updates and both edits when two clients post concurrently", async () => {
    const channel = await createChannel("public")
    const doc = await createDoc(channel.id)
    const alice = await openClient(doc.id, owner)
    const bob = await openClient(doc.id, peer)

    const results = await Promise.all([
      post(doc.id, appendBlock(alice.ydoc, paragraph("Alice", blockId())), owner),
      post(doc.id, appendBlock(bob.ydoc, paragraph("Bob", blockId())), peer),
    ])

    const { sections } = await docService.get({ workspaceId: wsId, userId: owner, docId: doc.id })
    expect({
      seqs: results.map((result) => result.seq).sort(),
      text: sections.map((section) => section.markdown).sort(),
    }).toEqual({ seqs: [1, 2], text: ["Alice", "Bob"] })
  })

  test("should bind only the poster's own unbound, shareable, plaintext uploads to the doc when an update references attachments", async () => {
    const channel = await createChannel("private")
    const doc = await createDoc(channel.id)
    const own = await seedAttachment(owner)
    const others = await seedAttachment(peer)
    const sent = await seedAttachment(owner)
    const quarantined = await seedAttachment(owner, { safetyStatus: "quarantined" })
    const elsewhere = await seedAttachment(owner, { streamId: channel.id })
    const sealed = await seedAttachment(owner, { safetyStatus: "e2e_unscanned", e2eOnly: true })
    const sentMessage = messageId()
    await AttachmentRepository.attachToMessage(pool, wsId, [sent], sentMessage, channel.id)
    const client = await openClient(doc.id, owner)
    const ids = [own, others, sent, quarantined, elsewhere, sealed]

    await post(doc.id, appendBlock(client.ydoc, attachmentParagraph(ids)))

    const bindings = Object.fromEntries(
      (await AttachmentRepository.findByIds(pool, wsId, ids)).map((row) => [
        row.id,
        { streamId: row.streamId, messageId: row.messageId },
      ])
    )
    expect({
      bindings,
      memberReads: (await streamService.tryAccess(doc.id, wsId, peer))?.id ?? null,
      outsiderReads: (await streamService.tryAccess(doc.id, wsId, outsider))?.id ?? null,
    }).toEqual({
      bindings: {
        [own]: { streamId: doc.id, messageId: null },
        [others]: { streamId: null, messageId: null },
        [sent]: { streamId: channel.id, messageId: sentMessage },
        [quarantined]: { streamId: null, messageId: null },
        [elsewhere]: { streamId: channel.id, messageId: null },
        [sealed]: { streamId: null, messageId: null },
      },
      memberReads: doc.id,
      outsiderReads: null,
    })
  })

  test("should write a broadcast doc:created row in the host and route outbox rows when a doc is created and edited", async () => {
    const channel = await createChannel("public")
    const doc = await createDoc(channel.id)
    const client = await openClient(doc.id, owner)
    const { seq, touchedBlockIds } = await post(doc.id, appendBlock(client.ydoc, paragraph("Routed", blockId())))

    const hostRows = (await StreamEventRepository.list(pool, wsId, channel.id, { viewerId: peer })).filter(
      (event) => event.eventType === "doc:created"
    )
    const created = (await outboxRows("stream:created", doc.id))[0]!
    const docCreated = (await outboxRows("stream:doc_created", channel.id))[0]!
    const updated = await outboxRows("doc:updated", doc.id)

    expect(hostRows).toHaveLength(1)
    expect(hostRows[0]!.broadcastSequence).not.toBeNull()
    expect({
      stream: { type: doc.type, parentStreamId: doc.parentStreamId, rootStreamId: doc.rootStreamId },
      hostRow: hostRows[0]!.payload,
      outboxEventId: (docCreated.payload as { event: { id: string } }).event.id,
      routes: {
        created: resolveDeliveryGroups(created),
        docCreated: resolveDeliveryGroups(docCreated),
        updated: updated.map(resolveDeliveryGroups),
      },
      updated: updated.map((event) => event.payload),
    }).toEqual({
      stream: { type: "doc", parentStreamId: channel.id, rootStreamId: channel.id },
      hostRow: { docId: doc.id, createdBy: owner } satisfies DocCreatedEventPayload,
      outboxEventId: hostRows[0]!.id,
      routes: {
        created: [streamGroup(channel.id)],
        docCreated: [streamGroup(channel.id)],
        updated: [[streamGroup(doc.id), docReadersGroup(doc.id)]],
      },
      updated: [
        {
          workspaceId: wsId,
          streamId: doc.id,
          seq,
          update: expect.any(String),
          touchedBlockIds,
          actorId: owner,
          actorType: "user",
        },
      ],
    })
  })
})

describe("DocService.listBacklinks", () => {
  const docEmbed = (docId: string): JSONContent => ({ type: "docEmbed", attrs: { docId, blockId: null, title: "B" } })
  const embedParagraph = (docId: string, id: string): JSONContent => ({
    type: "paragraph",
    attrs: { blockId: id },
    content: [{ type: "text", text: "See " }, docEmbed(docId)],
  })

  test("should list readable referencing docs with their blocks when a doc embeds another", async () => {
    const privateHost = await createChannel("private")
    const publicHost = await createChannel("public")
    const docA = await createDoc(privateHost.id)
    const docB = await createDoc(publicHost.id)
    const client = await openClient(docA.id, owner)
    const [first, second] = [blockId(), blockId()].sort()
    const json = ydocToContentJson(client.ydoc)
    await post(
      docA.id,
      encodeUpdateBase64(
        writeContentJson(client.ydoc, {
          ...json,
          content: [...(json.content ?? []), embedParagraph(docB.id, first!), embedParagraph(docB.id, second!)],
        })
      )
    )

    const backlinks = (userIdForRead: string) =>
      docService.listBacklinks({ workspaceId: wsId, userId: userIdForRead, docId: docB.id })
    expect({ owner: await backlinks(owner), outsider: await backlinks(outsider) }).toEqual({
      owner: [{ docId: docA.id, title: docA.displayName, hostStreamId: privateHost.id, blockIds: [first, second] }],
      outsider: [],
    })
  })
})

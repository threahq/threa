import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import {
  AuthorTypes,
  DocErrorCodes,
  StreamErrorCodes,
  StreamTypes,
  Visibilities,
  WORKSPACE_PERMISSION_SCOPES,
  WORKSPACE_ROLE_SLUGS,
  sentViaApiKey,
} from "@threahq/types"
import { BotChannelAccessRepository, BotChannelService } from "../../src/features/api-keys"
import { DocAgentService, DocRepository, DocService } from "../../src/features/docs"
import { EventService, MessageRepository } from "../../src/features/messaging"
import {
  BotRepository,
  createAccessibleStreamIdsResolver,
  createDocPublicApiHandlers,
} from "../../src/features/public-api"
import {
  StreamEventRepository,
  StreamMemberRepository,
  StreamRepository,
  StreamService,
} from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { botChannelAccessId, botId, messageId, streamId, userId, workspaceId } from "../../src/lib/id"
import { addTestMember, refusal, setupIsolatedTestDatabase, withTransaction } from "./setup"

let pool: Pool
let cleanup: () => Promise<void>
let streamService: StreamService
let handlers: ReturnType<typeof createDocPublicApiHandlers>
let ws: string
let owner: string
let outsider: string
let privateChannelId: string
let publicChannelId: string
let threadId: string
let grantedBotId: string
let strangerBotId: string

type Doc = {
  id: string
  hostStreamId: string | null
  title: string | null
  seq: number
  createdAt: string
  markdown: string
}

function recorder() {
  const payloads: unknown[] = []
  let statusCode = 200
  const res = { locals: {} } as unknown as Response
  res.status = ((code: number) => {
    statusCode = code
    return res
  }) as Response["status"]
  res.json = ((payload: unknown) => {
    payloads.push(payload)
    return res
  }) as Response["json"]
  return { res, last: <T>() => ({ status: statusCode, ...(payloads[payloads.length - 1] as { data: T }) }) }
}

const userReq = (asUser: string, extra: Record<string, unknown>) =>
  ({
    workspaceId: ws,
    userApiKey: { id: "key_1", scopes: new Set() },
    user: { id: asUser },
    ...extra,
  }) as unknown as Request
const botReq = (asBot: string, extra: Record<string, unknown>) =>
  ({ workspaceId: ws, botApiKey: { botId: asBot }, ...extra }) as unknown as Request

async function createDoc(req: Request) {
  const rec = recorder()
  await handlers.createDoc(req, rec.res)
  return rec.last<Doc>()
}

async function readDoc(req: Request) {
  const rec = recorder()
  await handlers.getDoc(req, rec.res)
  return rec.last<Doc>()
}

type ListedDoc = Omit<Doc, "markdown"> & { archived: boolean }

async function listDocs(req: Request) {
  const rec = recorder()
  await handlers.listDocs(req, rec.res)
  return rec.last<ListedDoc[]>() as { status: number; data: ListedDoc[]; hasMore: boolean; cursor: string | null }
}

async function editDoc(req: Request) {
  const rec = recorder()
  await handlers.editDoc(req, rec.res)
  return rec.last<{ id: string; title: string | null; seq: number; touchedBlockIds: string[]; markdown: string }>()
}

async function moveDoc(req: Request) {
  const rec = recorder()
  await handlers.moveDoc(req, rec.res)
  return rec.last<Omit<Doc, "markdown">>()
}

type Comment = { threadId: string; message: Record<string, unknown> }

async function comment(req: Request) {
  const rec = recorder()
  await handlers.commentOnDocSection(req, rec.res)
  return rec.last<Comment>()
}

const blockIds = (markdown: string) => [...markdown.matchAll(/<!-- (blk_\w+) -->/g)].map((m) => m[1])

const unmarked = (markdown: string) => markdown.replace(/<!-- blk_\w+ -->\n/g, "")

beforeAll(async () => {
  const db = await setupIsolatedTestDatabase("public-api-docs")
  pool = db.pool
  cleanup = db.cleanup
  streamService = new StreamService(pool)
  const botChannelService = new BotChannelService({ pool })
  handlers = createDocPublicApiHandlers({
    docAgentService: new DocAgentService({
      pool,
      docService: new DocService({ pool }),
      streamService,
      botChannelService,
    }),
    pool,
    eventService: new EventService(pool),
    streamService,
    getAccessibleStreamIds: createAccessibleStreamIdsResolver({ pool, botChannelService }),
  })
  ws = workspaceId()
  privateChannelId = streamId()
  publicChannelId = streamId()
  threadId = streamId()
  grantedBotId = botId()
  strangerBotId = botId()
  await withTransaction(pool, async (client) => {
    await WorkspaceRepository.insert(client, { id: ws, name: "Docs API", slug: `docs-api-${ws}`, createdBy: userId() })
    owner = (await addTestMember(client, ws, userId())).id
    outsider = (await addTestMember(client, ws, userId())).id
    await StreamRepository.insert(client, {
      id: privateChannelId,
      workspaceId: ws,
      type: StreamTypes.CHANNEL,
      visibility: Visibilities.PRIVATE,
      slug: "private-docs",
      createdBy: owner,
    })
    await StreamRepository.insert(client, {
      id: publicChannelId,
      workspaceId: ws,
      type: StreamTypes.CHANNEL,
      visibility: Visibilities.PUBLIC,
      slug: "public-docs",
      createdBy: owner,
    })
    await StreamRepository.insert(client, {
      id: threadId,
      workspaceId: ws,
      type: StreamTypes.THREAD,
      visibility: Visibilities.PUBLIC,
      parentStreamId: publicChannelId,
      parentAnchorId: messageId(),
      rootStreamId: publicChannelId,
      createdBy: owner,
    })
    await StreamMemberRepository.insert(client, ws, privateChannelId, owner)
    await StreamMemberRepository.insert(client, ws, publicChannelId, owner)
    for (const [id, slug] of [
      [grantedBotId, "granted"],
      [strangerBotId, "stranger"],
    ] as const) {
      await BotRepository.create(client, { id, workspaceId: ws, type: "shared", ownerUserId: null, slug, name: slug })
    }
    await BotChannelAccessRepository.grantAccess(client, {
      id: botChannelAccessId(),
      workspaceId: ws,
      botId: grantedBotId,
      streamId: privateChannelId,
      grantedBy: owner,
    })
  })
})

afterAll(async () => {
  await cleanup()
})

describe("public API docs", () => {
  test("should create, list, read and edit a doc as the key's owner", async () => {
    const created = await createDoc(
      userReq(owner, {
        body: {
          streamId: privateChannelId,
          title: " Rotation tracker ",
          markdown: "## Keys\n\n- AWS key is live",
          reason: "Start the tracker",
        },
      })
    )
    const listed = await listDocs(userReq(owner, { query: { streamId: privateChannelId } }))
    const read = await readDoc(userReq(owner, { params: { docId: created.data.id } }))
    const edited = await editDoc(
      userReq(owner, {
        params: { docId: created.data.id },
        body: { reason: "AWS key revoked", edits: [{ old: "is live", new: "is revoked" }] },
      })
    )
    const updates = await DocRepository.listUpdatesAfter(pool, ws, created.data.id, 0)
    const edits = await StreamEventRepository.list(pool, ws, created.data.id, { types: ["doc:edited"] })
    const markers = [...read.data.markdown.matchAll(/<!-- (blk_\w+) -->/g)].map((m) => m[1])

    expect({
      created: { ...created, data: { ...created.data, markdown: unmarked(created.data.markdown) } },
      listed,
      read: { status: read.status, markdown: unmarked(read.data.markdown) },
      edited: { ...edited, data: { ...edited.data, markdown: unmarked(edited.data.markdown) } },
      actors: updates.map(({ seq, actorId, actorType }) => ({ seq, actorId, actorType })),
      reasons: edits.map((event) => (event.payload as { reason?: string }).reason),
    }).toEqual({
      created: {
        status: 201,
        data: {
          id: created.data.id,
          hostStreamId: privateChannelId,
          title: "Rotation tracker",
          seq: 1,
          createdAt: expect.any(String),
          markdown: "## Keys\n\n- AWS key is live",
        },
      },
      listed: {
        status: 200,
        data: [
          {
            id: created.data.id,
            hostStreamId: privateChannelId,
            title: "Rotation tracker",
            seq: 1,
            createdAt: created.data.createdAt,
            archived: false,
          },
        ],
        hasMore: false,
        cursor: null,
      },
      read: { status: 200, markdown: "## Keys\n\n- AWS key is live" },
      edited: {
        status: 200,
        data: {
          id: created.data.id,
          title: "Rotation tracker",
          seq: 2,
          touchedBlockIds: [markers[1]],
          markdown: "- AWS key is revoked",
        },
      },
      actors: [
        { seq: 1, actorId: owner, actorType: AuthorTypes.USER },
        { seq: 2, actorId: owner, actorType: AuthorTypes.USER },
      ],
      reasons: ["Start the tracker", "AWS key revoked"],
    })
  })

  test("should refuse an edit that misses or matches twice with the text to retry against", async () => {
    const created = await createDoc(
      userReq(owner, {
        body: { streamId: publicChannelId, markdown: "GCP key is live\n\nGCP key is live", reason: "Seed" },
      })
    )
    const edit = (edits: { blockId?: string; old: string; new: string }[]) =>
      editDoc(userReq(owner, { params: { docId: created.data.id }, body: { reason: "Edit", edits } }))

    await expect(edit([{ old: "Azure", new: "Entra" }])).rejects.toMatchObject({
      status: 409,
      code: DocErrorCodes.EDIT_TEXT_NOT_FOUND,
      details: { editIndex: 0, scope: { markdown: expect.stringContaining("GCP key is live") } },
    })
    await expect(edit([{ old: "GCP key", new: "GCP service key" }])).rejects.toMatchObject({
      status: 409,
      code: DocErrorCodes.EDIT_TEXT_AMBIGUOUS,
    })
    await expect(edit([{ blockId: "blk_missing", old: "GCP", new: "G" }])).rejects.toMatchObject({
      status: 409,
      code: DocErrorCodes.SECTION_NOT_FOUND,
    })
    const [firstBlock] = [...created.data.markdown.matchAll(/<!-- (blk_\w+) -->/g)].map((m) => m[1])
    const unchanged = await edit([{ blockId: firstBlock, old: "GCP key is live", new: "GCP key is live" }])
    expect(unchanged.data).toMatchObject({ seq: 1, touchedBlockIds: [], markdown: "" })
  })

  test("should hide a private host's docs from an outsider and refuse a public host's non-member writes", async () => {
    const hidden = await createDoc(userReq(owner, { body: { streamId: privateChannelId, title: "Hidden" } }))
    const open = await createDoc(userReq(owner, { body: { streamId: publicChannelId, title: "Open" } }))
    const edit = { reason: "Edit", edits: [{ old: "x", new: "y" }] }

    await expect(listDocs(userReq(outsider, { query: { streamId: privateChannelId } }))).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    })
    await expect(readDoc(userReq(outsider, { params: { docId: hidden.data.id } }))).rejects.toMatchObject({
      status: 404,
    })
    await expect(editDoc(userReq(outsider, { params: { docId: hidden.data.id }, body: edit }))).rejects.toMatchObject({
      status: 404,
    })
    expect((await readDoc(userReq(outsider, { params: { docId: open.data.id } }))).data.title).toBe("Open")
    await expect(editDoc(userReq(outsider, { params: { docId: open.data.id }, body: edit }))).rejects.toMatchObject({
      status: 403,
      code: StreamErrorCodes.READ_ONLY,
      details: { reason: "not_a_member" },
    })
    await expect(createDoc(userReq(outsider, { body: { streamId: publicChannelId } }))).rejects.toMatchObject({
      status: 403,
      code: StreamErrorCodes.READ_ONLY,
      details: { reason: "not_a_member" },
    })
  })

  test("should let a bot read and edit through its grant on the private host and hide it from a stranger bot", async () => {
    const created = await createDoc(
      userReq(owner, { body: { streamId: privateChannelId, markdown: "Rotate by Friday", reason: "Seed" } })
    )
    const listed = await listDocs(botReq(grantedBotId, { query: { streamId: privateChannelId } }))
    const read = await readDoc(botReq(grantedBotId, { params: { docId: created.data.id } }))
    const edited = await editDoc(
      botReq(grantedBotId, {
        params: { docId: created.data.id },
        body: { reason: "Moved the deadline", edits: [{ old: "Friday", new: "Monday" }] },
      })
    )
    const updates = await DocRepository.listUpdatesAfter(pool, ws, created.data.id, 1)

    expect({
      listedIds: listed.data.map((doc) => doc.id),
      read: unmarked(read.data.markdown),
      edited: { seq: edited.data.seq, markdown: unmarked(edited.data.markdown) },
      actors: updates.map(({ actorId, actorType }) => ({ actorId, actorType })),
    }).toEqual({
      listedIds: expect.arrayContaining([created.data.id]),
      read: "Rotate by Friday",
      edited: { seq: 2, markdown: "Rotate by Monday" },
      actors: [{ actorId: grantedBotId, actorType: AuthorTypes.BOT }],
    })
    await expect(listDocs(botReq(strangerBotId, { query: { streamId: privateChannelId } }))).rejects.toMatchObject({
      status: 404,
    })
    await expect(readDoc(botReq(strangerBotId, { params: { docId: created.data.id } }))).rejects.toMatchObject({
      status: 404,
    })
    const privateThreadId = streamId()
    await StreamRepository.insert(pool, {
      id: privateThreadId,
      workspaceId: ws,
      type: StreamTypes.THREAD,
      visibility: Visibilities.PRIVATE,
      parentStreamId: privateChannelId,
      parentAnchorId: messageId(),
      rootStreamId: privateChannelId,
      createdBy: owner,
    })
    await expect(createDoc(botReq(strangerBotId, { body: { streamId: privateThreadId } }))).rejects.toMatchObject({
      status: 404,
    })
  })

  describe("commenting on a block", () => {
    const ownerReq = (extra: Record<string, unknown>) =>
      userReq(owner, { user: { id: owner, name: "Owner" }, ...extra })

    async function seededDoc() {
      const created = await createDoc(
        userReq(owner, { body: { streamId: publicChannelId, markdown: "Rotate keys\n\nAudit logs", reason: "Seed" } })
      )
      return { docId: created.data.id, blocks: blockIds(created.data.markdown) }
    }

    test("should create the block's thread and post the comment when a block has no thread", async () => {
      const { docId, blocks } = await seededDoc()
      const posted = await comment(
        ownerReq({
          params: { docId, blockId: blocks[1] },
          body: { content: "Who owns **this**?", clientMessageId: "cm-create", metadata: { source: "cli" } },
        })
      )
      const thread = await StreamRepository.findById(pool, ws, posted.data.threadId)

      expect({
        posted,
        thread: thread && {
          type: thread.type,
          parentStreamId: thread.parentStreamId,
          parentAnchorId: thread.parentAnchorId,
          rootStreamId: thread.rootStreamId,
          createdBy: thread.createdBy,
        },
      }).toEqual({
        posted: {
          status: 201,
          data: {
            threadId: expect.stringMatching(/^stream_/),
            message: {
              id: expect.stringMatching(/^msg_/),
              streamId: posted.data.threadId,
              sequence: expect.any(String),
              authorId: owner,
              authorType: AuthorTypes.USER,
              authorDisplayName: "Owner",
              content: "Who owns **this**?",
              replyCount: 0,
              clientMessageId: "cm-create",
              sentVia: sentViaApiKey("key_1"),
              metadata: { source: "cli" },
              revision: 1,
              createdAt: expect.any(String),
            },
          },
        },
        thread: {
          type: StreamTypes.THREAD,
          parentStreamId: docId,
          parentAnchorId: blocks[1],
          rootStreamId: publicChannelId,
          createdBy: owner,
        },
      })
    })

    test("should create one thread when two first comments on a block race", async () => {
      const { docId, blocks } = await seededDoc()
      const send = (clientMessageId: string) =>
        comment(
          ownerReq({ params: { docId, blockId: blocks[0] }, body: { content: clientMessageId, clientMessageId } })
        )

      const [a, b] = await Promise.all([send("cm-race-a"), send("cm-race-b")])
      const messages = await MessageRepository.list(pool, ws, a.data.threadId)

      expect({ threadIds: [a.data.threadId, b.data.threadId], messageIds: new Set(messages.map((m) => m.id)) }).toEqual(
        {
          threadIds: [a.data.threadId, a.data.threadId],
          messageIds: new Set([a.data.message.id as string, b.data.message.id as string]),
        }
      )
    })

    test("should 404 when the block is not in the doc", async () => {
      const { docId } = await seededDoc()
      const other = await seededDoc()

      for (const blockId of ["blk_missing", other.blocks[0]]) {
        await expect(comment(ownerReq({ params: { docId, blockId }, body: { content: "Hi" } }))).rejects.toMatchObject({
          status: 404,
          code: DocErrorCodes.SECTION_NOT_FOUND,
        })
      }
    })

    test("should refuse with STREAM_READ_ONLY when a non-member comments on a doc in a public channel", async () => {
      const { docId, blocks } = await seededDoc()

      await expect(
        comment(userReq(outsider, { params: { docId, blockId: blocks[0] }, body: { content: "Hi" } }))
      ).rejects.toMatchObject({ status: 403, code: StreamErrorCodes.READ_ONLY, details: { reason: "not_a_member" } })
      expect(await StreamRepository.findByAnchor(pool, ws, docId, blocks[0])).toBeNull()
    })
  })

  describe("listing across the workspace", () => {
    let tag: string
    let alphaId: string
    let betaId: string
    let secretId: string
    let alphaDocs: string[]
    let betaDoc: string
    let secretDoc: string

    const channel = async (visibility: string, members: string[]) => {
      const id = streamId()
      await StreamRepository.insert(pool, {
        id,
        workspaceId: ws,
        type: StreamTypes.CHANNEL,
        visibility,
        slug: `list-${id}`,
        createdBy: owner,
      })
      for (const member of members) await StreamMemberRepository.insert(pool, ws, id, member)
      return id
    }
    const doc = async (host: string, title: string) =>
      (await createDoc(userReq(owner, { body: { streamId: host, title } }))).data.id
    const ids = (listed: { data: ListedDoc[] }) => listed.data.map((d) => d.id)

    beforeAll(async () => {
      tag = `t${Math.random().toString(36).slice(2, 8)}`
      alphaId = await channel(Visibilities.PUBLIC, [owner, outsider])
      betaId = await channel(Visibilities.PUBLIC, [owner])
      secretId = await channel(Visibilities.PRIVATE, [owner])
      alphaDocs = [await doc(alphaId, `${tag} Roadmap`), await doc(alphaId, `${tag} 100% done`)]
      betaDoc = await doc(betaId, `${tag} ROADMAP notes`)
      secretDoc = await doc(secretId, `${tag} Secret roadmap`)
    })

    test("should list readable docs from every host and hide a private channel the key is not in", async () => {
      const listed = await listDocs(userReq(outsider, { query: { query: tag } }))

      expect({ ids: ids(listed), hosts: listed.data.map((d) => d.hostStreamId), hasMore: listed.hasMore }).toEqual({
        ids: [betaDoc, alphaDocs[1], alphaDocs[0]],
        hosts: [betaId, alphaId, alphaId],
        hasMore: false,
      })
      expect(ids(await listDocs(userReq(owner, { query: { query: tag } })))).toContain(secretDoc)
    })
  })
})

describe("public API doc moves", () => {
  async function privateChannel(members: string[], grantedBots: string[] = []) {
    const id = streamId()
    await withTransaction(pool, async (client) => {
      await StreamRepository.insert(client, {
        id,
        workspaceId: ws,
        type: StreamTypes.CHANNEL,
        visibility: Visibilities.PRIVATE,
        slug: `move-${id.toLowerCase()}`,
        createdBy: owner,
      })
      for (const member of members) await StreamMemberRepository.insert(client, ws, id, member)
      for (const bot of grantedBots) {
        await BotChannelAccessRepository.grantAccess(client, {
          id: botChannelAccessId(),
          workspaceId: ws,
          botId: bot,
          streamId: id,
          grantedBy: owner,
        })
      }
    })
    return id
  }

  const asMember = (user: string, extra: Record<string, unknown>) =>
    userReq(user, { user: { id: user, role: "member" }, ...extra })

  test("should refuse a key whose principal neither created the doc nor administers the workspace", async () => {
    const from = await privateChannel([owner, outsider], [grantedBotId])
    const to = await privateChannel([owner, outsider], [grantedBotId])
    const created = await createDoc(asMember(owner, { body: { streamId: from } }))
    const params = { docId: created.data.id }

    await expect(moveDoc(asMember(outsider, { params, body: { toStreamId: to } }))).rejects.toMatchObject({
      status: 403,
      code: DocErrorCodes.MOVE_FORBIDDEN,
    })
    await expect(moveDoc(botReq(grantedBotId, { params, body: { toStreamId: to } }))).rejects.toMatchObject({
      status: 403,
      code: DocErrorCodes.MOVE_FORBIDDEN,
    })
  })

  test("should hold an admin's key to its scopes: without workspace:admin it cannot move another member's doc", async () => {
    const from = await privateChannel([owner, outsider])
    const to = await privateChannel([owner, outsider])
    const created = await createDoc(asMember(owner, { body: { streamId: from } }))
    const adminKey = (scopes: string[]) =>
      userReq(outsider, {
        user: { id: outsider, role: WORKSPACE_ROLE_SLUGS.ADMIN },
        userApiKey: { id: "key_admin", scopes: new Set(scopes) },
        params: { docId: created.data.id },
        body: { toStreamId: to },
      })

    await expect(moveDoc(adminKey([WORKSPACE_PERMISSION_SCOPES.DOCS_WRITE]))).rejects.toMatchObject({
      status: 403,
      code: DocErrorCodes.MOVE_FORBIDDEN,
    })
    const moved = await moveDoc(
      adminKey([WORKSPACE_PERMISSION_SCOPES.DOCS_WRITE, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    )
    expect(moved.data.hostStreamId).toBe(to)
  })

  test("should refuse an end-to-end encrypted target, a public channel the key's user is not in, and an unreadable one", async () => {
    const from = await privateChannel([owner, outsider])
    const created = await createDoc(asMember(outsider, { body: { streamId: from } }))
    const sealed = await streamService.createScratchpad({
      workspaceId: ws,
      createdBy: outsider,
      e2e: { ownerKeyId: "e2ek_public_api_move" },
    })
    const unreadable = await privateChannel([owner])
    const attempt = (toStreamId: string) =>
      moveDoc(asMember(outsider, { params: { docId: created.data.id }, body: { toStreamId } })).then(
        () => null,
        (error: { status?: number; code?: string }) => ({ status: error.status, code: error.code })
      )

    expect({
      sealed: await attempt(sealed.id),
      publicNotMember: await attempt(publicChannelId),
      unreadable: await attempt(unreadable),
    }).toEqual({
      sealed: { status: 400, code: DocErrorCodes.E2E_HOST_NOT_ALLOWED },
      publicNotMember: { status: 403, code: StreamErrorCodes.READ_ONLY },
      unreadable: { status: 404, code: "NOT_FOUND" },
    })
  })

  test("should create a top-level doc without a host and refuse a visibility on a hosted one, a guest or a bot owner", async () => {
    const host = await privateChannel([owner], [grantedBotId])
    const guest = await withTransaction(pool, async (client) => (await addTestMember(client, ws, userId(), "guest")).id)

    const created = await createDoc(asMember(owner, { body: { title: "Charter", visibility: "public" } }))
    const read = await readDoc(asMember(outsider, { params: { docId: created.data.id } }))

    expect({
      created: { status: created.status, hostStreamId: created.data.hostStreamId, title: created.data.title },
      readByOutsider: { status: read.status, id: read.data.id, hostStreamId: read.data.hostStreamId },
      visibility: (await StreamRepository.findById(pool, ws, created.data.id))?.visibility,
      hostedVisibility: await refusal(createDoc(asMember(owner, { body: { streamId: host, visibility: "public" } }))),
      guest: await refusal(createDoc(asMember(guest, { body: {} }))),
      bot: await refusal(createDoc(botReq(grantedBotId, { body: {} }))),
    }).toEqual({
      created: { status: 201, hostStreamId: null, title: "Charter" },
      readByOutsider: { status: 200, id: created.data.id, hostStreamId: null },
      visibility: Visibilities.PUBLIC,
      hostedVisibility: { status: 400, code: DocErrorCodes.VISIBILITY_INHERITED },
      guest: { status: 403, code: StreamErrorCodes.CHANNEL_MANAGEMENT_FORBIDDEN },
      bot: { status: 403, code: DocErrorCodes.TOP_LEVEL_REQUIRES_USER },
    })
  })
})

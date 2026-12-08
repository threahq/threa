import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { sharedMessageSlotKey, type SharedMessageRef } from "@threahq/types"
import {
  collectSharedMessageRefs,
  hydrateSharedMessageRefs,
  hydrateSharedMessageRefsForAccessibleSet,
  hydrateSharedMessageRefsForRoom,
  MAX_HYDRATION_DEPTH,
} from "./hydration"
import { MessageRepository } from "../repository"
import { MessageVersionRepository } from "../version-repository"
import { UserRepository } from "../../workspaces"
import { PersonaRepository } from "../../agents"
import * as streamsBarrel from "../../streams"
import { StreamRepository } from "../../streams"
import { AttachmentRepository } from "../../attachments"
import { SharedMessageRepository } from "./repository"

afterEach(() => {
  mock.restore()
})

// Every ok-state hydration triggers `AttachmentRepository.findByMessageIds`
// to enrich the payload. Default the stub to "no attachments" so the
// existing battery of tests doesn't have to opt in; the dedicated
// attachment tests below override it.
beforeEach(() => {
  spyOn(AttachmentRepository, "findByMessageIds").mockResolvedValue(new Map())
})

const VIEWER_ID = "usr_viewer"

/** An unpinned (legacy) reference — hydrates at the source's current revision. */
function ref(messageId: string, version: number | null = null, range: SharedMessageRef["range"] = null) {
  return { messageId, version, range }
}
const key = sharedMessageSlotKey

function stubAuthorLookups() {
  spyOn(UserRepository, "findByIds").mockResolvedValue([])
  spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
}

/**
 * Default access mocks: viewer has access to every stream we ask about,
 * and no share grants. Tests that exercise the private/truncated paths
 * override these.
 */
function stubFullAccess() {
  spyOn(streamsBarrel, "listAccessibleStreamIds").mockImplementation(async (_db, _ws, _uid, candidates) => {
    return new Set(candidates)
  })
  spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set())
}

function stubNoAccess() {
  spyOn(streamsBarrel, "listAccessibleStreamIds").mockResolvedValue(new Set())
  spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set())
}

function makeMessage(
  overrides: Partial<{
    id: string
    streamId: string
    deletedAt: Date | null
    contentJson: unknown
    revision: number
  }>
) {
  return {
    id: overrides.id ?? "msg_a",
    revision: overrides.revision ?? 1,
    streamId: overrides.streamId ?? "stream_source",
    authorId: "usr_author",
    authorType: "user",
    contentJson: overrides.contentJson ?? { type: "doc", content: [{ type: "paragraph" }] },
    contentMarkdown: "hello",
    editedAt: null,
    createdAt: new Date("2026-01-01"),
    deletedAt: overrides.deletedAt ?? null,
  } as any
}

describe("collectSharedMessageRefs", () => {
  it("keys each node by its pin so one source at two pins stays two entries", () => {
    const refs = new Map<string, SharedMessageRef>()
    collectSharedMessageRefs(
      {
        type: "doc",
        content: [
          { type: "sharedMessage", attrs: { messageId: "msg_a", streamId: "stream_a" } },
          { type: "sharedMessage", attrs: { messageId: "msg_a", streamId: "stream_a", version: 2 } },
          {
            type: "blockquote",
            content: [
              {
                type: "sharedMessage",
                attrs: { messageId: "msg_a", streamId: "stream_a", version: 2, range: { from: 1, to: 4 } },
              },
            ],
          },
        ],
      },
      refs
    )
    expect(Object.fromEntries(refs)).toEqual({
      "shared:msg_a": ref("msg_a"),
      "shared:msg_a@2": ref("msg_a", 2),
      "shared:msg_a@2:1-4": ref("msg_a", 2, { from: 1, to: 4 }),
    })
  })
})

describe("pinned hydration", () => {
  const currentDoc = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "second body" }] }],
  }
  const v1Doc = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "first body" }] }],
  }

  function stubSource() {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_a", makeMessage({ id: "msg_a", revision: 2, contentJson: currentDoc })]])
    )
    const findVersions = spyOn(MessageVersionRepository, "findByMessageVersions").mockResolvedValue(
      new Map([["msg_a@1", { messageId: "msg_a", versionNumber: 1, contentJson: v1Doc } as any]])
    )
    stubAuthorLookups()
    stubFullAccess()
    return { findVersions }
  }

  it("serves the pinned version's body and reports the source's current revision", async () => {
    const { findVersions } = stubSource()
    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_a", 1)])
    expect(findVersions).toHaveBeenCalledWith({}, "ws_1", [{ messageId: "msg_a", versionNumber: 1 }])
    expect(result[key("msg_a", 1)]).toMatchObject({
      state: "ok",
      contentJson: v1Doc,
      contentMarkdown: "first body",
      version: 1,
      currentRevision: 2,
      range: null,
    })
  })

  it("serves only the referenced span, and no attachments, for a ranged reference", async () => {
    stubSource()
    const findAttachments = spyOn(AttachmentRepository, "findByMessageIds").mockResolvedValue(new Map())

    const range = { from: 1, to: 6 }
    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_a", 1, range)])
    expect(result[key("msg_a", 1, range)]).toMatchObject({
      state: "ok",
      contentMarkdown: "first",
      version: 1,
      range,
      attachments: [],
    })
    // The source's files are never looked up for a span reference.
    expect(findAttachments).toHaveBeenCalledWith({}, "ws_1", [])
  })
})

describe("hydrateSharedMessageRefs", () => {
  it("returns ok-state payloads when viewer can access the source stream", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map([["msg_a", makeMessage({ id: "msg_a" })]]))
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Ada" } as any])
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    stubFullAccess()

    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_a")])
    expect(result[key("msg_a")]).toMatchObject({
      state: "ok",
      messageId: "msg_a",
      streamId: "stream_source",
      authorName: "Ada",
    })
  })

  it("returns a private placeholder when viewer can't access the source stream", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map([["msg_a", makeMessage({ id: "msg_a" })]]))
    stubAuthorLookups()
    stubNoAccess()
    spyOn(StreamRepository, "findByIds").mockResolvedValue([
      {
        id: "stream_source",
        type: "channel",
        visibility: "private",
        rootStreamId: null,
      } as any,
    ])

    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_a")])
    expect(result[key("msg_a")]).toEqual({
      type: "sharedMessage",
      state: "private",
      messageId: "msg_a",
      sourceStreamKind: "channel",
      sourceVisibility: "private",
    })
  })

  it("for thread sources, the private placeholder reports the parent's kind/visibility", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map([["msg_a", makeMessage({ id: "msg_a" })]]))
    stubAuthorLookups()
    stubNoAccess()
    const findStreams = spyOn(StreamRepository, "findByIds")
      .mockResolvedValueOnce([
        {
          id: "stream_source",
          type: "thread",
          visibility: "private",
          rootStreamId: "stream_root",
        } as any,
      ])
      .mockResolvedValueOnce([
        {
          id: "stream_root",
          type: "channel",
          visibility: "public",
          rootStreamId: null,
        } as any,
      ])

    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_a")])
    expect(result[key("msg_a")]).toEqual({
      type: "sharedMessage",
      state: "private",
      messageId: "msg_a",
      sourceStreamKind: "channel",
      sourceVisibility: "public",
    })
    expect(findStreams).toHaveBeenCalledTimes(2)
  })

  it("treats source-via-share-grant as accessible even when not a stream member", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map([["msg_a", makeMessage({ id: "msg_a" })]]))
    stubAuthorLookups()
    spyOn(streamsBarrel, "listAccessibleStreamIds").mockResolvedValue(new Set()) // not a member
    spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set(["msg_a"])) // but has share grant

    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_a")])
    expect(result[key("msg_a")]).toMatchObject({ state: "ok", messageId: "msg_a" })
  })

  it("recurses into nested pointers up to MAX_HYDRATION_DEPTH and emits truncated past the cap", async () => {
    // Build a chain msg_0 → msg_1 → msg_2 → msg_3 → msg_4 (4 levels deep beyond seed)
    // With MAX_HYDRATION_DEPTH = 3, msg_0..msg_2 hydrate as ok and msg_3 is truncated.
    //
    // The cached `streamId` on every share node attr is "stream_cached", but
    // the live row for the past-cap source lives in "stream_live" (simulating
    // a post-move state where the cached attr went stale). The truncated
    // payload must report the live streamId, not the cached one — otherwise
    // the "open in source stream" link drops the user on the wrong stream.
    const findByIds = spyOn(MessageRepository, "findByIds").mockImplementation(async (_db, _ws, ids) => {
      const map = new Map<string, any>()
      for (const id of ids) {
        const next = id.replace(/^msg_(\d+)$/, (_m, n) => `msg_${Number(n) + 1}`)
        map.set(
          id,
          makeMessage({
            id,
            streamId: id === `msg_${MAX_HYDRATION_DEPTH}` ? "stream_live" : "stream_source",
            contentJson: {
              type: "doc",
              content: [{ type: "sharedMessage", attrs: { messageId: next, streamId: "stream_cached" } }],
            },
          })
        )
      }
      return map
    })
    stubAuthorLookups()
    stubFullAccess()

    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_0")])

    // 0..(MAX-1) are fetched and hydrated as ok
    for (let i = 0; i < MAX_HYDRATION_DEPTH; i++) {
      expect(result[key(`msg_${i}`)]).toMatchObject({ state: "ok" })
    }
    // The truncated entry reports the LIVE streamId from the row, not the
    // stale cached attr — the fix for "shared_messages cached streamId goes
    // stale after batch move-to-thread".
    expect(result[key(`msg_${MAX_HYDRATION_DEPTH}`)]).toEqual({
      type: "sharedMessage",
      state: "truncated",
      messageId: `msg_${MAX_HYDRATION_DEPTH}`,
      streamId: "stream_live",
    })
    // MAX_HYDRATION_DEPTH BFS lookups + 1 batched lookup for past-cap entries.
    expect(findByIds).toHaveBeenCalledTimes(MAX_HYDRATION_DEPTH + 1)
  })

  it("skips truncated emission for a private inner pointer (no extra access leak)", async () => {
    // A two-hop chain where the viewer can read msg_outer but not msg_inner.
    // The plan says inner should render as `private`, not as `truncated`.
    spyOn(MessageRepository, "findByIds").mockImplementation(async (_db, _ws, ids) => {
      const map = new Map<string, any>()
      for (const id of ids) {
        if (id === "msg_outer") {
          map.set(
            id,
            makeMessage({
              id,
              streamId: "stream_outer",
              contentJson: {
                type: "doc",
                content: [{ type: "sharedMessage", attrs: { messageId: "msg_inner", streamId: "stream_inner" } }],
              },
            })
          )
        } else if (id === "msg_inner") {
          map.set(id, makeMessage({ id, streamId: "stream_inner" }))
        }
      }
      return map
    })
    stubAuthorLookups()
    spyOn(streamsBarrel, "listAccessibleStreamIds").mockImplementation(async (_db, _ws, _uid, candidates) => {
      return new Set([...candidates].filter((id) => id === "stream_outer"))
    })
    spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set())
    spyOn(StreamRepository, "findByIds").mockResolvedValue([
      { id: "stream_inner", type: "channel", visibility: "private", rootStreamId: null } as any,
    ])

    const result = await hydrateSharedMessageRefs({} as any, "ws_1", VIEWER_ID, [ref("msg_outer")])
    expect(result[key("msg_outer")]).toMatchObject({ state: "ok" })
    expect(result[key("msg_inner")]).toEqual({
      type: "sharedMessage",
      state: "private",
      messageId: "msg_inner",
      sourceStreamKind: "channel",
      sourceVisibility: "private",
    })
  })
})

describe("hydrateSharedMessageRefsForRoom", () => {
  it("hydrates depth-1 grants uniformly without viewer access", async () => {
    const deletedAt = new Date("2026-02-01")
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([
        ["msg_ok", makeMessage({ id: "msg_ok", streamId: "stream_private" })],
        ["msg_deleted", makeMessage({ id: "msg_deleted", streamId: "stream_private", deletedAt })],
      ])
    )
    spyOn(streamsBarrel, "listRoomReadableStreamIds").mockResolvedValue(new Set())
    spyOn(SharedMessageRepository, "listSourcesGrantedToRoom").mockResolvedValue(new Set(["msg_ok", "msg_deleted"]))
    spyOn(UserRepository, "findByIds").mockResolvedValue([{ id: "usr_author", name: "Ada" } as any])
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])

    const result = await hydrateSharedMessageRefsForRoom({} as any, "ws_1", "stream_target", [
      ref("msg_ok"),
      ref("msg_deleted"),
      ref("msg_missing"),
    ])

    expect(result).toMatchObject({
      [key("msg_ok")]: {
        type: "sharedMessage",
        state: "ok",
        messageId: "msg_ok",
        authorName: "Ada",
        attachments: [],
      },
      [key("msg_deleted")]: { type: "sharedMessage", state: "deleted", messageId: "msg_deleted", deletedAt },
      [key("msg_missing")]: { type: "sharedMessage", state: "missing", messageId: "msg_missing" },
    })
  })

  it("renders a nested pointer into a private stream as a private placeholder reporting the root's kind/visibility", async () => {
    spyOn(MessageRepository, "findByIds").mockImplementation(async (_db, _ws, ids) => {
      const map = new Map<string, any>()
      for (const id of ids) {
        if (id === "msg_outer") {
          map.set(
            id,
            makeMessage({
              id,
              streamId: "stream_target",
              contentJson: {
                type: "doc",
                content: [{ type: "sharedMessage", attrs: { messageId: "msg_inner", streamId: "stream_thread" } }],
              },
            })
          )
        } else if (id === "msg_inner") {
          map.set(id, makeMessage({ id, streamId: "stream_thread" }))
        }
      }
      return map
    })
    stubAuthorLookups()
    spyOn(streamsBarrel, "listRoomReadableStreamIds").mockImplementation(async (_db, _ws, _room, candidates) => {
      // A thread under a private root is not room-readable; only the room itself is.
      return new Set([...candidates].filter((id) => id === "stream_target"))
    })
    spyOn(SharedMessageRepository, "listSourcesGrantedToRoom").mockResolvedValue(new Set())
    spyOn(StreamRepository, "findByIds")
      .mockResolvedValueOnce([
        { id: "stream_thread", type: "thread", visibility: "private", rootStreamId: "stream_root" } as any,
      ])
      .mockResolvedValueOnce([{ id: "stream_root", type: "channel", visibility: "private", rootStreamId: null } as any])

    const result = await hydrateSharedMessageRefsForRoom({} as any, "ws_1", "stream_target", [ref("msg_outer")])
    expect(result[key("msg_outer")]).toMatchObject({ type: "sharedMessage", state: "ok", messageId: "msg_outer" })
    expect(result[key("msg_inner")]).toEqual({
      type: "sharedMessage",
      state: "private",
      messageId: "msg_inner",
      sourceStreamKind: "channel",
      sourceVisibility: "private",
    })
  })
})

describe("hydrateSharedMessageRefsForAccessibleSet", () => {
  it("hydrates a source reachable only via a share grant into a readable stream", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_a", makeMessage({ id: "msg_a", streamId: "stream_other" })]])
    )
    spyOn(UserRepository, "findByIds").mockResolvedValue([])
    spyOn(PersonaRepository, "findByIds").mockResolvedValue([])
    // stream_other is NOT in the accessible set, but a grant reaches a readable target.
    spyOn(SharedMessageRepository, "listSourcesGrantedToAnyStream").mockResolvedValue(new Set(["msg_a"]))

    const result = await hydrateSharedMessageRefsForAccessibleSet({} as any, "ws_1", new Set(["stream_readable"]), [
      ref("msg_a"),
    ])
    expect(result[key("msg_a")]).toMatchObject({ state: "ok", messageId: "msg_a" })
  })

  it("renders a private placeholder when the source is neither readable nor granted", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_a", makeMessage({ id: "msg_a", streamId: "stream_other" })]])
    )
    stubAuthorLookups()
    spyOn(SharedMessageRepository, "listSourcesGrantedToAnyStream").mockResolvedValue(new Set())
    spyOn(StreamRepository, "findByIds").mockResolvedValue([
      { id: "stream_other", type: "channel", visibility: "private", rootStreamId: null } as any,
    ])

    const result = await hydrateSharedMessageRefsForAccessibleSet({} as any, "ws_1", new Set(["stream_readable"]), [
      ref("msg_a"),
    ])
    expect(result[key("msg_a")]).toEqual({
      type: "sharedMessage",
      state: "private",
      messageId: "msg_a",
      sourceStreamKind: "channel",
      sourceVisibility: "private",
    })
  })
})

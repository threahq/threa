import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { sharedMessageSlotKey, type AttachmentSummary } from "@threahq/types"
import { SlotsProvider } from "@/components/slots/context"
import { useSharedMessageSource } from "./use-shared-message-source"
import { db } from "@/db"
import { clearWorkspaceActorTables, seedStream, seedWorkspaceUser } from "@/test/workspace-rows"

async function clearEvents() {
  await db.events.clear()
  await clearWorkspaceActorTables()
}

function useUnpinned(messageId: string) {
  return useSharedMessageSource({ workspaceId: "ws_1", messageId, streamId: "stream_src", version: null, range: null })
}

describe("useSharedMessageSource", () => {
  beforeEach(async () => {
    await clearEvents()
  })

  afterEach(async () => {
    vi.useRealTimers()
    await clearEvents()
  })

  it("resolves from the server hydration map when present", () => {
    const { result } = renderHook(() => useUnpinned("msg_1"), {
      wrapper: ({ children }) => (
        <SlotsProvider
          map={{
            [sharedMessageSlotKey("msg_1")]: {
              type: "sharedMessage",
              state: "ok",
              messageId: "msg_1",
              streamId: "stream_src",
              authorId: "usr_1",
              authorName: "Ada",
              authorType: "user",
              contentJson: { type: "doc", content: [] },
              contentMarkdown: "hello from hydration",
              editedAt: null,
              createdAt: "2026-04-23T10:00:00Z",
              attachments: [],
              sourceReadable: true,
            },
          }}
        >
          {children}
        </SlotsProvider>
      ),
    })

    expect(result.current).toEqual({
      status: "resolved",
      contentMarkdown: "hello from hydration",
      authorId: "usr_1",
      actorType: "user",
      authorName: "Ada",
      editedAt: null,
      attachments: [],
      version: null,
      currentRevision: null,
      range: null,
      sourceReadable: true,
    })
  })

  it("treats a slot without the readable flag as unreadable, so a grant-only viewer gets no source link", () => {
    const { result } = renderHook(() => useUnpinned("msg_g"), {
      wrapper: ({ children }) => (
        <SlotsProvider
          map={{
            [sharedMessageSlotKey("msg_g")]: {
              type: "sharedMessage",
              state: "ok",
              messageId: "msg_g",
              streamId: "stream_src",
              authorId: "usr_1",
              authorName: "Ada",
              authorType: "user",
              contentJson: { type: "doc", content: [] },
              contentMarkdown: "granted",
              editedAt: null,
              createdAt: "2026-04-23T10:00:00Z",
              attachments: [],
            },
          }}
        >
          {children}
        </SlotsProvider>
      ),
    })

    expect(result.current).toMatchObject({ status: "resolved", sourceReadable: false })
  })

  it("treats a source stream the viewer has locally as readable when the room-wide slot could not say so", async () => {
    await seedStream("ws_1", "stream_src")
    const { result } = renderHook(() => useUnpinned("msg_g"), {
      wrapper: ({ children }) => (
        <SlotsProvider
          map={{
            [sharedMessageSlotKey("msg_g")]: {
              type: "sharedMessage",
              state: "ok",
              messageId: "msg_g",
              streamId: "stream_src",
              authorId: "usr_1",
              authorName: "Ada",
              authorType: "user",
              contentJson: { type: "doc", content: [] },
              contentMarkdown: "live share",
              editedAt: null,
              createdAt: "2026-04-23T10:00:00Z",
              attachments: [],
              sourceReadable: false,
            },
          }}
        >
          {children}
        </SlotsProvider>
      ),
    })

    await waitFor(() => expect(result.current).toMatchObject({ status: "resolved", sourceReadable: true }))
    await db.streams.clear()
  })

  it("maps private hydration state to a privacy placeholder source", () => {
    const { result } = renderHook(() => useUnpinned("msg_p"), {
      wrapper: ({ children }) => (
        <SlotsProvider
          map={{
            [sharedMessageSlotKey("msg_p")]: {
              type: "sharedMessage",
              state: "private",
              messageId: "msg_p",
              sourceStreamKind: "channel",
              sourceVisibility: "private",
            },
          }}
        >
          {children}
        </SlotsProvider>
      ),
    })

    expect(result.current).toEqual({
      status: "private",
      sourceStreamKind: "channel",
      sourceVisibility: "private",
    })
  })

  it("should report a cached source as deleted when its payload says so", async () => {
    await db.events.put({
      id: "evt_deleted",
      workspaceId: "ws_1",
      streamId: "stream_src",
      sequence: "1",
      _sequenceNum: 1,
      eventType: "message_created",
      payload: { messageId: "msg_deleted", contentMarkdown: "", deletedAt: "2026-04-23T11:00:00Z" },
      actorId: "usr_42",
      actorType: "user",
      createdAt: "2026-04-23T10:00:00Z",
      _cachedAt: Date.now(),
    })

    const { result } = renderHook(() => useUnpinned("msg_deleted"))

    await waitFor(() => expect(result.current).toEqual({ status: "deleted" }))
  })

  it("falls back to the local IDB event cache when hydration is absent, naming the author from the workspace and keeping its attachments", async () => {
    await seedWorkspaceUser("ws_1", "usr_42", "Grace")
    await db.events.put({
      id: "evt_cached",
      workspaceId: "ws_1",
      streamId: "stream_src",
      sequence: "1",
      _sequenceNum: 1,
      eventType: "message_created",
      payload: {
        messageId: "msg_cached",
        contentMarkdown: "local snippet",
        attachments: [{ id: "attach_img", filename: "shot.png", mimeType: "image/png", sizeBytes: 10 }],
      },
      actorId: "usr_42",
      actorType: "user",
      createdAt: "2026-04-23T10:00:00Z",
      _cachedAt: Date.now(),
    })

    const { result } = renderHook(() => useUnpinned("msg_cached"))

    await waitFor(() => {
      expect(result.current).toMatchObject({
        status: "resolved",
        contentMarkdown: "local snippet",
        authorId: "usr_42",
        actorType: "user",
        authorName: "Grace",
        attachments: [{ id: "attach_img", filename: "shot.png", mimeType: "image/png", sizeBytes: 10 }],
      })
    })
  })

  it("should resolve the requested workspace's own copy when two workspaces hold the same message id", async () => {
    const copiedEvent = (workspaceId: string, contentMarkdown: string, actorId: string) => ({
      id: "evt_copied",
      workspaceId,
      streamId: "stream_src",
      sequence: "1",
      _sequenceNum: 1,
      eventType: "message_created" as const,
      payload: { messageId: "msg_copied", contentMarkdown },
      actorId,
      actorType: "user" as const,
      createdAt: "2026-04-23T10:00:00Z",
      _cachedAt: Date.now(),
    })
    await db.events.bulkPut([copiedEvent("ws_1", "ws_1 body", "usr_1"), copiedEvent("ws_2", "ws_2 body", "usr_2")])

    const { result } = renderHook(() =>
      useSharedMessageSource({
        workspaceId: "ws_2",
        messageId: "msg_copied",
        streamId: "stream_src",
        version: null,
        range: null,
      })
    )

    await waitFor(() => expect(result.current.status).toBe("resolved"))
    expect(result.current).toEqual({
      status: "resolved",
      contentMarkdown: "ws_2 body",
      authorId: "usr_2",
      actorType: "user",
      authorName: undefined,
      editedAt: null,
      attachments: undefined,
      version: null,
      currentRevision: null,
      range: null,
      sourceReadable: false,
    })
  })
})

const SPAN = { from: 14, to: 21 }

describe("useSharedMessageSource — pinned references", () => {
  beforeEach(async () => {
    await clearEvents()
  })

  afterEach(async () => {
    await clearEvents()
  })

  it("reads the slot its own pin keys, not the whole-message one", () => {
    const { result } = renderHook(
      () =>
        useSharedMessageSource({
          workspaceId: "ws_1",
          messageId: "msg_1",
          streamId: "stream_src",
          version: 2,
          range: SPAN,
        }),
      {
        wrapper: ({ children }) => (
          <SlotsProvider
            map={{
              [sharedMessageSlotKey("msg_1")]: {
                type: "sharedMessage",
                state: "ok",
                messageId: "msg_1",
                streamId: "stream_src",
                authorId: "usr_1",
                authorName: "Ada",
                authorType: "user",
                contentJson: {},
                contentMarkdown: "the whole message as it reads now",
                editedAt: null,
                createdAt: "2026-04-23T10:00:00Z",
                attachments: [],
              },
              [sharedMessageSlotKey("msg_1", 2, SPAN)]: {
                type: "sharedMessage",
                state: "ok",
                messageId: "msg_1",
                streamId: "stream_src",
                authorId: "usr_1",
                authorName: "Ada",
                authorType: "user",
                contentJson: {},
                contentMarkdown: "**this** is",
                editedAt: null,
                createdAt: "2026-04-23T10:00:00Z",
                attachments: [{ id: "att_1", fileName: "plan.png" } as unknown as AttachmentSummary],
                version: 2,
                currentRevision: 3,
                range: SPAN,
              },
            }}
          >
            {children}
          </SlotsProvider>
        ),
      }
    )

    expect(result.current).toEqual({
      status: "resolved",
      contentMarkdown: "**this** is",
      authorId: "usr_1",
      actorType: "user",
      authorName: "Ada",
      editedAt: null,
      attachments: [],
      version: 2,
      currentRevision: 3,
      range: SPAN,
      sourceReadable: false,
    })
  })

  it("keeps a cached event out of a pointer pinned to a different revision", async () => {
    await db.events.put({
      id: "evt_v3",
      workspaceId: "ws_1",
      streamId: "stream_src",
      sequence: "1",
      _sequenceNum: 1,
      eventType: "message_created",
      payload: { messageId: "msg_edited", contentMarkdown: "the edited body", revision: 3 },
      actorId: "usr_42",
      actorType: "user",
      createdAt: "2026-04-23T10:00:00Z",
      _cachedAt: Date.now(),
    })

    const { result, rerender } = renderHook(
      ({ version }) =>
        useSharedMessageSource({
          workspaceId: "ws_1",
          messageId: "msg_edited",
          streamId: "stream_src",
          version,
          range: null,
        }),
      { initialProps: { version: 3 } }
    )

    await waitFor(() => expect(result.current.status).toBe("resolved"))

    rerender({ version: 2 })
    expect(result.current.status).toBe("pending")
  })
})

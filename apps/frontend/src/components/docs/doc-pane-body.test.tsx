import { StrictMode, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import type { Editor, JSONContent } from "@tiptap/core"
import * as Y from "yjs"
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from "y-prosemirror"
import { getThreaSchema } from "@threahq/prosemirror/schema"
import { base64ToBytes, bytesToBase64 } from "@threahq/crypto"
import { DOC_FRAGMENT, type DocState, type DocUpdatedPayload, type Stream } from "@threahq/types"
import { toast } from "sonner"
import { ApiError } from "@/api/client"
import { docsApi } from "@/api/docs"
import { TooltipProvider } from "@/components/ui/tooltip"
import { RevealOnReady } from "@/contexts/coordinated-loading-context"
import { MediaGalleryProvider } from "@/contexts/media-gallery-context"
import { __resetOverlayHistoryForTests } from "@/components/ui/history-back-close"
import { FLUSH_CAP_MS } from "@/lib/docs/doc-sync"
import { requestBlockFocus, takeBlockFocus } from "@/lib/docs/block-focus"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import * as renameModule from "@/hooks/use-rename-stream"
import * as regenerateModule from "@/hooks/use-regenerate-title"
import * as attachmentsModule from "@/hooks/use-attachments"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as workspaceEmojiModule from "@/hooks/use-workspace-emoji"
import * as socketRoomModule from "@/lib/socket-room"
import * as operationQueueModule from "@/sync/operation-queue"
import * as syncEngineModule from "@/sync/sync-engine"
import { SocketEventGate } from "@/sync/socket-event-gate"
import * as triggersModule from "@/components/editor/triggers"
import type { EffectiveArchived } from "@/hooks/use-effective-archived"
import { DocPaneBody } from "./doc-pane-body"
import { useDocSync } from "./use-doc-sync"
import { BLOCK_HIGHLIGHT_MS } from "@/components/editor/doc-block-landing-extension"
// eslint-disable-next-line no-restricted-imports -- test clears the doc local copies the real sync writes
import { db } from "@/db"

const WORKSPACE_ID = "ws_1"
const DOC_ID = "stream_doc"

function paragraphs(...texts: string[]): JSONContent {
  return { type: "doc", content: texts.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) }
}

function docState(ydoc: Y.Doc, seq: number): DocState {
  return { stream: { id: DOC_ID } as Stream, seq, state: bytesToBase64(Y.encodeStateAsUpdate(ydoc)), sections: [] }
}

function proseMirror(): HTMLElement & { editor: Editor } {
  const element = document.querySelector(".ProseMirror")
  if (!element) throw new Error("editor not mounted")
  return element as HTMLElement & { editor: Editor }
}

const LIVE: EffectiveArchived = { ownArchived: false, ancestorArchived: false, sealedById: null, isArchived: false }

interface ArchiveProps {
  archived?: EffectiveArchived
  onUnarchive?: () => void
}

function DocPane({ canWrite, archived = LIVE, onUnarchive }: { canWrite: boolean | null } & ArchiveProps) {
  const view = useDocSync(WORKSPACE_ID, DOC_ID)
  return (
    <DocPaneBody
      workspaceId={WORKSPACE_ID}
      docId={DOC_ID}
      canWrite={canWrite}
      view={view}
      archived={archived}
      onUnarchive={onUnarchive}
    />
  )
}

describe("DocPaneBody", () => {
  let gate: SocketEventGate
  let serverDoc: Y.Doc
  let queryClient: QueryClient
  let joinRoom: MockInstance<typeof socketRoomModule.joinRoomWithAck>
  let kickOperationQueue: ReturnType<typeof vi.fn>
  let socket: { on: MockInstance; off: MockInstance; emit: MockInstance; connected: boolean }

  beforeEach(() => {
    vi.spyOn(contextsModule, "usePanel").mockReturnValue({
      getPanelUrl: (panelId: string) => `/w/${WORKSPACE_ID}?panel=${panelId}`,
    } as unknown as ReturnType<typeof contextsModule.usePanel>)
    serverDoc = prosemirrorJSONToYDoc(getThreaSchema(), paragraphs("Rotation tracker"), DOC_FRAGMENT)
    gate = new SocketEventGate(WORKSPACE_ID)
    socket = { on: vi.fn(), off: vi.fn(), emit: vi.fn(), connected: true }
    vi.spyOn(contextsModule, "useSocket").mockReturnValue(
      socket as unknown as ReturnType<typeof contextsModule.useSocket>
    )
    vi.spyOn(contextsModule, "useSocketReconnectCount").mockReturnValue(0)
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: { keyboardShortcuts: {} },
      isLoading: false,
    } as unknown as ReturnType<typeof contextsModule.usePreferences>)
    vi.spyOn(renameModule, "useRenameStream").mockReturnValue({
      rename: vi.fn<(name: string) => Promise<void>>().mockResolvedValue(undefined),
      canRename: true,
      isPending: false,
      error: null,
    })
    vi.spyOn(regenerateModule, "useRegenerateTitle").mockReturnValue({
      regenerate: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      isPending: false,
      error: null,
    })
    vi.spyOn(hooksModule, "useCurrentWorkspaceUser").mockReturnValue({
      id: "usr_viewer",
      name: "Viewer",
    } as unknown as ReturnType<typeof hooksModule.useCurrentWorkspaceUser>)
    joinRoom = vi.spyOn(socketRoomModule, "joinRoomWithAck").mockResolvedValue(undefined)
    kickOperationQueue = vi.fn()
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue({
      getLiveEventSource: () => gate,
      backfillStreamGap: vi.fn(),
      kickOperationQueue,
    } as unknown as ReturnType<typeof syncEngineModule.useOptionalSyncEngine>)
    vi.spyOn(mentionablesModule, "useMentionables").mockReturnValue({
      mentionables: [],
    } as unknown as ReturnType<typeof mentionablesModule.useMentionables>)
    vi.spyOn(workspaceEmojiModule, "useWorkspaceEmoji").mockReturnValue({
      emojis: [],
      emojiWeights: new Map(),
      toEmoji: () => null,
      fromEmoticon: () => null,
    } as unknown as ReturnType<typeof workspaceEmojiModule.useWorkspaceEmoji>)
    vi.spyOn(triggersModule, "useMentionSuggestion").mockReturnValue({
      suggestionConfig: null,
      renderMentionList: () => null,
    } as unknown as ReturnType<typeof triggersModule.useMentionSuggestion>)
    vi.spyOn(triggersModule, "useChannelSuggestion").mockReturnValue({
      suggestionConfig: null,
      renderChannelList: () => null,
    } as unknown as ReturnType<typeof triggersModule.useChannelSuggestion>)
    vi.spyOn(triggersModule, "useEmojiSuggestion").mockReturnValue({
      suggestionConfig: null,
      renderEmojiGrid: () => null,
    } as unknown as ReturnType<typeof triggersModule.useEmojiSuggestion>)
    vi.spyOn(triggersModule, "useDocCreateSuggestion").mockReturnValue({
      docCreateOptions: undefined,
      renderDocCreateList: () => null,
    } as unknown as ReturnType<typeof triggersModule.useDocCreateSuggestion>)
    vi.spyOn(docsApi, "get").mockImplementation(async () => docState(serverDoc, 1))
    vi.spyOn(docsApi, "listUpdates").mockResolvedValue({ updates: [], hasMore: false })
    vi.spyOn(docsApi, "listThreads").mockResolvedValue({ threads: [] })
    vi.spyOn(docsApi, "listBacklinks").mockResolvedValue({ backlinks: [] })
    vi.spyOn(docsApi, "postUpdate").mockResolvedValue({ seq: 2, applied: true, touchedBlockIds: [] })
  })

  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    await db.docStates.clear()
    await db.streams.clear()
  })

  function tree(
    canWrite: boolean | null,
    wrap: (body: ReactNode) => ReactNode = (body) => body,
    archive: ArchiveProps = {}
  ) {
    return (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/w/${WORKSPACE_ID}`]}>
            <MediaGalleryProvider>
              <Routes>
                <Route path="/w/:workspaceId" element={wrap(<DocPane canWrite={canWrite} {...archive} />)} />
              </Routes>
            </MediaGalleryProvider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>
    )
  }

  function mount(
    canWrite: boolean | null = true,
    {
      strict = false,
      wrap,
      archive,
    }: { strict?: boolean; wrap?: (body: ReactNode) => ReactNode; archive?: ArchiveProps } = {}
  ) {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = render(
      strict ? <StrictMode>{tree(canWrite, wrap, archive)}</StrictMode> : tree(canWrite, wrap, archive)
    )
    return {
      ...view,
      rerender: (next: boolean | null) =>
        view.rerender(strict ? <StrictMode>{tree(next, wrap, archive)}</StrictMode> : tree(next, wrap, archive)),
    }
  }

  async function mountLoaded(...args: Parameters<typeof mount>) {
    const view = mount(...args)
    await waitFor(() => expect(proseMirror().textContent).toBe("Rotation tracker"))
    return view
  }

  function remoteParagraph(text: string, seq: number): DocUpdatedPayload {
    const before = Y.encodeStateVector(serverDoc)
    const paragraph = new Y.XmlElement("paragraph")
    paragraph.insert(0, [new Y.XmlText(text)])
    serverDoc.getXmlFragment(DOC_FRAGMENT).push([paragraph])
    return {
      workspaceId: WORKSPACE_ID,
      streamId: DOC_ID,
      seq,
      update: bytesToBase64(Y.encodeStateAsUpdate(serverDoc, before)),
      touchedBlockIds: [],
      actorId: "usr_other",
      actorType: "user",
    }
  }

  it("posts a local edit once it ends a word", async () => {
    await mountLoaded()

    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" for March ").run()
    })

    await waitFor(() => expect(docsApi.postUpdate).toHaveBeenCalledTimes(1), { timeout: 2000 })
    const posted = new Y.Doc()
    Y.applyUpdate(posted, Y.encodeStateAsUpdate(serverDoc))
    const [workspaceId, docId, update] = vi.mocked(docsApi.postUpdate).mock.calls[0]
    Y.applyUpdate(posted, base64ToBytes(update))
    expect({ workspaceId, docId, text: posted.getXmlFragment(DOC_FRAGMENT).toString() }).toEqual({
      workspaceId: WORKSPACE_ID,
      docId: DOC_ID,
      text: expect.stringContaining("Rotation tracker for March"),
    })
  })

  it("should save unsent edits when the editor loses focus", async () => {
    await mountLoaded()

    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" draft").run()
    })
    fireEvent.blur(proseMirror())

    await waitFor(() => expect(docsApi.postUpdate).toHaveBeenCalledTimes(1), { timeout: FLUSH_CAP_MS - 200 })
    const posted = new Y.Doc()
    Y.applyUpdate(posted, Y.encodeStateAsUpdate(serverDoc))
    Y.applyUpdate(posted, base64ToBytes(vi.mocked(docsApi.postUpdate).mock.calls[0][2]))
    expect(posted.getXmlFragment(DOC_FRAGMENT).toString()).toContain("Rotation tracker draft")
  })

  it("should fetch missed edits when the browser comes back online", async () => {
    await mountLoaded()
    await waitFor(() => expect(docsApi.listUpdates).toHaveBeenCalledTimes(1))

    window.dispatchEvent(new Event("online"))

    await waitFor(() => expect(docsApi.listUpdates).toHaveBeenCalledTimes(2))
  })

  it("should send unsent edits when the browser comes back online", async () => {
    await mountLoaded()

    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" draft").run()
    })
    window.dispatchEvent(new Event("online"))

    await waitFor(() => expect(docsApi.postUpdate).toHaveBeenCalledTimes(1), { timeout: FLUSH_CAP_MS - 200 })
  })

  it("shows a remote update delivered through the live event source", async () => {
    await mountLoaded()
    await waitFor(() => expect(docsApi.listUpdates).toHaveBeenCalledTimes(1))

    const payload = remoteParagraph("Second shift", 2)
    await act(() => gate.dispatch("doc:updated", payload))

    await waitFor(() => expect(proseMirror().textContent).toBe("Rotation trackerSecond shift"))
    expect(docsApi.listUpdates).toHaveBeenCalledTimes(1)
  })

  it("marks an archived doc with a pinned bar that unarchives it, and grays out its content", async () => {
    const onUnarchive = vi.fn()
    await mountLoaded(false, { archive: { archived: { ...LIVE, ownArchived: true, isArchived: true }, onUnarchive } })
    await userEvent.click(await screen.findByRole("button", { name: "Unarchive" }))
    expect({
      label: screen.queryByText("Archived") !== null,
      unarchived: onUnarchive.mock.calls.length,
      grayed: proseMirror().closest(".grayscale") !== null,
    }).toEqual({ label: true, unarchived: 1, grayed: true })
  })

  it("reports a refused edit once and remounts on a fresh copy of the saved doc", async () => {
    const toastError = vi.spyOn(toast, "error").mockReturnValue("toast")
    vi.mocked(docsApi.postUpdate).mockRejectedValueOnce(new ApiError(400, "DOC_UPDATE_INVALID", "invalid"))
    await mountLoaded()
    const firstEditor = proseMirror().editor

    act(() => {
      firstEditor.chain().focus("end").insertContent(" refused.").run()
    })

    await waitFor(() => expect(proseMirror().editor).not.toBe(firstEditor), { timeout: 2000 })
    await waitFor(() => expect(proseMirror().textContent).toBe("Rotation tracker"))
    expect({
      toasts: toastError.mock.calls.map(([message]) => message),
      loads: vi.mocked(docsApi.get).mock.calls.length,
    }).toEqual({
      toasts: ["Your last edit couldn't be saved"],
      loads: 3,
    })
  })

  it("should reopen from this device's copy with edits made offline, and send them once back online", async () => {
    vi.spyOn(operationQueueModule, "enqueueDocUpdate").mockResolvedValue()
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false)
    const first = await mountLoaded()
    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" offline").run()
    })
    first.unmount()
    vi.mocked(docsApi.get).mockRejectedValue(new TypeError("Failed to fetch"))

    mount()

    await waitFor(() => expect(proseMirror().textContent).toBe("Rotation tracker offline"))
    online.mockReturnValue(true)
    act(() => {
      window.dispatchEvent(new Event("online"))
    })
    await waitFor(() => expect(docsApi.postUpdate).toHaveBeenCalledTimes(1))
    const posted = new Y.Doc()
    Y.applyUpdate(posted, Y.encodeStateAsUpdate(serverDoc))
    Y.applyUpdate(posted, base64ToBytes(vi.mocked(docsApi.postUpdate).mock.calls[0]![2]))
    expect(yDocToProsemirrorJSON(posted, DOC_FRAGMENT)).toEqual(paragraphs("Rotation tracker offline"))
  })

  it("keeps one live session under StrictMode: one load in use, one POST per edit, remote updates applied", async () => {
    await mountLoaded(true, { strict: true })

    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" for March ").run()
    })
    await waitFor(() => expect(docsApi.postUpdate).toHaveBeenCalledTimes(1), { timeout: 2000 })
    await act(() => gate.dispatch("doc:updated", remoteParagraph("Second shift", 3)))

    await waitFor(() => expect(proseMirror().textContent).toBe("Rotation tracker for March Second shift"))
    await new Promise((resolve) => setTimeout(resolve, FLUSH_CAP_MS + 200))
    expect(docsApi.postUpdate).toHaveBeenCalledTimes(1)
  })

  it("catches up from the loaded seq once the room join is acked, and again after a reconnect", async () => {
    const reconnects = vi.spyOn(contextsModule, "useSocketReconnectCount").mockReturnValue(0)
    const view = await mountLoaded()
    await waitFor(() => expect(docsApi.listUpdates).toHaveBeenCalledTimes(1))

    reconnects.mockReturnValue(1)
    view.rerender(true)

    await waitFor(() => expect(docsApi.listUpdates).toHaveBeenCalledTimes(2))
    expect({
      rooms: joinRoom.mock.calls.map(([, room]) => room),
      afters: vi.mocked(docsApi.listUpdates).mock.calls.map(([, , after]) => after),
    }).toEqual({
      rooms: [`ws:${WORKSPACE_ID}:stream:${DOC_ID}`, `ws:${WORKSPACE_ID}:stream:${DOC_ID}`],
      afters: [1, 1],
    })
  })

  it("applies an update committed between the load and the room join once the join is acked", async () => {
    let ackJoin!: () => void
    joinRoom.mockImplementation(() => new Promise<void>((resolve) => (ackJoin = resolve)))
    await mountLoaded()
    const missed = remoteParagraph("Committed before the join", 2)
    vi.mocked(docsApi.listUpdates).mockResolvedValue({ updates: [missed], hasMore: false })
    expect(docsApi.listUpdates).not.toHaveBeenCalled()

    await act(async () => ackJoin())

    await waitFor(() => expect(proseMirror().textContent).toBe("Rotation trackerCommitted before the join"))
  })

  it("holds the skeleton and the reveal until the viewer's write access resolves", async () => {
    const onReveal = vi.fn()
    const view = mount(null, {
      wrap: (body) => (
        <RevealOnReady revealed={false} onReveal={onReveal} fallback={null}>
          {body}
        </RevealOnReady>
      ),
    })
    await waitFor(() => expect(docsApi.get).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const unresolved = {
      skeleton: screen.queryByLabelText("Loading doc") !== null,
      editor: document.querySelector(".ProseMirror") !== null,
      revealed: onReveal.mock.calls.length > 0,
    }

    view.rerender(true)

    await waitFor(() => expect(proseMirror().textContent).toBe("Rotation tracker"))
    expect({ unresolved, revealed: onReveal.mock.calls.length > 0 }).toEqual({
      unresolved: { skeleton: true, editor: false, revealed: false },
      revealed: true,
    })
  })

  it("tells a viewer whose edit was refused for lack of access that the doc is read-only for them", async () => {
    const toastError = vi.spyOn(toast, "error").mockReturnValue("toast")
    vi.mocked(docsApi.postUpdate).mockRejectedValueOnce(new ApiError(403, "STREAM_READ_ONLY", "read only"))
    await mountLoaded()

    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" refused.").run()
    })

    await waitFor(() => expect(toastError).toHaveBeenCalled(), { timeout: 2000 })
    expect(toastError.mock.calls.map(([message]) => message)).toEqual(["You can't edit this doc"])
  })

  it("queues unsaved edits and stops listening when the pane closes", async () => {
    const enqueue = vi.spyOn(operationQueueModule, "enqueueDocUpdate").mockResolvedValue()
    const off = vi.spyOn(gate, "off")
    const view = await mountLoaded()

    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" closing").run()
    })
    view.unmount()

    await waitFor(() => expect(kickOperationQueue).toHaveBeenCalledTimes(1))
    const [workspaceId, docId] = enqueue.mock.calls[0]
    expect({
      queued: { workspaceId, docId },
      enqueues: enqueue.mock.calls.length,
      posts: vi.mocked(docsApi.postUpdate).mock.calls.length,
      listening: off.mock.calls.map(([event]) => event),
    }).toEqual({
      queued: { workspaceId: WORKSPACE_ID, docId: DOC_ID },
      enqueues: 1,
      posts: 0,
      listening: expect.arrayContaining(["doc:updated"]),
    })
  })

  it.each([
    {
      name: "the page is unloaded",
      hide: () => window.dispatchEvent(new Event("pagehide")),
    },
    {
      name: "a backgrounded tab is hidden",
      hide: () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
        document.dispatchEvent(new Event("visibilitychange"))
      },
    },
  ])("should queue unsent edits while the pane stays mounted when $name", async ({ hide }) => {
    const enqueue = vi.spyOn(operationQueueModule, "enqueueDocUpdate").mockResolvedValue()
    await mountLoaded()
    act(() => {
      proseMirror().editor.chain().focus("end").insertContent(" draft").run()
    })

    act(hide)

    await waitFor(() => expect(enqueue).toHaveBeenCalledTimes(1))
    const queued = new Y.Doc()
    Y.applyUpdate(queued, Y.encodeStateAsUpdate(serverDoc))
    Y.applyUpdate(queued, base64ToBytes(enqueue.mock.calls[0]![2]))
    expect(yDocToProsemirrorJSON(queued, DOC_FRAGMENT)).toEqual(paragraphs("Rotation tracker draft"))
  })

  it("should not leave the doc room when the pane closes, since other subscribers share it", async () => {
    const view = await mountLoaded()
    await waitFor(() => expect(joinRoom).toHaveBeenCalledTimes(1))

    view.unmount()

    expect(socket.emit.mock.calls.filter(([event]) => event === "leave")).toEqual([])
  })

  it("should drop an in-flight upload placeholder from the edits it hands off when the pane closes", async () => {
    const enqueue = vi.spyOn(operationQueueModule, "enqueueDocUpdate").mockResolvedValue()
    const uploadFile = vi.fn(() => new Promise<never>(() => {}))
    vi.spyOn(attachmentsModule, "useAttachments").mockReturnValue({
      uploadFile,
      imageCount: 0,
    } as unknown as ReturnType<typeof attachmentsModule.useAttachments>)
    const view = await mountLoaded()
    act(() => {
      proseMirror().editor.commands.focus("end")
    })
    const file = new File(["png"], "shot.png", { type: "image/png" })
    fireEvent.paste(proseMirror(), { clipboardData: { files: [file], types: ["Files"], getData: () => "" } })
    await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1))

    view.unmount()

    await waitFor(() => expect(kickOperationQueue).toHaveBeenCalled())
    const saved = new Y.Doc()
    Y.applyUpdate(saved, Y.encodeStateAsUpdate(serverDoc))
    for (const [, , update] of vi.mocked(docsApi.postUpdate).mock.calls) Y.applyUpdate(saved, base64ToBytes(update))
    for (const [, , update] of enqueue.mock.calls) Y.applyUpdate(saved, base64ToBytes(update))
    expect({
      handedOff: enqueue.mock.calls.length > 0,
      placeholder: JSON.stringify(yDocToProsemirrorJSON(saved, DOC_FRAGMENT)).includes("attachmentReference"),
    }).toEqual({ handedOff: true, placeholder: false })
  })

  it("removes a placeholder whose upload failed instead of leaving an error chip in the shared doc", async () => {
    const toastError = vi.spyOn(toast, "error").mockReturnValue("toast")
    let failUpload!: (error: Error) => void
    const uploadFile = vi.fn(() => new Promise<never>((_resolve, reject) => (failUpload = reject)))
    vi.spyOn(attachmentsModule, "useAttachments").mockReturnValue({
      uploadFile,
      imageCount: 0,
    } as unknown as ReturnType<typeof attachmentsModule.useAttachments>)
    await mountLoaded()
    act(() => {
      proseMirror().editor.commands.focus("end")
    })

    const file = new File(["png"], "shot.png", { type: "image/png" })
    fireEvent.paste(proseMirror(), { clipboardData: { files: [file], types: ["Files"], getData: () => "" } })
    await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1))
    const withPlaceholder = JSON.stringify(proseMirror().editor.getJSON())
    await act(async () => failUpload(new Error("Too large")))

    await waitFor(() => expect(toastError).toHaveBeenCalled())
    expect({
      withPlaceholder: withPlaceholder.includes('"type":"attachmentReference"'),
      afterFailure: JSON.stringify(proseMirror().editor.getJSON()).includes('"type":"attachmentReference"'),
      toasts: toastError.mock.calls.map(([message]) => message),
    }).toEqual({ withPlaceholder: true, afterFailure: false, toasts: ["Couldn't upload the file"] })
  })

  it("should upload files picked from the attach button into the doc", async () => {
    const uploadFile = vi.fn(() => new Promise<never>(() => {}))
    vi.spyOn(attachmentsModule, "useAttachments").mockReturnValue({
      uploadFile,
      imageCount: 0,
    } as unknown as ReturnType<typeof attachmentsModule.useAttachments>)
    await mountLoaded()
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const openPicker = vi.spyOn(input, "click").mockImplementation(() => {})
    const file = new File(["png"], "shot.png", { type: "image/png" })

    fireEvent.click(screen.getByRole("button", { name: "Attach files" }))
    expect(openPicker).toHaveBeenCalledTimes(1)
    fireEvent.change(input, { target: { files: [file] } })

    await waitFor(() => expect(uploadFile).toHaveBeenCalledWith(file))
    expect(JSON.stringify(proseMirror().editor.getJSON())).toContain('"type":"attachmentReference"')
  })

  it("should add picked images and videos to the doc as media, and other files as chips", async () => {
    const uploadFile = vi.fn(() => new Promise<never>(() => {}))
    vi.spyOn(attachmentsModule, "useAttachments").mockReturnValue({
      uploadFile,
      imageCount: 0,
    } as unknown as ReturnType<typeof attachmentsModule.useAttachments>)
    await mountLoaded()
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    const files = [
      new File(["png"], "shot.png", { type: "image/png" }),
      new File(["mp4"], "clip.mp4", { type: "video/mp4" }),
      new File(["pdf"], "notes.pdf", { type: "application/pdf" }),
    ]

    fireEvent.change(input, { target: { files } })

    await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(3))
    const displays: Record<string, unknown> = {}
    proseMirror().editor.state.doc.descendants((node) => {
      if (node.type.name === "attachmentReference") displays[node.attrs.filename as string] = node.attrs.display
    })
    expect(displays).toEqual({ "shot.png": "inline", "clip.mp4": "inline", "notes.pdf": "pill" })
  })

  describe("undo and redo", () => {
    const button = (name: string) => screen.getByRole("button", { name })
    const available = () => ({
      undo: button("Undo").getAttribute("aria-disabled") !== "true",
      redo: button("Redo").getAttribute("aria-disabled") !== "true",
    })
    const checked = () => {
      const states: unknown[] = []
      proseMirror().editor.state.doc.descendants((node) => {
        if (node.type.name === "taskItem") states.push(node.attrs.checked)
      })
      return states
    }

    async function mountTasks() {
      serverDoc = prosemirrorJSONToYDoc(
        getThreaSchema(),
        {
          type: "doc",
          content: [
            {
              type: "taskList",
              content: [
                {
                  type: "taskItem",
                  attrs: { checked: false },
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Milk" }] }],
                },
              ],
            },
          ],
        },
        DOC_FRAGMENT
      )
      mount()
      await waitFor(() => expect(proseMirror().querySelector("p")).toHaveTextContent(/^Milk$/))
    }

    it("should undo and redo a ticked box from the buttons, without focusing the editor", async () => {
      await mountTasks()
      const seen = [{ checked: checked(), ...available() }]
      for (const act of [screen.getByRole("checkbox"), button("Undo"), button("Redo")]) {
        await userEvent.click(act)
        seen.push({ checked: checked(), ...available() })
      }

      expect({ seen, editorFocused: proseMirror().contains(document.activeElement) }).toEqual({
        seen: [
          { checked: [false], undo: false, redo: false },
          { checked: [true], undo: true, redo: false },
          { checked: [false], undo: false, redo: true },
          { checked: [true], undo: true, redo: false },
        ],
        editorFocused: false,
      })
    })

    it("should undo a ticked box from the keyboard while nothing is focused, but leave text fields alone", async () => {
      await mountTasks()
      await userEvent.click(screen.getByRole("checkbox"))
      const field = document.body.appendChild(document.createElement("input"))
      const seen: unknown[] = []
      const press = (target: Element, init: KeyboardEventInit) => {
        fireEvent.keyDown(target, { ctrlKey: true, ...init })
        seen.push(checked())
      }

      press(field, { key: "z", code: "KeyZ" })
      press(document.body, { key: "z", code: "KeyZ" })
      press(document.body, { key: "Z", code: "KeyZ", shiftKey: true })
      field.remove()

      expect(seen).toEqual([[true], [false], [true]])
    })

    it("should leave a teammate's edit out of what the undo button offers", async () => {
      await mountLoaded()
      await act(() => gate.dispatch("doc:updated", remoteParagraph("From a teammate", 2)))
      await waitFor(() => expect(proseMirror().textContent).toContain("From a teammate"))
      expect(available()).toEqual({ undo: false, redo: false })
    })

    it.each([
      {
        outcome: "bring back the finished file",
        settle: { attachment: { id: "attach_1", status: "uploaded" }, imageIndex: null },
        redone: [["attach_1", "uploaded"]],
      },
      {
        outcome: "not bring back a placeholder whose upload failed",
        settle: { attachment: { id: "attach_1", status: "error", error: "Too big" }, imageIndex: null },
        redone: [],
      },
    ])("should $outcome when an attachment undone mid-upload is redone", async ({ settle, redone }) => {
      let finish: (result: unknown) => void = () => {}
      vi.spyOn(attachmentsModule, "useAttachments").mockReturnValue({
        uploadFile: () => new Promise((resolve) => (finish = resolve)),
        imageCount: 0,
      } as unknown as ReturnType<typeof attachmentsModule.useAttachments>)
      await mountLoaded()
      const files = () => {
        const found: unknown[] = []
        proseMirror().editor.state.doc.descendants((node) => {
          if (node.type.name === "attachmentReference") found.push([node.attrs.id, node.attrs.status])
        })
        return found
      }
      const file = new File(["pdf"], "notes.pdf", { type: "application/pdf" })
      fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } })
      await userEvent.click(button("Undo"))
      const afterUndo = files()
      await act(async () => finish(settle))
      const seen = [afterUndo]
      for (const name of ["Redo", "Undo", "Redo"]) {
        await userEvent.click(button(name))
        seen.push(files())
      }

      expect(seen).toEqual([[], redone, [], redone])
    })
  })

  describe("block landing", () => {
    let scrolled: Element[]
    const originalScrollIntoView = Element.prototype.scrollIntoView

    beforeEach(() => {
      scrolled = []
      serverDoc = prosemirrorJSONToYDoc(
        getThreaSchema(),
        {
          type: "doc",
          content: [
            { type: "paragraph", attrs: { blockId: "blk_intro" }, content: [{ type: "text", text: "Intro" }] },
            { type: "paragraph", attrs: { blockId: "blk_rota" }, content: [{ type: "text", text: "Rota" }] },
          ],
        },
        DOC_FRAGMENT
      )
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this)
      }
    })

    afterEach(() => {
      Element.prototype.scrollIntoView = originalScrollIntoView
      vi.useRealTimers()
      takeBlockFocus(DOC_ID)
    })

    async function mountBlocks() {
      mount()
      await waitFor(() => expect(proseMirror().textContent).toBe("IntroRota"))
    }

    const rota = () => screen.getByText("Rota")
    const highlighted = () =>
      [...document.querySelectorAll(".ProseMirror > *")].filter((el) => el.classList.contains("bg-primary/10"))

    it("should scroll to and briefly highlight the requested block when the doc opens with a request pending", async () => {
      requestBlockFocus(DOC_ID, "blk_rota")
      await mountBlocks()

      await waitFor(() => expect(scrolled).toEqual([rota()]))
      expect(highlighted()).toEqual([rota()])
      await waitFor(() => expect(highlighted()).toEqual([]), {
        timeout: BLOCK_HIGHLIGHT_MS + 1000,
      })
    })
  })
})

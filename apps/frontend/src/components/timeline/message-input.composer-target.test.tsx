import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { StrictMode, type ChangeEvent, type ReactNode } from "react"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useSearchParams } from "react-router-dom"
import { ComposeSlotsProvider } from "@/components/panes"
import { NO_PANELS } from "@/lib/panel-tabs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { toast } from "sonner"
import * as contextsModule from "@/contexts"
import { PendingMessagesProvider } from "@/contexts"
import * as hooksModule from "@/hooks"
import * as referenceAudienceModule from "@/hooks/use-reference-audience"
import * as useAttachmentsModule from "@/hooks/use-attachments"
import * as currentUserHook from "@/hooks/use-current-workspace-user-id"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as openAsideModule from "@/hooks/use-open-aside"
import * as authModule from "@/auth"
import * as e2eSessionStore from "@/stores/e2e-session-store"
import * as conversationReplyModule from "./conversation-reply-context"
import * as useConversationsModule from "@/hooks/use-conversations"
import * as composerModule from "@/components/composer"
import * as streamContextBagModule from "@/hooks/use-stream-context-bag"
import * as streamCommandsModule from "@/hooks/use-stream-commands"
import { spyOnExport } from "@/test"
import * as draftMessageModule from "@/hooks/use-draft-message"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { beginApplyWindow, endApplyWindow, resetApplyWindow } from "@/stores/apply-window"
import { setComposerTarget } from "@/hooks/use-composer-target"
import {
  peekShareHandoff,
  queueContentHandoff,
  queueShareHandoff,
  resetShareHandoffStoreCache,
} from "@/stores/composer-handoff-store"
// eslint-disable-next-line no-restricted-imports -- seeds/asserts the real draft + composer-target rows
import { db, sequenceToNum, type CachedDraft } from "@/db"
import { MessageInput } from "./message-input"
import { attachmentsApi } from "@/api"
import * as xhrTransport from "@/lib/uploads/xhr-upload"
import { resetUploadManager } from "@/lib/uploads/upload-manager"
import type { JSONContent } from "@threahq/types"

// The real draft composer runs here (only `useAttachments` is stubbed), so this
// file covers what a mocked composer cannot: which draft row the editor renders
// and which draft row a keystroke lands in.
const workspaceId = "ws_target"
const streamId = "stream_host"
const hostScope = "stream:stream_host"
const boardScope = "board:reply:conv_1"

const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})
const docText = (content: JSONContent): string => JSON.stringify(content).match(/"text":"([^"]*)"/)?.[1] ?? ""

const LOCKED_SESSION = {
  status: "locked",
  keyId: null,
  publicKey: null,
  privateKey: null,
  deviceTrusted: false,
  error: null,
} as ReturnType<typeof e2eSessionStore.useE2eSession>

let registeredConversationReplyHandler: ((data: { conversationId: string }) => void) | null = null
let notFound = false
let restoreAttachments: ReturnType<typeof vi.fn> = vi.fn()
let loadFailed = false
let lastActiveStreamId = streamId
let e2eEnabled = false
let openPanelSpy = vi.fn()
let renderedBodies: string[] = []
let editorRunResult = true
let lastSubmit: Promise<void> | undefined

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const { upsertLoadedDraft, stashLoadedDraft } = draftMessageModule

beforeEach(async () => {
  vi.restoreAllMocks()
  resetApplyWindow()
  resetDraftStoreCache()
  resetDraftResolutionGuard()
  resetShareHandoffStoreCache()
  localStorage.clear()
  await db.drafts.clear()
  await db.composerLoaded.clear()
  await db.composerTarget.clear()
  await db.pendingOperations.clear()
  await db.events.clear()
  registeredConversationReplyHandler = null
  notFound = false
  loadFailed = false
  lastActiveStreamId = streamId
  e2eEnabled = false
  openPanelSpy = vi.fn()
  renderedBodies = []
  editorRunResult = true

  vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
  vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
  restoreAttachments = vi.fn()
  vi.spyOn(useAttachmentsModule, "useAttachments").mockReturnValue({
    pendingAttachments: [],
    getPendingAttachmentsSnapshot: () => [],
    fileInputRef: { current: null },
    handleFileSelect: vi.fn(),
    uploadFile: vi.fn(),
    removeAttachment: vi.fn(),
    cancelUpload: vi.fn(),
    uploadedIds: [],
    isUploading: false,
    isReserving: false,
    hasFailed: false,
    clear: vi.fn(),
    restore: restoreAttachments,
    imageCount: 0,
  } as unknown as ReturnType<typeof useAttachmentsModule.useAttachments>)

  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { messageSendMode: "enter" },
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  vi.spyOn(contextsModule, "useSocketStatus").mockReturnValue(
    "connected" as ReturnType<typeof contextsModule.useSocketStatus>
  )
  vi.spyOn(contextsModule, "usePanel").mockReturnValue({
    openPanel: openPanelSpy,
    layout: NO_PANELS,
    getFocusedPanelUrl: (panelId: string) => `/?panel=${panelId}**`,
    getTabUrl: (panelId: string) => `/?panel=${panelId}`,
  } as unknown as ReturnType<typeof contextsModule.usePanel>)
  vi.spyOn(contextsModule, "usePaneFocusLanding").mockReturnValue({ current: 0 })
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue(
    [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue(
    [] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
  )
  vi.spyOn(authModule, "useUser").mockReturnValue(null as unknown as ReturnType<typeof authModule.useUser>)
  vi.spyOn(hooksModule, "useStreamBootstrap").mockReturnValue({
    data: undefined,
  } as unknown as ReturnType<typeof hooksModule.useStreamBootstrap>)
  spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => []) as never)
  // `/aside` in the composer creates a stream through the stream service, which
  // these tests deliberately mount without a ServicesProvider.
  spyOnExport(openAsideModule, "useOpenAside").mockReturnValue((async () => {}) as never)
  vi.spyOn(hooksModule, "useMentionStreamContext").mockReturnValue(
    undefined as unknown as ReturnType<typeof hooksModule.useMentionStreamContext>
  )
  vi.spyOn(hooksModule, "useStreamOrDraft").mockImplementation(
    () =>
      ({
        stream: { id: streamId, e2eEnabled, rootStreamId: streamId },
        sendMessage: vi.fn().mockResolvedValue({}),
      }) as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>
  )
  spyOnExport(referenceAudienceModule, "useReferenceAudience").mockReturnValue(() => ({
    sendWarning: null,
    audienceByStreamId: new Map(),
    awaitSendWarning: null,
    sentReferenceKeys: new Set<string>(),
  }))
  vi.spyOn(hooksModule, "useScheduleMessage").mockReturnValue({
    mutateAsync: vi.fn(),
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof hooksModule.useScheduleMessage>)
  vi.spyOn(hooksModule, "useComposerHeightPublish").mockImplementation(
    () => undefined as unknown as ReturnType<typeof hooksModule.useComposerHeightPublish>
  )
  vi.spyOn(hooksModule, "useDecryptedDraftPreviews").mockReturnValue(new Map())
  vi.spyOn(streamContextBagModule, "useStreamContextBag").mockReturnValue({
    data: { bag: null, refs: [] },
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof streamContextBagModule.useStreamContextBag>)
  vi.spyOn(conversationReplyModule, "useConversationReply").mockReturnValue({
    triggerReplyInConversation: vi.fn(),
    registerHandler: (handler: (data: { conversationId: string }) => void) => {
      registeredConversationReplyHandler = handler
      return () => {
        registeredConversationReplyHandler = null
      }
    },
  } as unknown as ReturnType<typeof conversationReplyModule.useConversationReply>)
  vi.spyOn(useConversationsModule, "useConversationBoardPost").mockImplementation(
    (_workspaceId: string, conversationId: string | null) =>
      ({
        post:
          conversationId && !notFound && !loadFailed
            ? {
                conversation: { id: conversationId, streamId, topicSummary: "Pizza plans" },
                recentMessages: [{ streamId: lastActiveStreamId }],
              }
            : null,
        isLoading: false,
        notFound: !!conversationId && notFound,
        loadFailed: !!conversationId && loadFailed,
        refetch: vi.fn(),
      }) as unknown as ReturnType<typeof useConversationsModule.useConversationBoardPost>
  )
  vi.spyOn(composerModule, "ScheduledMessagesPicker").mockImplementation(
    (() => null) as unknown as typeof composerModule.ScheduledMessagesPicker
  )
  vi.spyOn(composerModule, "FloatingComposerShell").mockImplementation((({
    children,
    hidden,
  }: {
    children: ReactNode
    hidden?: boolean
  }) => (hidden ? null : <div>{children}</div>)) as unknown as typeof composerModule.FloatingComposerShell)
  // Renders the composer's live content and offers a keystroke, so a test can
  // read which draft is on screen and write into whichever draft is open.
  vi.spyOn(composerModule, "MessageComposer").mockImplementation((({
    content,
    onContentChange,
    composerRef,
    onSubmit,
    pendingAttachments,
    onFileSelect,
  }: {
    content: JSONContent
    onContentChange: (value: JSONContent) => void
    composerRef?: { current: unknown }
    onSubmit: (value?: JSONContent) => Promise<void> | void
    pendingAttachments: Array<{ filename: string }>
    onFileSelect: (event: ChangeEvent<HTMLInputElement>) => void
  }) => {
    renderedBodies.push(docText(content))
    if (composerRef) {
      const chain = {
        nextContent: content,
        setContent(nextContent: JSONContent) {
          this.nextContent = nextContent
          return this
        },
        focus() {
          return this
        },
        run() {
          if (editorRunResult) onContentChange(this.nextContent)
          return editorRunResult
        },
      }
      composerRef.current = {
        focus: vi.fn(),
        focusAfterQuoteReply: vi.fn(),
        getEditor: () => ({
          isDestroyed: false,
          getJSON: () => content,
          chain: () => chain,
        }),
        openSnippetEditor: vi.fn(),
      }
    }
    return (
      <div>
        <span data-testid="editor-body">{docText(content)}</span>
        <span data-testid="editor-json">{JSON.stringify(content)}</span>
        <button onClick={() => onContentChange(makeDoc("typed here"))}>type</button>
        <button onClick={() => (lastSubmit = onSubmit() ?? undefined)}>send</button>
        <button onClick={() => onContentChange({ type: "doc", content: [{ type: "paragraph" }] })}>clear</button>
        <input type="file" aria-label="attach" onChange={onFileSelect} />
        <ul aria-label="attachment chips">
          {pendingAttachments.map((attachment) => (
            <li key={attachment.filename}>{attachment.filename}</li>
          ))}
        </ul>
      </div>
    )
  }) as unknown as typeof composerModule.MessageComposer)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function mount(initialEntries: string[] = ["/"], mountStreamId: string = streamId, strict = false) {
  const tree = (
    <QueryClientProvider client={queryClient}>
      <PendingMessagesProvider>
        <MemoryRouter initialEntries={initialEntries}>
          <ComposeSlotsProvider>
            <MessageInput workspaceId={workspaceId} streamId={mountStreamId} />
          </ComposeSlotsProvider>
          <SearchParamsProbe />
        </MemoryRouter>
      </PendingMessagesProvider>
    </QueryClientProvider>
  )
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree)
}

/** The same tree with a different stream — `MessageInput` is NOT remounted per
 *  stream in the app (same route, param-only change), so a navigation is a
 *  rerender and any ref that outlives it is shared across streams. */
function rerenderAtStream(view: ReturnType<typeof mount>, nextStreamId: string) {
  view.rerender(
    <QueryClientProvider client={queryClient}>
      <PendingMessagesProvider>
        <MemoryRouter initialEntries={["/"]}>
          <ComposeSlotsProvider>
            <MessageInput workspaceId={workspaceId} streamId={nextStreamId} />
          </ComposeSlotsProvider>
          <SearchParamsProbe />
        </MemoryRouter>
      </PendingMessagesProvider>
    </QueryClientProvider>
  )
}

async function seedDrafts() {
  await upsertLoadedDraft(workspaceId, hostScope, { contentJson: makeDoc("stream body"), attachments: [] })
  await upsertLoadedDraft(workspaceId, boardScope, { contentJson: makeDoc("board body"), attachments: [] })
  await act(async () => {
    await seedDraftCacheFromIdb(workspaceId)
  })
}

/** Let pending liveQuery emissions, effects and microtasks land. */
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50))
  })
}

function SearchParamsProbe() {
  const [params] = useSearchParams()
  return <span data-testid="search-params">{params.toString()}</span>
}

async function bodyOf(scope: string): Promise<string> {
  const rows = await db.drafts.where("scope").equals(scope).toArray()
  // Sorted: rows come back in draft-id order, and two ids minted in the same millisecond order at random.
  return rows
    .map((row) => docText(row.contentJson))
    .sort()
    .join("|")
}

describe("the timeline composer's durable target", () => {
  it("stashes the target's live draft before a shared message takes over the composer", async () => {
    const original = await upsertLoadedDraft(workspaceId, hostScope, {
      contentJson: makeDoc("keep this"),
      attachments: [
        {
          id: "attach_keep",
          filename: "keep.txt",
          mimeType: "text/plain",
          sizeBytes: 12,
        },
      ],
    })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("keep this"))
    await userEvent.click(screen.getByRole("button", { name: "type" }))

    queueShareHandoff(workspaceId, streamId, {
      messageId: "msg_shared",
      streamId: "stream_source",
      authorName: "Ada",
      authorId: "usr_ada",
      actorType: "user",
      version: 1,
      range: null,
    })

    await waitFor(() => expect(screen.getByTestId("editor-json")).toHaveTextContent('"type":"sharedMessage"'), {
      timeout: 7000,
    })
    await waitFor(
      async () => {
        const loadedId = (await db.composerLoaded.get([workspaceId, hostScope]))?.draftId
        expect(loadedId).toBeDefined()
        expect(loadedId).not.toBe(original.id)
      },
      { timeout: 7000 }
    )

    expect(await db.drafts.get(original.id)).toMatchObject({
      contentJson: makeDoc("typed here"),
      attachments: [{ id: "attach_keep", filename: "keep.txt", mimeType: "text/plain", sizeBytes: 12 }],
      stashedAt: expect.any(Number),
    })
    const loadedId = (await db.composerLoaded.get([workspaceId, hostScope]))?.draftId
    expect(await db.drafts.get(loadedId!)).toMatchObject({
      contentJson: {
        type: "doc",
        content: [
          {
            type: "sharedMessage",
            attrs: {
              messageId: "msg_shared",
              streamId: "stream_source",
              authorName: "Ada",
              authorId: "usr_ada",
              actorType: "user",
            },
          },
          { type: "paragraph" },
        ],
      },
    })
  }, 10_000)

  it("adopts an aside draft's files with its blocks — held by the composer and persisted on the draft", async () => {
    await upsertLoadedDraft(workspaceId, hostScope, { contentJson: makeDoc(""), attachments: [] })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toBeInTheDocument())
    const file = { id: "attach_brief", filename: "brief.pdf", mimeType: "application/pdf", sizeBytes: 1200 }

    queueContentHandoff(
      workspaceId,
      streamId,
      [{ type: "paragraph", content: [{ type: "text", text: "from the aside" }] }],
      [file]
    )

    await waitFor(() => expect(screen.getByTestId("editor-json")).toHaveTextContent("from the aside"), {
      timeout: 7000,
    })
    await waitFor(() => expect(restoreAttachments).toHaveBeenCalledWith([file]), { timeout: 7000 })
    await waitFor(
      async () => {
        const loadedId = (await db.composerLoaded.get([workspaceId, hostScope]))?.draftId
        expect(loadedId).toBeDefined()
        expect(await db.drafts.get(loadedId!)).toMatchObject({ attachments: [file] })
      },
      { timeout: 7000 }
    )
  }, 10_000)

  it("keeps the draft and handoff when the destination cannot be stashed", async () => {
    const original = await upsertLoadedDraft(workspaceId, hostScope, {
      contentJson: makeDoc("keep this"),
      attachments: [],
    })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("keep this"))

    vi.spyOn(draftMessageModule, "stashLoadedDraft").mockRejectedValueOnce(new Error("IDB unavailable"))
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const toastSpy = vi.spyOn(toast, "error").mockImplementation(() => "toast-id")
    queueShareHandoff(workspaceId, streamId, {
      messageId: "msg_retry",
      streamId: "stream_source",
      authorName: "Ada",
      authorId: "usr_ada",
      actorType: "user",
      version: 1,
      range: null,
    })

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith("Couldn't prepare this composer for sharing. Your draft was kept.")
    )
    expect(screen.getByTestId("editor-body")).toHaveTextContent("keep this")
    expect((await db.composerLoaded.get([workspaceId, hostScope]))?.draftId).toBe(original.id)
    expect((await db.drafts.get(original.id))?.stashedAt).toBeUndefined()
    expect(peekShareHandoff(workspaceId, streamId)?.messageId).toBe("msg_retry")
    expect(errorSpy).toHaveBeenCalled()
  }, 10_000)

  it("keeps the handoff when the destination editor rejects insertion", async () => {
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
    mount()
    editorRunResult = false
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const toastSpy = vi.spyOn(toast, "error").mockImplementation(() => "toast-id")
    queueShareHandoff(workspaceId, streamId, {
      messageId: "msg_rejected",
      streamId: "stream_source",
      authorName: "Ada",
      authorId: "usr_ada",
      actorType: "user",
      version: 1,
      range: null,
    })

    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith("Couldn't prepare this composer for sharing. Your draft was kept.")
    )
    expect(screen.getByTestId("editor-json")).not.toHaveTextContent('"messageId":"msg_rejected"')
    expect(peekShareHandoff(workspaceId, streamId)?.messageId).toBe("msg_rejected")
    expect(await db.composerLoaded.get([workspaceId, hostScope])).toBeUndefined()
    expect(errorSpy).toHaveBeenCalled()
  }, 10_000)

  it("keeps the handoff through StrictMode's throwaway effect", async () => {
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
    queueShareHandoff(workspaceId, streamId, {
      messageId: "msg_strict",
      streamId: "stream_source",
      authorName: "Ada",
      authorId: "usr_ada",
      actorType: "user",
      version: 1,
      range: null,
    })

    mount(["/"], streamId, true)

    await waitFor(() => expect(screen.getByTestId("editor-json")).toHaveTextContent('"messageId":"msg_strict"'), {
      timeout: 7000,
    })
    await waitFor(async () => expect((await db.composerLoaded.get([workspaceId, hostScope]))?.draftId).toBeDefined(), {
      timeout: 7000,
    })
    expect(screen.getByTestId("editor-json").textContent?.match(/msg_strict/g)).toHaveLength(1)
  }, 10_000)

  it("hydrates the destination before stashing when navigation reuses the composer", async () => {
    const targetStreamId = "stream_target"
    const targetScope = `stream:${targetStreamId}`
    const source = await upsertLoadedDraft(workspaceId, hostScope, {
      contentJson: makeDoc("source body"),
      attachments: [],
    })
    const target = await upsertLoadedDraft(workspaceId, targetScope, {
      contentJson: makeDoc("target body"),
      attachments: [],
    })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })

    const view = mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("source body"))
    queueShareHandoff(workspaceId, targetStreamId, {
      messageId: "msg_target",
      streamId: "stream_source",
      authorName: "Ada",
      authorId: "usr_ada",
      actorType: "user",
      version: 1,
      range: null,
    })
    rerenderAtStream(view, targetStreamId)

    await waitFor(() => expect(screen.getByTestId("editor-json")).toHaveTextContent('"messageId":"msg_target"'), {
      timeout: 7000,
    })
    await waitFor(
      async () => {
        const loadedId = (await db.composerLoaded.get([workspaceId, targetScope]))?.draftId
        expect(loadedId).toBeDefined()
        expect(loadedId).not.toBe(target.id)
      },
      { timeout: 7000 }
    )

    expect(await db.drafts.get(source.id)).toMatchObject({ contentJson: makeDoc("source body") })
    expect(await db.drafts.get(target.id)).toMatchObject({
      contentJson: makeDoc("target body"),
      stashedAt: expect.any(Number),
    })
  }, 10_000)

  it("gives a failed command's content back to the composer that sent it, stashing what was typed meanwhile", async () => {
    const commandDoc: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "slashCommand", attrs: { name: "spawn" } },
            { type: "text", text: " x" },
          ],
        },
      ],
    }
    spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => [
      { name: "spawn", description: "Spawn a coding session" },
    ]) as never)
    vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_1" } as unknown as ReturnType<
      typeof authModule.useUser
    >)
    vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
      { id: "usr_1", workosUserId: "workos_1" },
    ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
    await upsertLoadedDraft(workspaceId, hostScope, { contentJson: commandDoc, attachments: [] })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })

    mount()
    await waitFor(() => expect(screen.getByTestId("editor-json")).toHaveTextContent('"slashCommand"'))
    await userEvent.click(screen.getByRole("button", { name: "send" }))

    const dispatched = await waitFor(async () => {
      const rows = await db.events
        .where("[workspaceId+streamId+eventType]")
        .equals([workspaceId, streamId, "command_dispatched"])
        .toArray()
      expect(rows).toHaveLength(1)
      return rows[0]
    })
    await waitFor(() => expect(screen.getByTestId("editor-json")).not.toHaveTextContent('"slashCommand"'))

    await userEvent.click(screen.getByRole("button", { name: "type" }))
    await waitFor(async () => expect(await bodyOf(hostScope)).toContain("typed here"))

    await db.events.put({
      id: `${dispatched.id}:failed`,
      workspaceId,
      streamId,
      sequence: "1001",
      _sequenceNum: sequenceToNum("1001"),
      eventType: "command_failed",
      payload: { commandId: dispatched.id, error: "no runtime" },
      actorId: dispatched.actorId,
      actorType: dispatched.actorType,
      createdAt: new Date().toISOString(),
      _status: "failed",
      _cachedAt: Date.now(),
    })

    await waitFor(() => expect(screen.getByTestId("editor-json")).toHaveTextContent('"slashCommand"'), {
      timeout: 7000,
    })
    const stashed = await db.drafts.filter((row) => row.stashedAt != null).toArray()
    expect(stashed.map((row) => docText(row.contentJson))).toContain("typed here")
  }, 15_000)

  it("edits the targeted board draft, not the stream's own — and a keystroke lands there", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)

    mount()

    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("board body"))

    await userEvent.click(screen.getByRole("button", { name: "type" }))
    await waitFor(async () => expect(await bodyOf(boardScope)).toBe("typed here"))
    expect(await bodyOf(hostScope)).toBe("stream body")
  })

  it("re-files the current composer content across conversations with one stable draft", async () => {
    await seedDrafts()
    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("stream body"))
    const stableDraftId = (await db.composerLoaded.get([workspaceId, hostScope]))?.draftId

    await userEvent.click(screen.getByRole("button", { name: "type" }))
    await waitFor(async () => expect(await bodyOf(hostScope)).toBe("typed here"))
    await act(async () => registeredConversationReplyHandler?.({ conversationId: "conv_1" }))
    await waitFor(async () => {
      expect((await db.composerTarget.get([workspaceId, hostScope]))?.scope).toBe(boardScope)
      expect((await db.composerLoaded.get([workspaceId, boardScope]))?.draftId).toBe(stableDraftId)
    })

    const secondScope = "board:reply:conv_2"
    renderedBodies = []
    await act(async () => registeredConversationReplyHandler?.({ conversationId: "conv_2" }))
    await waitFor(async () => {
      expect((await db.composerTarget.get([workspaceId, hostScope]))?.scope).toBe(secondScope)
      expect((await db.composerLoaded.get([workspaceId, secondScope]))?.draftId).toBe(stableDraftId)
    })

    expect(await db.drafts.get(stableDraftId!)).toMatchObject({
      id: stableDraftId,
      scope: secondScope,
      contentJson: makeDoc("typed here"),
    })
    expect(screen.getByTestId("editor-body")).toHaveTextContent("typed here")
    expect(renderedBodies).not.toContain("")
  })

  it("survives a reload — a fresh mount reads the stored target", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)

    const first = mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("board body"))
    first.unmount()

    // Same durable state, brand new component tree — the arm is not session state.
    resetDraftStoreCache()
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("board body"))
    expect(screen.getByTestId("conversation-reply-strip")).toHaveTextContent("Replying in Pizza plans")
  })

  it("removes conversation filing without changing the live draft identity or payload", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)

    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("board body"))
    const stableDraftId = (await db.composerLoaded.get([workspaceId, boardScope]))?.draftId
    expect(stableDraftId).toBeDefined()

    await userEvent.click(screen.getByRole("button", { name: "type" }))
    await waitFor(async () => expect(await bodyOf(boardScope)).toBe("typed here"))
    renderedBodies = []
    await userEvent.click(screen.getByRole("button", { name: /cancel reply in conversation/i }))

    await waitFor(async () => expect(await db.composerTarget.get([workspaceId, hostScope])).toBeUndefined())
    await waitFor(() => expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument())
    expect(screen.getByTestId("editor-body")).toHaveTextContent("typed here")
    expect(renderedBodies).not.toContain("")
    expect((await db.composerLoaded.get([workspaceId, hostScope]))?.draftId).toBe(stableDraftId)
    expect(await db.drafts.get(stableDraftId!)).toMatchObject({
      id: stableDraftId,
      scope: hostScope,
      contentJson: makeDoc("typed here"),
    })
    // The stream draft that was loaded before arming remains as a pile sibling.
    expect(await bodyOf(hostScope)).toBe("stream body|typed here")
    expect(await bodyOf(boardScope)).toBe("")
  })

  it("keeps a deliberately cleared composer empty while removing its filing", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)
    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("board body"))
    const stableDraftId = (await db.composerLoaded.get([workspaceId, boardScope]))?.draftId

    await userEvent.click(screen.getByRole("button", { name: "clear" }))
    renderedBodies = []
    await userEvent.click(screen.getByRole("button", { name: /cancel reply in conversation/i }))

    await waitFor(async () => expect(await db.composerTarget.get([workspaceId, hostScope])).toBeUndefined())
    expect(screen.getByTestId("editor-body").textContent).toBe("")
    expect(renderedBodies).not.toContain("stream body")
    expect((await db.composerLoaded.get([workspaceId, hostScope]))?.draftId).toBe(stableDraftId)
    expect(await db.drafts.get(stableDraftId!)).toMatchObject({
      id: stableDraftId,
      scope: hostScope,
      contentJson: { type: "doc", content: [{ type: "paragraph" }] },
    })
  })

  it("falls back to the stream scope when the target's conversation is gone", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)
    notFound = true

    mount()

    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("stream body"))
    expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument()
    await waitFor(async () => expect(await db.composerTarget.get([workspaceId, hostScope])).toBeUndefined())
    expect(await bodyOf(boardScope)).toBe("board body")
  })

  it("falls back to the stream scope on an encrypted stream, so the plaintext purge can't see a board scope", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)
    e2eEnabled = true

    mount()

    // Positive sync point first: the stored row exists and the component has had
    // its liveQuery emission flushed. Without this the assertions below would run
    // before the target was ever observed and would pass with the carve-out gone.
    await waitFor(async () => expect(await db.composerTarget.get([workspaceId, hostScope])).toBeDefined())
    await settle()

    expect(screen.getByTestId("editor-body")).not.toHaveTextContent("board body")
    expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument()
    expect(await bodyOf(boardScope)).toBe("board body")
    // The target survives — the carve-out declines to apply it, it does not
    // delete it, so unlocking or leaving the encrypted stream restores the arm.
    expect(await db.composerTarget.get([workspaceId, hostScope])).toBeDefined()
  })

  it("does not route a restored arm — a page load must not open the panel or focus", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)
    // Someone continued the conversation in a thread overnight.
    lastActiveStreamId = "stream_thread"

    mount()

    await waitFor(() => expect(screen.getByTestId("conversation-reply-strip")).toBeInTheDocument())
    await settle()
    expect(openPanelSpy).not.toHaveBeenCalled()
    // Still armed and still editing the board draft — the strip is the whole
    // effect of a restored arm.
    expect(screen.getByTestId("editor-body")).toHaveTextContent("board body")
    expect(await db.composerTarget.get([workspaceId, hostScope])).toBeDefined()
  })

  it("does not re-route a gesture arm after navigating away and back", async () => {
    await seedDrafts()
    // Same-stream at arm time, so the gesture takes the focus branch and stays
    // armed rather than redirecting and disarming.
    lastActiveStreamId = streamId

    const view = mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("stream body"))
    await act(async () => {
      registeredConversationReplyHandler?.({ conversationId: "conv_1" })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await waitFor(() => expect(screen.getByTestId("conversation-reply-strip")).toBeInTheDocument())

    // The conversation moves into a thread while the user is elsewhere.
    lastActiveStreamId = "stream_thread"
    rerenderAtStream(view, "stream_other")
    await settle()
    rerenderAtStream(view, streamId)
    await waitFor(() => expect(screen.getByTestId("conversation-reply-strip")).toBeInTheDocument())
    await settle()

    // Coming back is a navigation, not a gesture: the arm shows and does nothing.
    expect(openPanelSpy).not.toHaveBeenCalled()
    expect(await db.composerTarget.get([workspaceId, hostScope])).toBeDefined()
  })

  // Every path that drops the target goes through the one disarm, which clears
  // the gesture latch with it. A latch left behind by an arm that never routed
  // (its board post was still loading) makes the NEXT arm read as a fresh
  // gesture: it redirects to the panel and wipes the target that arm just set.
  it("clears the gesture latch when an unresolvable target is dropped, so the next arm is not misread", async () => {
    await seedDrafts()
    // The board post never arrives, so the gesture arms and the routing effect
    // bails before consuming the latch.
    loadFailed = true

    const view = mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("stream body"))
    await act(async () => {
      registeredConversationReplyHandler?.({ conversationId: "conv_1" })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await waitFor(async () => expect(await db.composerTarget.get([workspaceId, hostScope])).toBeDefined())
    expect(openPanelSpy).not.toHaveBeenCalled()

    // The conversation turns out to be gone: the target is dropped.
    loadFailed = false
    notFound = true
    // `MessageInput` is memoized, so a re-render needs a prop change: navigate
    // away and back, exactly as the app does (same component, refs intact).
    rerenderAtStream(view, "stream_other")
    await settle()
    rerenderAtStream(view, streamId)
    await waitFor(async () => expect(await db.composerTarget.get([workspaceId, hostScope])).toBeUndefined())

    // A later arm for the same conversation that is NOT a gesture — a restore
    // adopting the row, or a page load. It must show the strip and nothing else.
    notFound = false
    lastActiveStreamId = "stream_thread"
    await act(async () => {
      await setComposerTarget(workspaceId, hostScope, boardScope)
    })
    rerenderAtStream(view, "stream_other")
    await settle()
    rerenderAtStream(view, streamId)
    await waitFor(() => expect(screen.getByTestId("conversation-reply-strip")).toBeInTheDocument())
    await settle()

    expect(openPanelSpy).not.toHaveBeenCalled()
    expect(await db.composerTarget.get([workspaceId, hostScope])).toBeDefined()
  })

  it("still routes an arm made by the gesture when the conversation lives in a thread", async () => {
    await seedDrafts()
    lastActiveStreamId = "stream_thread"

    mount()
    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("stream body"))

    await act(async () => {
      registeredConversationReplyHandler?.({ conversationId: "conv_1" })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    await waitFor(() => expect(openPanelSpy).toHaveBeenCalled())
    await waitFor(async () => expect(await db.composerLoaded.get([workspaceId, boardScope])).toBeUndefined())
  })

  it("holds the arm when the board-post fetch fails for anything but a 404", async () => {
    await seedDrafts()
    await setComposerTarget(workspaceId, hostScope, boardScope)
    loadFailed = true

    mount()

    await waitFor(() => expect(screen.getByTestId("conversation-reply-strip")).toBeInTheDocument())
    await settle()
    // The target, the strip and the composer's scope all survive a 502.
    expect(await db.composerTarget.get([workspaceId, hostScope])).toBeDefined()
    expect(screen.getByTestId("editor-body")).toHaveTextContent("board body")
    expect(await bodyOf(boardScope)).toBe("board body")
  })

  it("disarms and restores when a ?stash= deep link names one of this stream's own rows", async () => {
    // A stashed row at the host's own scope: written, then detached.
    await upsertLoadedDraft(workspaceId, hostScope, { contentJson: makeDoc("stashed stream body"), attachments: [] })
    const stashedId = await stashLoadedDraft(workspaceId, hostScope)
    await upsertLoadedDraft(workspaceId, boardScope, { contentJson: makeDoc("board body"), attachments: [] })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
    await setComposerTarget(workspaceId, hostScope, boardScope)

    mount([`/?stash=${stashedId}`])

    await waitFor(() => expect(screen.getByTestId("editor-body")).toHaveTextContent("stashed stream body"))
    // The deep link is an explicit "work on this one": the arm yields to it.
    expect(await db.composerTarget.get([workspaceId, hostScope])).toBeUndefined()
    expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId("search-params")).toHaveTextContent(""))
    // The board draft stays where it was written (the × semantics).
    expect(await bodyOf(boardScope)).toBe("board body")
  })
})

describe("a file picked while the previous message is sending", () => {
  const sendMessage = vi.fn()
  const reservation = (input: { filename: string; mimeType: string; sizeBytes: number }) => ({
    attachment: {
      id: `attach_${input.filename.split(".")[0]}`,
      filename: input.filename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
    } as never,
    upload: { method: "POST" as const, url: "/x", field: "file" as const },
  })

  beforeEach(async () => {
    resetUploadManager()
    await db.uploadJobs.clear()
    // The real attachment hook, over a reservation that answers at once and
    // bytes that never finish (send binds reserved ids while they stream).
    vi.mocked(useAttachmentsModule.useAttachments).mockRestore()
    vi.spyOn(attachmentsApi, "reserve").mockImplementation(async (_ws, input) => reservation(input))
    vi.spyOn(xhrTransport, "xhrUpload").mockImplementation(() => new Promise(() => {}))
    sendMessage.mockReset()
    vi.spyOn(hooksModule, "useStreamOrDraft").mockImplementation(
      () =>
        ({
          stream: { id: streamId, e2eEnabled: false, rootStreamId: streamId },
          sendMessage,
        }) as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>
    )
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })
  })

  const chips = () => screen.queryAllByRole("listitem").map((chip) => chip.textContent)
  const sentAttachmentIds = (call: number) => sendMessage.mock.calls[call]?.[0].attachmentIds

  it("keeps a file picked after the send's cleanup read the composer", async () => {
    let finishFirstSend!: (value: object) => void
    sendMessage.mockReturnValueOnce(new Promise((resolve) => (finishFirstSend = resolve))).mockResolvedValue({})
    mount()
    await settle()
    await userEvent.upload(screen.getByLabelText("attach"), new File(["a"], "first.csv", { type: "text/csv" }))
    await waitFor(async () => {
      const rows = await db.drafts.where("scope").equals(hostScope).toArray()
      expect(rows.map((row) => row.attachments?.map((attachment) => attachment.id))).toEqual([["attach_first"]])
    })
    await userEvent.click(screen.getByRole("button", { name: "send" }))

    // The send settles and its cleanup runs to the end before React renders the
    // cleared draft pointer — the window a real browser leaves open for a pick.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false
    try {
      finishFirstSend({})
      await lastSubmit
      fireEvent.change(screen.getByLabelText("attach"), {
        target: { files: [new File(["b"], "second.png", { type: "image/png" })] },
      })
      await new Promise((resolve) => setTimeout(resolve, 100))
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
    }

    expect(chips()).toEqual(["second.png"])
    await userEvent.click(screen.getByRole("button", { name: "send" }))
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2))
    expect([sentAttachmentIds(0), sentAttachmentIds(1)]).toEqual([["attach_first"], ["attach_second"]])
  })

  it("keeps a file picked while two sends overlap, and never brings back a file one of them sent", async () => {
    let finishFirstSend!: (value: object) => void
    sendMessage.mockReturnValueOnce(new Promise((resolve) => (finishFirstSend = resolve))).mockResolvedValue({})
    let reserveThird!: () => void
    vi.spyOn(attachmentsApi, "reserve").mockImplementation(async (_ws, input) => {
      if (input.filename === "third.png") await new Promise<void>((resolve) => (reserveThird = resolve))
      return reservation(input)
    })
    const writesOfSentFile: string[] = []
    let watchSentFile = false
    const recordWrite = (row: { id?: string; attachments?: Array<{ id: string }> }) => {
      if (watchSentFile && row.attachments?.some((attachment) => attachment.id === "attach_second")) {
        writesOfSentFile.push(row.id ?? "?")
      }
    }
    const onCreating = (_key: unknown, row: CachedDraft) => recordWrite(row)
    const onUpdating = (changes: Partial<CachedDraft>, _key: unknown, row: CachedDraft) =>
      recordWrite({ ...row, ...changes })
    db.drafts.hook("creating", onCreating)
    db.drafts.hook("updating", onUpdating)
    try {
      mount()
      await settle()
      // The first message, text only, is still sending...
      await userEvent.click(screen.getByRole("button", { name: "type" }))
      await userEvent.click(screen.getByRole("button", { name: "send" }))
      // ...when a file is picked and goes out with the next message.
      await userEvent.upload(screen.getByLabelText("attach"), new File(["b"], "second.csv", { type: "text/csv" }))
      await waitFor(() => expect(chips()).toEqual(["second.csv"]))
      await userEvent.click(screen.getByRole("button", { name: "type" }))
      await userEvent.click(screen.getByRole("button", { name: "send" }))
      const secondSubmit = lastSubmit
      watchSentFile = true
      // A sync sweep holds the rendered draft pointer while both sends land, as
      // socket events for the sent messages do in a busy tab.
      beginApplyWindow()
      try {
        // A third file is picked while both sends are in flight.
        await userEvent.upload(screen.getByLabelText("attach"), new File(["c"], "third.png", { type: "image/png" }))
        await act(async () => {
          finishFirstSend({})
          await secondSubmit
        })
        await settle()
      } finally {
        await act(async () => endApplyWindow())
      }
      await settle()
      expect(chips()).toEqual(["third.png"])

      await act(async () => reserveThird())
      await waitFor(async () => {
        const rows = await db.drafts.where("scope").equals(hostScope).toArray()
        expect(rows.flatMap((row) => row.attachments?.map((attachment) => attachment.id) ?? [])).toEqual([
          "attach_third",
        ])
      })
      await userEvent.click(screen.getByRole("button", { name: "type" }))
      await userEvent.click(screen.getByRole("button", { name: "send" }))
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(3))
      await settle()

      expect({
        sent: [0, 1, 2].map(sentAttachmentIds),
        chips: chips(),
        writesOfSentFile,
      }).toEqual({
        sent: [undefined, ["attach_second"], ["attach_third"]],
        chips: [],
        writesOfSentFile: [],
      })
    } finally {
      db.drafts.hook("creating").unsubscribe(onCreating)
      db.drafts.hook("updating").unsubscribe(onUpdating)
    }
  })

  it("drops held files when the draft is removed elsewhere", async () => {
    mount()
    await settle()
    await userEvent.upload(screen.getByLabelText("attach"), new File(["a"], "first.csv", { type: "text/csv" }))
    await waitFor(async () => expect(await db.drafts.where("scope").equals(hostScope).count()).toBe(1))
    expect(chips()).toEqual(["first.csv"])

    // Not this composer's send: another device resolved or discarded the draft.
    await act(async () => {
      await draftMessageModule.clearLoadedDraft(workspaceId, hostScope)
    })

    await waitFor(() => expect(screen.queryAllByRole("listitem")).toEqual([]))
  })
})

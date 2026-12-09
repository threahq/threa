import { describe, it, expect, vi, beforeEach } from "vitest"
import type { ReactNode } from "react"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Router } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
import { useState } from "react"
import * as contextsModule from "@/contexts"
import { PendingMessagesProvider } from "@/contexts"
import * as hooksModule from "@/hooks"
import * as referenceAudienceModule from "@/hooks/use-reference-audience"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as authModule from "@/auth"
import * as quoteReplyModule from "./quote-reply-context"
import type { QuoteReplyData } from "./quote-reply-context"
import * as conversationReplyModule from "./conversation-reply-context"
import * as useConversationsModule from "@/hooks/use-conversations"
import {
  consumeConversationReplyOpen,
  resetConversationReplyOpenStoreCache,
} from "@/stores/conversation-reply-open-store"
import { resetSnippetRequestStoreCache } from "@/stores/snippet-request-store"
import * as composerModule from "@/components/composer"
import * as streamContextBagModule from "@/hooks/use-stream-context-bag"
import * as streamCommandsModule from "@/hooks/use-stream-commands"
import * as openAsideModule from "@/hooks/use-open-aside"
import { spyOnExport } from "@/test"
import { ComposeSlotsProvider } from "@/components/panes"
import { NO_PANELS } from "@/lib/panel-tabs"
import * as streamStoreModule from "@/stores/stream-store"
import { toast } from "sonner"
import { ApiError } from "@/api"
import { MessageInput, materializePendingAttachmentReferences } from "./message-input"
// eslint-disable-next-line no-restricted-imports -- clears the durable composer-target rows the composer reads
import { db } from "@/db"
import { ENQUEUE_COMMAND, ShareErrorCodes, type JSONContent } from "@threahq/types"

const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }
const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : undefined }],
})
const makeAttachmentDoc = (): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "attachmentReference",
          attrs: {
            id: "attach_1",
            filename: "pasted-image-1.png",
            mimeType: "image/png",
            sizeBytes: 1234,
            status: "uploaded",
            imageIndex: 1,
            error: null,
          },
        },
        { type: "text", text: " Check out this image:" },
      ],
    },
  ],
})

// Navigation capture: the component calls `useNavigate()` from
// `react-router-dom`, whose ESM namespace is frozen and therefore not
// spyable. Instead we render a bare `<Router>` with a custom `navigator`
// implementation that records all push/replace calls into `mockNavigate`
// using the same shape production code passes (`path, { replace }`).
const mockNavigate = vi.fn()

let mockMessageSendMode: "enter" | "cmdEnter" = "enter"

const mockSendMessage = vi.fn()
const mockOpenPanel = vi.fn()
const mockClearDraft = vi.fn()
const mockResolveDraft = vi.fn()
const mockClearAttachments = vi.fn()
const mockReleaseAttachments = vi.fn()
const mockSetContent = vi.fn()
const mockSetIsSending = vi.fn()
const mockHandleContentChange = vi.fn()
const mockHandleRemoveAttachment = vi.fn()
const mockHandleFileSelect = vi.fn()
const mockComposerFocus = vi.fn()
const mockComposerFocusAfterQuoteReply = vi.fn()
const mockOpenSnippetEditor = vi.fn()
let mockSubmitContentOverride: JSONContent | undefined
let registeredQuoteReplyHandler: ((data: QuoteReplyData) => void) | null = null
let registeredConversationReplyHandler: ((data: { conversationId: string }) => void) | null = null
const mockScheduleMutateAsync = vi.fn()
// Captured from the mocked ScheduledMessagesPicker so a test can drive the
// schedule flow (which lands on `handleSchedule`) without the real picker UI.

// Composer state that tests can modify
let mockComposerState = {
  content: EMPTY_DOC as JSONContent,
  pendingAttachments: [] as Array<{
    id: string
    filename: string
    mimeType: string
    sizeBytes: number
    status: "uploading" | "uploaded" | "error"
    error?: string
  }>,
  uploadedIds: [] as string[],
  isUploading: false,
  hasFailed: false,
  canSend: false,
  isSendable: false,
  isSending: false,
  isLoaded: true,
}

beforeEach(async () => {
  await db.composerTarget.clear()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  mockSendMessage.mockReset()
  mockSendMessage.mockResolvedValue({})
  mockSetContent.mockReset()
  mockSetContent.mockImplementation((content: JSONContent) => (mockComposerState.content = content))
  mockSetIsSending.mockReset()
  mockScheduleMutateAsync.mockReset()
  mockScheduleMutateAsync.mockResolvedValue({})
  mockReleaseAttachments.mockReset()
  mockOpenPanel.mockReset()
  vi.spyOn(toast, "info").mockImplementation(() => "toast-id")
  resetConversationReplyOpenStoreCache()
  resetSnippetRequestStoreCache()
  mockNavigate.mockReset()
  mockMessageSendMode = "enter"
  mockComposerState = {
    content: EMPTY_DOC,
    pendingAttachments: [],
    uploadedIds: [],
    isUploading: false,
    hasFailed: false,
    canSend: false,
    isSendable: false,
    isSending: false,
    isLoaded: true,
  }
  mockSubmitContentOverride = undefined
  registeredQuoteReplyHandler = null
  registeredConversationReplyHandler = null
  mockComposerFocus.mockReset()
  mockComposerFocusAfterQuoteReply.mockReset()
  mockOpenSnippetEditor.mockReset()

  vi.spyOn(contextsModule, "usePreferences").mockImplementation(
    () =>
      ({ preferences: { messageSendMode: mockMessageSendMode } }) as ReturnType<typeof contextsModule.usePreferences>
  )
  vi.spyOn(contextsModule, "useSocketStatus").mockReturnValue(
    "connected" as ReturnType<typeof contextsModule.useSocketStatus>
  )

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
  // The effective command list the composer dispatches against (bootstrap cache
  // or a stream-scoped fetch) — empty unless a test declares commands.
  spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => []) as never)
  // useMentionStreamContext composes useStreamBootstrap + useUser + workspace
  // user role lookups; tests only care that the editor receives *some* context,
  // so stub to undefined which falls through to "no broadcast filter applied".
  vi.spyOn(hooksModule, "useMentionStreamContext").mockReturnValue(
    undefined as unknown as ReturnType<typeof hooksModule.useMentionStreamContext>
  )

  vi.spyOn(quoteReplyModule, "useQuoteReply").mockReturnValue({
    triggerQuoteReply: vi.fn(),
    registerHandler: (handler: (data: QuoteReplyData) => void) => {
      registeredQuoteReplyHandler = handler
      return () => {
        if (registeredQuoteReplyHandler === handler) {
          registeredQuoteReplyHandler = null
        }
      }
    },
  } as unknown as ReturnType<typeof quoteReplyModule.useQuoteReply>)

  vi.spyOn(conversationReplyModule, "useConversationReply").mockReturnValue({
    triggerReplyInConversation: vi.fn(),
    registerHandler: (handler: (data: { conversationId: string }) => void) => {
      registeredConversationReplyHandler = handler
      return () => {
        if (registeredConversationReplyHandler === handler) {
          registeredConversationReplyHandler = null
        }
      }
    },
  } as unknown as ReturnType<typeof conversationReplyModule.useConversationReply>)
  // The armed-reply strip resolves its topic label via the board-post hook,
  // which needs the services context + query client; stub it with a fixed topic.
  // `recentMessages`/`conversation.streamId` default the conversation's last-active
  // stream to the rendered stream ("stream_456"), so the inline strip stays put —
  // the thread-follow redirect only fires when they point elsewhere (own test).
  vi.spyOn(useConversationsModule, "useConversationBoardPost").mockImplementation(
    (_workspaceId: string, conversationId: string | null) =>
      ({
        post: conversationId
          ? {
              conversation: { id: conversationId, streamId: "stream_456", topicSummary: "Pizza plans" },
              recentMessages: [],
            }
          : null,
        isLoading: false,
        notFound: false,
        refetch: vi.fn(),
      }) as unknown as ReturnType<typeof useConversationsModule.useConversationBoardPost>
  )

  vi.spyOn(contextsModule, "usePanel").mockReturnValue({
    openPanel: mockOpenPanel,
    layout: NO_PANELS,
    hasTabs: true,
    getFocusedPanelUrl: (panelId: string) => `/?panel=${panelId}**`,
    getPanelUrl: (panelId: string) => `/?panel=${panelId}`,
    closeTab: vi.fn(),
    setCurrentPane: vi.fn(),
  } as unknown as ReturnType<typeof contextsModule.usePanel>)
  vi.spyOn(contextsModule, "usePaneFocusLanding").mockReturnValue({ current: 0 })

  vi.spyOn(hooksModule, "useStreamOrDraft").mockReturnValue({
    sendMessage: mockSendMessage,
  } as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>)
  // `useStreamContextBag` calls `useQuery` which the wrapper doesn't provide
  // a client for. Stub to an empty bag so the strip renders nothing — the
  // strip's own behavior is covered by its dedicated tests.
  vi.spyOn(streamContextBagModule, "useStreamContextBag").mockReturnValue({
    data: { bag: null, refs: [] },
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof streamContextBagModule.useStreamContextBag>)
  // Real key shape: the durable composer target is keyed by the HOST scope, so a
  // constant here would make two different streams share one arm.
  vi.spyOn(hooksModule, "getDraftMessageKey").mockImplementation((location) =>
    location.type === "stream" ? `stream:${location.streamId}` : `thread:${location.anchorId}`
  )
  vi.spyOn(hooksModule, "useDraftComposer").mockImplementation(
    () =>
      ({
        get content() {
          return mockComposerState.content
        },
        setContent: mockSetContent,
        handleContentChange: mockHandleContentChange,
        pendingAttachments: mockComposerState.pendingAttachments,
        getPendingAttachmentsSnapshot: () => mockComposerState.pendingAttachments,
        uploadedIds: mockComposerState.uploadedIds,
        isUploading: mockComposerState.isUploading,
        hasFailed: mockComposerState.hasFailed,
        fileInputRef: { current: null },
        handleFileSelect: mockHandleFileSelect,
        handleRemoveAttachment: mockHandleRemoveAttachment,
        canSend: mockComposerState.canSend,
        isSendable: mockComposerState.isSendable,
        isSending: mockComposerState.isSending,
        setIsSending: mockSetIsSending,
        clearDraft: mockClearDraft,
        resolveDraft: mockResolveDraft,
        clearAttachments: mockClearAttachments,
        releaseAttachments: mockReleaseAttachments,
        // On the real state; the disarm path flushes before releasing the draft
        // it stops hosting, and a stub missing this surfaces as an unhandled
        // rejection rather than a readable failure.
        flushDraft: vi.fn().mockResolvedValue(undefined),
        markNeedsRehydrate: vi.fn(),
        isLoaded: mockComposerState.isLoaded,
      }) as unknown as ReturnType<typeof hooksModule.useDraftComposer>
  )
  vi.spyOn(hooksModule, "useComposerHeightPublish").mockImplementation(
    () => undefined as unknown as ReturnType<typeof hooksModule.useComposerHeightPublish>
  )
  // Same wrapper gap: `/aside` in the composer creates a stream through the
  // stream service. Stub the opener; the aside entry points are covered by
  // `use-composer-command-send` and the desktop browser spec.
  spyOnExport(openAsideModule, "useOpenAside").mockReturnValue((async () => {}) as never)
  // Same wrapper gap: the send-warning lookup calls the message service.
  spyOnExport(referenceAudienceModule, "useReferenceAudience").mockReturnValue(() => ({
    sendWarning: null,
    audienceByStreamId: new Map(),
    awaitSendWarning: null,
    sentReferenceKeys: new Set<string>(),
  }))
  // The composer's schedule-send entry needs the scheduled service via
  // ServicesProvider; tests run without that wrapper, so stub the hook to a
  // no-op mutation. The schedule path itself is exercised by the page tests.
  vi.spyOn(hooksModule, "useScheduleMessage").mockReturnValue({
    mutateAsync: mockScheduleMutateAsync,
    mutate: vi.fn(),
    isPending: false,
  } as unknown as ReturnType<typeof hooksModule.useScheduleMessage>)
  vi.spyOn(composerModule, "ScheduledMessagesPicker").mockImplementation((() => (
    <div data-testid="scheduled-messages-picker" />
  )) as unknown as typeof composerModule.ScheduledMessagesPicker)
  // Stash previews decrypt via the shared cache, which reads auth/session; these
  // tests render without an AuthProvider, so stub the batch hook to an empty map.
  vi.spyOn(hooksModule, "useDecryptedDraftPreviews").mockReturnValue(new Map())

  vi.spyOn(composerModule, "FloatingComposerShell").mockImplementation((({
    children,
    hidden,
  }: {
    children: ReactNode
    hidden?: boolean
  }) => (hidden ? null : <div>{children}</div>)) as unknown as typeof composerModule.FloatingComposerShell)
  vi.spyOn(composerModule, "MessageComposer").mockImplementation((({
    onSubmit,
    canSubmit,
    isSubmitting,
    hasFailed,
    pendingAttachments,
    composerRef,
    scheduledMessagesTrigger,
    stashedDrafts,
    expandHref,
    sideHref,
  }: {
    content: JSONContent
    onContentChange: (v: JSONContent) => void
    onSubmit: (content?: JSONContent) => void
    canSubmit: boolean
    isSubmitting: boolean
    hasFailed: boolean
    pendingAttachments: Array<{ id: string; filename: string; sizeBytes: number; status: string }>
    composerRef?: {
      current: { focus: () => void; focusAfterQuoteReply: () => void; openSnippetEditor: () => void } | null
    }
    scheduledMessagesTrigger?: ReactNode
    stashedDrafts?: unknown
    expandHref?: string
    sideHref?: string
  }) => {
    if (composerRef) {
      composerRef.current = {
        focus: mockComposerFocus,
        focusAfterQuoteReply: mockComposerFocusAfterQuoteReply,
        openSnippetEditor: mockOpenSnippetEditor,
      }
    }

    return (
      <div
        data-testid="message-composer"
        data-stash={stashedDrafts ? "yes" : "no"}
        data-expand={expandHref ?? "no"}
        data-side={sideHref ?? "no"}
      >
        <textarea data-testid="rich-editor" />
        {pendingAttachments.map((a) => (
          <div key={a.id}>
            <span>{a.filename}</span>
            <span>{a.sizeBytes >= 1024 ? `${(a.sizeBytes / 1024).toFixed(1)} KB` : `${a.sizeBytes} B`}</span>
            {a.status === "error" && <span>Failed</span>}
          </div>
        ))}
        <button onClick={() => onSubmit(mockSubmitContentOverride)} disabled={!canSubmit || hasFailed}>
          {isSubmitting ? "Sending..." : "Send"}
        </button>
        {scheduledMessagesTrigger}
      </div>
    )
  }) as unknown as typeof composerModule.MessageComposer)
})

function toPathString(to: { pathname: string; search?: string; hash?: string }): string {
  return `${to.pathname}${to.search ?? ""}${to.hash ?? ""}`
}

function Wrapper({ children }: { children: React.ReactNode }) {
  // Bare <Router> lets us inject a custom `navigator` that records every
  // push/replace as `mockNavigate(path, { replace })`. This reproduces the
  // shape production code passes to `useNavigate()` without needing to spy
  // on the frozen `react-router-dom` ESM namespace.
  const [location] = useState(() => ({
    pathname: "/",
    search: "",
    hash: "",
    state: null,
    key: "default",
  }))
  const navigator = {
    createHref: (to: unknown) => (typeof to === "string" ? to : JSON.stringify(to)),
    encodeLocation: (to: unknown) => {
      if (typeof to === "string") return { pathname: to, search: "", hash: "" }
      return to as { pathname: string; search: string; hash: string }
    },
    push: (to: unknown) => {
      const path =
        typeof to === "string" ? to : toPathString(to as { pathname: string; search?: string; hash?: string })
      mockNavigate(path, undefined)
    },
    replace: (to: unknown) => {
      const path =
        typeof to === "string" ? to : toPathString(to as { pathname: string; search?: string; hash?: string })
      mockNavigate(path, { replace: true })
    },
    go: () => {},
    listen: () => () => {},
    block: () => () => {},
  }
  return (
    <QueryClientProvider client={queryClient}>
      <PendingMessagesProvider>
        <Router
          location={location}
          navigator={navigator as unknown as Parameters<typeof Router>[0]["navigator"]}
          navigationType={"POP" as Parameters<typeof Router>[0]["navigationType"]}
        >
          <ComposeSlotsProvider>{children}</ComposeSlotsProvider>
        </Router>
      </PendingMessagesProvider>
    </QueryClientProvider>
  )
}

/**
 * Mechanism C's gesture. Arming is now a durable IDB write the composer observes
 * through a liveQuery, so the strip appears a tick later, not synchronously.
 */
async function arm(conversationId: string) {
  await act(async () => {
    registeredConversationReplyHandler?.({ conversationId })
  })
  // Settle on the composer having OBSERVED the write: either it armed inline
  // (strip) or the arm resolved thread-live and handed off to the panel.
  await waitFor(() => {
    const observed = screen.queryByTestId("conversation-reply-strip") !== null || mockOpenPanel.mock.calls.length > 0
    expect(observed).toBe(true)
  })
}

function render$(ui: React.ReactElement) {
  return render(<Wrapper>{ui}</Wrapper>)
}

describe("MessageInput", () => {
  const workspaceId = "ws_123"
  const streamId = "stream_456"

  describe("rendering", () => {
    it("asks the audience endpoint only once the stream is known to be plaintext", () => {
      const audience = vi.fn(() => ({ sendWarning: null, audienceByStreamId: new Map(), awaitSendWarning: null }))
      spyOnExport(referenceAudienceModule, "useReferenceAudience").mockReturnValue(audience as never)
      const targetFor = (stream: object | undefined) => {
        vi.spyOn(hooksModule, "useStreamOrDraft").mockReturnValue({
          stream,
          sendMessage: mockSendMessage,
        } as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>)
        audience.mockClear()
        const { unmount } = render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
        unmount()
        return (audience.mock.calls.at(-1) as unknown as [{ target: unknown }])[0].target
      }

      expect({
        unresolved: targetFor(undefined),
        e2e: targetFor({ id: streamId, e2eEnabled: true }),
        plaintext: targetFor({ id: streamId, e2eEnabled: false }),
      }).toEqual({ unresolved: null, e2e: null, plaintext: { streamId } })
    })

    it("keeps schedule, the stash pile and expand off an aside's composer, on for a channel's", () => {
      const store = spyOnExport(streamStoreModule, "useStreamFromStore")
      store.mockReturnValue((() => ({ id: streamId, type: "aside" })) as never)
      const { unmount } = render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      const aside = screen.getByTestId("message-composer")
      expect({
        schedule: screen.queryByTestId("scheduled-messages-picker") !== null,
        stash: aside.getAttribute("data-stash"),
        expand: aside.getAttribute("data-expand"),
        side: aside.getAttribute("data-side"),
      }).toEqual({ schedule: false, stash: "no", expand: "no", side: "no" })
      unmount()

      store.mockReturnValue((() => ({ id: streamId, type: "channel" })) as never)
      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      const channel = screen.getByTestId("message-composer")
      expect({
        schedule: screen.queryByTestId("scheduled-messages-picker") !== null,
        stash: channel.getAttribute("data-stash"),
        expand: channel.getAttribute("data-expand"),
        side: channel.getAttribute("data-side"),
      }).toEqual({
        schedule: true,
        stash: "yes",
        expand: `/?panel=compose:${streamId}**`,
        side: `/?panel=compose:${streamId}`,
      })
    })
  })

  describe("sending messages", () => {
    it("should call sendMessage when send button is clicked", async () => {
      const helloContent = makeDoc("Hello world")
      mockComposerState.canSend = true
      mockComposerState.content = helloContent

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      await userEvent.click(sendButton)

      expect(mockSendMessage).toHaveBeenCalledWith({
        contentJson: helloContent,
        attachmentIds: undefined,
        attachments: undefined,
      })
    })

    it("should send /enqueue mid-message as an enqueued message without the directive", async () => {
      const content = makeAttachmentDoc()
      content.content![0].content![1].text = " I want option 2 /enqueue and also pizza"
      const sent = makeAttachmentDoc()
      sent.content![0].content![1].text = " I want option 2 and also pizza"
      mockComposerState.canSend = true
      mockComposerState.content = content
      spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => [
        { name: ENQUEUE_COMMAND, description: "Enqueue", kind: "bot-runtime", scope: "stream" },
      ]) as unknown as never)

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSendMessage).toHaveBeenCalledWith({
        contentJson: sent,
        attachmentIds: ["attach_1"],
        attachments: [
          {
            id: "attach_1",
            filename: "pasted-image-1.png",
            mimeType: "image/png",
            sizeBytes: 1234,
          },
        ],
        enqueue: true,
      })
    })

    it("resolves the sent draft with only its attachments", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeAttachmentDoc()

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      await userEvent.click(sendButton)

      // Send uses the CAS resolve path (not the unconditional discard) so a copy
      // edited on another device survives as a stash entry.
      expect(mockResolveDraft).toHaveBeenCalled()
      expect(mockClearDraft).not.toHaveBeenCalled()
      expect(mockResolveDraft.mock.calls.map(([sent]) => sent.attachmentIds)).toEqual([["attach_1"]])
      expect(mockReleaseAttachments).not.toHaveBeenCalled()
      expect(mockClearAttachments).not.toHaveBeenCalled()
    })

    it("keeps attachments added while the send is pending", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeAttachmentDoc()
      let resolveSend: (value: object) => void = () => {}
      mockSendMessage.mockReturnValue(new Promise((resolve) => (resolveSend = resolve)))

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))
      mockComposerState.pendingAttachments = [
        { id: "attach_2", filename: "new.png", mimeType: "image/png", sizeBytes: 512, status: "uploaded" },
      ]

      await act(async () => resolveSend({}))

      expect(mockResolveDraft.mock.calls.map(([sent]) => sent.attachmentIds)).toEqual([["attach_1"]])
    })

    it("does not restore an already-sent message when draft resolution fails", async () => {
      const sentContent = makeDoc("Hello world")
      mockComposerState.canSend = true
      mockComposerState.content = sentContent
      mockResolveDraft.mockRejectedValueOnce(new Error("IndexedDB unavailable"))

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSendMessage).toHaveBeenCalledWith(expect.objectContaining({ contentJson: sentContent }))
      expect(mockSetContent.mock.calls).toEqual([[EMPTY_DOC]])
      expect(screen.getByText("Message sent, but the draft could not be updated.")).toBeInTheDocument()
    })

    it("should clear the composer the moment send is pressed, before the send resolves", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Hello world")
      let resolveSend: (value: object) => void = () => {}
      mockSendMessage.mockReturnValue(new Promise((resolve) => (resolveSend = resolve)))

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSetContent.mock.calls).toEqual([[EMPTY_DOC]])

      await act(async () => resolveSend({}))
      expect(mockResolveDraft).toHaveBeenCalledWith(expect.objectContaining({ attachmentIds: [] }))
      expect(mockSetContent.mock.calls).toEqual([[EMPTY_DOC]])
    })
  })

  describe("sending while an earlier send is in flight", () => {
    let view: ReturnType<typeof render$>
    const sendButton = () => screen.getByRole("button", { name: /send/i })
    const deferSend = (send = mockSendMessage) => {
      const settle = { resolve: (_value: object) => {}, reject: (_error: Error) => {} }
      send.mockImplementationOnce(() => new Promise((resolve, reject) => Object.assign(settle, { resolve, reject })))
      return settle
    }
    const renderInput = (props: { streamId?: string } = {}) =>
      view.rerender(
        <Wrapper>
          {/* A fresh callback re-renders the memoized input, as a keystroke does in the live composer. */}
          <MessageInput workspaceId={workspaceId} streamId={streamId} onMobileTypingChange={() => {}} {...props} />
        </Wrapper>
      )
    const type = (text: string, { sendable = true } = {}) => {
      mockComposerState.content = makeDoc(text)
      mockComposerState.isSendable = sendable
      mockComposerState.canSend = sendable && !mockComposerState.isSending
      renderInput()
    }
    const submit = async (text: string) => {
      type(text)
      await userEvent.click(sendButton())
    }

    beforeEach(() => {
      vi.spyOn(hooksModule, "useStreamOrDraft").mockReturnValue({
        stream: { id: streamId, isDraft: false },
        sendMessage: mockSendMessage,
      } as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>)
      // The real composer holds `canSend` false while a send is in flight.
      mockSetIsSending.mockImplementation((sending: boolean) => {
        mockComposerState.isSending = sending
        mockComposerState.canSend = !sending && mockComposerState.isSendable
      })
      view = render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
    })

    it("clears each message at once and sends them in the order they were submitted", async () => {
      const first = deferSend()
      await submit("ok")
      await submit("lol")
      await submit("how are you")
      const sentWhileFirstInFlight = mockSendMessage.mock.calls.length

      await act(async () => first.resolve({}))
      await waitFor(() => expect(mockResolveDraft).toHaveBeenCalledTimes(3))

      expect({
        sentWhileFirstInFlight,
        sent: mockSendMessage.mock.calls.map(([input]) => input.contentJson),
        resolved: mockResolveDraft.mock.calls.map(([sent]) => sent.content),
        cleared: mockSetContent.mock.calls,
        sending: mockSetIsSending.mock.calls.at(-1),
      }).toEqual({
        sentWhileFirstInFlight: 1,
        sent: [makeDoc("ok"), makeDoc("lol"), makeDoc("how are you")],
        resolved: [makeDoc("ok"), makeDoc("lol"), makeDoc("how are you")],
        cleared: [[EMPTY_DOC], [EMPTY_DOC], [EMPTY_DOC]],
        sending: [false],
      })
    })

    it("brings a failed send back with every message submitted after it, in order, and sends none of them", async () => {
      const first = deferSend()
      await submit("ok")
      await submit("lol")
      await submit("how are you")
      mockComposerState.content = makeDoc("still typing")

      await act(async () => first.reject(new DOMException("Storage could not keep it", "OwnerLostError")))
      await screen.findByText("Failed to send message. Please try again.")
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect({
        sent: mockSendMessage.mock.calls.length,
        editor: mockSetContent.mock.calls.at(-1),
        sending: mockSetIsSending.mock.calls.at(-1),
      }).toEqual({
        sent: 1,
        editor: [
          {
            type: "doc",
            content: ["ok", "lol", "how are you", "still typing"].flatMap((text) => makeDoc(text).content!),
          },
        ],
        sending: [false],
      })

      await submit("ok lol how are you")
      await waitFor(() => expect(mockSendMessage).toHaveBeenCalledTimes(2))
      expect(mockSendMessage.mock.calls[1][0].contentJson).toEqual(makeDoc("ok lol how are you"))
    })

    it("should take a sent file out of the tray while its send is in flight, and bring it back if the send fails", async () => {
      mockComposerState.pendingAttachments = [
        { id: "attach_sent", filename: "sent.txt", mimeType: "text/plain", sizeBytes: 1024, status: "uploaded" },
      ]
      const first = deferSend()
      await submit("with a file")
      const inTrayWhileSending = screen.queryByText("sent.txt") !== null

      await act(async () => first.reject(new DOMException("Storage could not keep it", "OwnerLostError")))
      await screen.findByText("Failed to send message. Please try again.")

      expect({
        inTrayWhileSending,
        sentWith: mockSendMessage.mock.calls[0][0].attachmentIds,
        inTrayAfterFailure: screen.queryByText("sent.txt") !== null,
      }).toEqual({ inTrayWhileSending: false, sentWith: ["attach_sent"], inTrayAfterFailure: true })
    })
  })

  describe("reply in conversation", () => {
    it("files the send into the armed conversation and clears the strip on success", async () => {
      const helloContent = makeDoc("late pizza take")
      mockComposerState.canSend = true
      mockComposerState.content = helloContent

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await arm("conv_1")

      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSendMessage).toHaveBeenCalledWith({
        contentJson: helloContent,
        attachmentIds: undefined,
        attachments: undefined,
        conversation: { intent: "existing", conversationId: "conv_1" },
      })
      // Disarming is a durable delete now, so the strip clears a tick later.
      await waitFor(() => expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument())
    })

    it("keeps the filing armed when the send fails, so a retry still files", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("doomed")
      mockSendMessage.mockRejectedValue(new Error("stream creation failed"))

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await arm("conv_1")

      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(screen.getByTestId("conversation-reply-strip")).toBeInTheDocument()
    })

    it("hands off to the conversation panel when the conversation is live in a thread (thread-follow)", async () => {
      // The conversation's most-recently-active stream is a thread (`thread_789`),
      // not the rendered channel (`stream_456`) — a flat send here would
      // re-interleave the channel, so the composer redirects to the conversation
      // panel and asks it to open its reply composer instead of arming inline.
      vi.spyOn(useConversationsModule, "useConversationBoardPost").mockImplementation(
        (_workspaceId: string, conversationId: string | null) =>
          ({
            post: conversationId
              ? {
                  conversation: { id: conversationId, streamId, topicSummary: "Pizza plans" },
                  recentMessages: [{ streamId: "thread_789" }],
                }
              : null,
            isLoading: false,
            notFound: false,
            refetch: vi.fn(),
          }) as unknown as ReturnType<typeof useConversationsModule.useConversationBoardPost>
      )

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await arm("conv_1")

      await waitFor(() =>
        expect(mockOpenPanel).toHaveBeenCalledWith(contextsModule.createConversationPanelId("conv_1"))
      )
      // The panel's composer is asked to open, and no inline strip is left behind.
      expect(consumeConversationReplyOpen(workspaceId, "conv_1")).toBe(true)
      await waitFor(() => expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument())
      // The channel composer is never focused — focus would pop the mobile keyboard
      // on the composer we're about to leave for the panel.
      expect(mockComposerFocus).not.toHaveBeenCalled()
    })
  })

  describe("attachment display", () => {
    it("should include attachment IDs when sending", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = EMPTY_DOC
      mockComposerState.uploadedIds = ["attach_123"]
      mockComposerState.pendingAttachments = [
        {
          id: "attach_123",
          filename: "test.txt",
          mimeType: "text/plain",
          sizeBytes: 1024,
          status: "uploaded",
        },
      ]

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      await userEvent.click(sendButton)

      expect(mockSendMessage).toHaveBeenCalledWith({
        contentJson: {
          type: "doc",
          content: [
            { type: "paragraph" },
            {
              type: "paragraph",
              content: [
                {
                  type: "attachmentReference",
                  attrs: {
                    id: "attach_123",
                    filename: "test.txt",
                    mimeType: "text/plain",
                    sizeBytes: 1024,
                    status: "uploaded",
                    imageIndex: null,
                    error: null,
                  },
                },
              ],
            },
          ],
        },
        attachmentIds: ["attach_123"],
        attachments: [{ id: "attach_123", filename: "test.txt", mimeType: "text/plain", sizeBytes: 1024 }],
      })
    })
  })

  describe("attachment reference materialization", () => {
    it("should keep existing numbered image references stable", () => {
      const content: JSONContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "attachmentReference",
                attrs: {
                  id: "attach_123",
                  filename: "pasted-image-1.png",
                  mimeType: "image/png",
                  sizeBytes: 68,
                  status: "uploaded",
                  imageIndex: 3,
                  error: null,
                },
              },
            ],
          },
        ],
      }

      expect(
        materializePendingAttachmentReferences(content, [
          {
            id: "attach_123",
            filename: "pasted-image-1.png",
            mimeType: "image/png",
            sizeBytes: 68,
            status: "uploaded",
          },
        ])
      ).toEqual(content)
    })

    it("excludes still-reserving (temp-id) and failed attachments from the message", () => {
      const materialized = materializePendingAttachmentReferences(EMPTY_DOC, [
        { id: "temp_1", filename: "a.png", mimeType: "image/png", sizeBytes: 1, status: "uploading" as const },
        { id: "attach_err", filename: "b.png", mimeType: "image/png", sizeBytes: 1, status: "error" as const },
      ])
      expect(materialized).toEqual(EMPTY_DOC)
    })

    it("should materialize a reserved attachment as uploaded when it is sent mid-upload", () => {
      const reference = (status: "uploading" | "uploaded"): JSONContent => ({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "attachmentReference",
                attrs: {
                  id: "attach_mid",
                  filename: "report.pdf",
                  mimeType: "application/pdf",
                  sizeBytes: 42,
                  status,
                  imageIndex: null,
                  error: null,
                },
              },
            ],
          },
        ],
      })

      expect(
        materializePendingAttachmentReferences(reference("uploading"), [
          {
            id: "attach_mid",
            filename: "report.pdf",
            mimeType: "application/pdf",
            sizeBytes: 42,
            status: "uploading",
          },
        ])
      ).toEqual(reference("uploaded"))
    })
  })

  describe("error handling", () => {
    it("should show error message when sendMessage fails", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Hello world")
      mockSendMessage.mockRejectedValue(new Error("Network error"))

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      await userEvent.click(sendButton)

      expect(screen.getByText("Failed to create stream. Please try again.")).toBeInTheDocument()
    })

    it("asks to share anyway when the server refuses a new DM's first send for exposing a share", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Look at this")
      mockSendMessage
        .mockRejectedValueOnce(new ApiError(409, ShareErrorCodes.PRIVACY_CONFIRMATION_REQUIRED, "Confirm"))
        .mockResolvedValueOnce({})
      const warning = vi.spyOn(toast, "warning").mockReturnValue("w1")

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      await waitFor(() => expect(warning).toHaveBeenCalled())
      const options = warning.mock.calls[0][1] as { action: { label: string; onClick: () => void } }
      expect({
        action: options.action.label,
        genericError: screen.queryByText("Failed to create stream. Please try again."),
      }).toEqual({ action: "Share anyway", genericError: null })

      act(() => options.action.onClick())

      await waitFor(() => expect(mockSendMessage).toHaveBeenCalledTimes(2))
      expect(mockSendMessage.mock.calls.map(([input]) => input.confirmedPrivacyWarning)).toEqual([undefined, true])
    })

    it("restores a failed send ahead of what was typed while it was in flight", async () => {
      vi.spyOn(hooksModule, "useStreamOrDraft").mockReturnValue({
        stream: { id: streamId, isDraft: false },
        sendMessage: mockSendMessage,
      } as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>)
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Failed")
      mockSendMessage.mockImplementation(async () => {
        mockComposerState.content = makeDoc("Typed meanwhile")
        throw new DOMException("Storage could not keep it", "OwnerLostError")
      })

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSetContent.mock.calls.at(-1)).toEqual([
        { type: "doc", content: [...makeDoc("Failed").content!, ...makeDoc("Typed meanwhile").content!] },
      ])
    })

    it("does not restore a send that failed after the composer moved to another stream", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Keep this in the old stream")
      let fail: (error: Error) => void = () => {}
      mockSendMessage.mockReturnValue(new Promise((_, reject) => (fail = reject)))

      const { rerender } = render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))
      rerender(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId="stream_other" />
        </Wrapper>
      )
      fail(new DOMException("Storage could not keep it", "OwnerLostError"))
      await waitFor(() => expect(mockSetContent.mock.calls).toEqual([[EMPTY_DOC]]))
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(mockSetContent.mock.calls).toEqual([[EMPTY_DOC]])
    })
  })
})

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
import { queueSnippetRequest, resetSnippetRequestStoreCache } from "@/stores/snippet-request-store"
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
import { GUEST_DM_CLOSED_REASON } from "@/lib/guest-dm-policy"
import { DraftPromotionAbortedError } from "@/lib/draft-promotions"
import Dexie from "dexie"
import { MessageInput, materializePendingAttachmentReferences } from "./message-input"
// eslint-disable-next-line no-restricted-imports -- clears the durable composer-target rows the composer reads
import { db } from "@/db"
import { ENQUEUE_COMMAND, ShareErrorCodes, type JSONContent } from "@threahq/types"
import { EMPTY_ENQUEUE_ERROR, SCHEDULED_ENQUEUE_ERROR } from "@/components/composer/use-composer-command-send"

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
let infoToastSpy: ReturnType<typeof vi.spyOn>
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
let capturedOnSchedule: ((when: Date) => void | Promise<void>) | null = null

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
  capturedOnSchedule = null
  mockOpenPanel.mockReset()
  infoToastSpy = vi.spyOn(toast, "info").mockImplementation(() => "toast-id")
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
  // Capture the picker's onSchedule (bound to `handleSchedule`) so a test can
  // drive the schedule path directly; the real picker's date UI is exercised by
  // page tests.
  vi.spyOn(composerModule, "ScheduledMessagesPicker").mockImplementation((({
    onSchedule,
  }: {
    onSchedule: (when: Date) => void | Promise<void>
  }) => {
    capturedOnSchedule = onSchedule
    return <div data-testid="scheduled-messages-picker" />
  }) as unknown as typeof composerModule.ScheduledMessagesPicker)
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
    it("should render the message composer", () => {
      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      expect(screen.getByTestId("message-composer")).toBeInTheDocument()
      expect(screen.getByTestId("rich-editor")).toBeInTheDocument()
      expect(screen.getByRole("button", { name: /send/i })).toBeInTheDocument()
    })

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

    it("should keep scheduling off the composer when it writes into a shared channel's copy", () => {
      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} sharedCopy />)

      expect(screen.queryByTestId("scheduled-messages-picker")).toBeNull()
    })

    it("should disable send button when canSend is false", () => {
      mockComposerState.canSend = false

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      expect(sendButton).toBeDisabled()
    })

    it("should enable send button when canSend is true", () => {
      mockComposerState.canSend = true

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      expect(sendButton).not.toBeDisabled()
    })

    it("should not throw when toggling between disabled and enabled states", () => {
      const { rerender } = render(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} disabled disabledReason="Read-only stream" />
        </Wrapper>
      )

      expect(screen.getByText("Read-only stream")).toBeInTheDocument()

      rerender(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} />
        </Wrapper>
      )

      expect(screen.getByTestId("message-composer")).toBeInTheDocument()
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

    it("should keep the draft and say what's missing when /enqueue has no message", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("/enqueue")
      spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => [
        { name: ENQUEUE_COMMAND, description: "Enqueue", kind: "bot-runtime", scope: "stream" },
      ]) as unknown as never)

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect({
        error: screen.getByText(EMPTY_ENQUEUE_ERROR).textContent,
        sends: mockSendMessage.mock.calls.length,
        cleared: mockSetContent.mock.calls.length,
      }).toEqual({ error: EMPTY_ENQUEUE_ERROR, sends: 0, cleared: 0 })
    })

    it("should refuse to schedule an /enqueue and keep the draft", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("/enqueue after this")
      spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => [
        { name: ENQUEUE_COMMAND, description: "Enqueue", kind: "bot-runtime", scope: "stream" },
      ]) as unknown as never)

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await act(async () => {
        await capturedOnSchedule?.(new Date("2099-01-01T00:00:00.000Z"))
      })

      expect({
        error: screen.getByText(SCHEDULED_ENQUEUE_ERROR).textContent,
        schedules: mockScheduleMutateAsync.mock.calls.length,
        cleared: mockSetContent.mock.calls.length,
      }).toEqual({ error: SCHEDULED_ENQUEUE_ERROR, schedules: 0, cleared: 0 })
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

    it("should resolve only scheduled attachment IDs when another attachment failed", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeAttachmentDoc()
      mockComposerState.pendingAttachments = [
        { id: "attach_2", filename: "retry.png", mimeType: "image/png", sizeBytes: 512, status: "error" },
      ]
      const { unmount } = render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      let finishSchedule!: (value: object) => void
      mockScheduleMutateAsync.mockReturnValue(new Promise((resolve) => (finishSchedule = resolve)))
      let scheduled!: void | Promise<void>
      act(() => {
        scheduled = capturedOnSchedule!(new Date("2099-01-01T00:00:00.000Z"))
      })
      unmount()
      finishSchedule({})
      await scheduled
      expect({
        scheduled: mockScheduleMutateAsync.mock.calls[0][0].attachmentIds,
        resolved: mockResolveDraft.mock.calls[0][0].attachmentIds,
      }).toEqual({ scheduled: ["attach_1"], resolved: ["attach_1"] })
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

    it("should prefer the live editor content passed by the composer at submit time", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("stale")
      mockSubmitContentOverride = makeAttachmentDoc()

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSendMessage).toHaveBeenCalledWith({
        contentJson: makeAttachmentDoc(),
        attachmentIds: ["attach_1"],
        attachments: [
          {
            id: "attach_1",
            filename: "pasted-image-1.png",
            mimeType: "image/png",
            sizeBytes: 1234,
          },
        ],
      })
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

    it("should set isSending state during send", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Hello world")

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      await userEvent.click(sendButton)

      expect(mockSetIsSending).toHaveBeenCalledWith(true)
      expect(mockSetIsSending).toHaveBeenCalledWith(false)
    })

    it("should navigate when sendMessage returns navigateTo", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Hello world")
      mockSendMessage.mockResolvedValue({ navigateTo: "/w/ws_123/s/new_stream", replace: true })

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      await userEvent.click(sendButton)

      expect(mockNavigate).toHaveBeenCalledWith("/w/ws_123/s/new_stream", { replace: true })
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

    it("keeps Send disabled for a message that is not ready while an earlier send is in flight", async () => {
      const first = deferSend()
      await submit("ok")
      type("lol", { sendable: false })
      const disabledDuringSend = (sendButton() as HTMLButtonElement).disabled

      await act(async () => first.resolve({}))
      await waitFor(() => expect(mockResolveDraft).toHaveBeenCalledTimes(1))
      renderInput()

      expect({
        disabledDuringSend,
        disabledAfterSend: (sendButton() as HTMLButtonElement).disabled,
        sent: mockSendMessage.mock.calls.length,
        cleared: mockSetContent.mock.calls,
      }).toEqual({ disabledDuringSend: true, disabledAfterSend: true, sent: 1, cleared: [[EMPTY_DOC]] })
    })

    it("keeps Send disabled for an empty editor while the send ahead still holds its attachment", async () => {
      const first = deferSend()
      await submit("ok")
      // The in-flight message's upload stays in the composer until its send resolves.
      mockComposerState.content = EMPTY_DOC
      mockComposerState.isSendable = true
      renderInput()
      const disabledDuringSend = (sendButton() as HTMLButtonElement).disabled
      await userEvent.click(sendButton())

      await act(async () => first.resolve({}))
      await waitFor(() => expect(mockResolveDraft).toHaveBeenCalledTimes(1))

      expect({ disabledDuringSend, sent: mockSendMessage.mock.calls.length }).toEqual({
        disabledDuringSend: true,
        sent: 1,
      })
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

    it("sends a message submitted during a new stream's first send through that stream once it exists", async () => {
      const draftId = "draft_new"
      const draftSend = vi.fn().mockResolvedValue({})
      const createdSend = vi.fn().mockResolvedValue({})
      vi.spyOn(hooksModule, "useStreamOrDraft").mockImplementation(
        (_workspaceId: string, id: string) =>
          ({
            stream: { id, isDraft: id === draftId },
            sendMessage: id === draftId ? draftSend : createdSend,
          }) as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>
      )
      renderInput({ streamId: draftId })
      const creation = deferSend(draftSend)
      mockComposerState.content = makeDoc("first")
      mockComposerState.isSendable = true
      mockComposerState.canSend = true
      renderInput({ streamId: draftId })
      await userEvent.click(sendButton())
      mockComposerState.content = makeDoc("second")
      renderInput({ streamId: draftId })
      await userEvent.click(sendButton())

      await act(async () => creation.resolve({ navigateTo: "/w/ws_123/s/stream_created", replace: true }))
      renderInput({ streamId: "stream_created" })
      await waitFor(() => expect(mockResolveDraft).toHaveBeenCalledTimes(2))

      expect({
        draft: draftSend.mock.calls.map(([input]) => input.contentJson),
        created: createdSend.mock.calls.length,
        navigated: mockNavigate.mock.calls,
      }).toEqual({
        draft: [makeDoc("first"), makeDoc("second")],
        created: 0,
        navigated: [["/w/ws_123/s/stream_created", { replace: true }]],
      })
    })
  })

  describe("quote replies", () => {
    it("inserts a quote block with one trailing paragraph so typing starts on the next line", () => {
      mockComposerState.content = {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Before" }] }, { type: "paragraph" }],
      }

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      expect(registeredQuoteReplyHandler).not.toBeNull()

      registeredQuoteReplyHandler?.({
        messageId: "msg_123",
        streamId: "stream_456",
        authorName: "Ariadne",
        authorId: "user_123",
        actorType: "user",
        snippet: "**The vibes** are immaculate",
        version: 3,
        range: { from: 5, to: 32 },
      })

      expect(mockSetContent).toHaveBeenCalledWith({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Before" }] },
          {
            type: "quoteReply",
            attrs: {
              messageId: "msg_123",
              streamId: "stream_456",
              authorName: "Ariadne",
              authorId: "user_123",
              actorType: "user",
              snippet: "**The vibes** are immaculate",
              version: 3,
              range: { from: 5, to: 32 },
            },
          },
          { type: "paragraph" },
        ],
      })
      expect(mockComposerFocusAfterQuoteReply).toHaveBeenCalledTimes(1)
      expect(mockComposerFocus).not.toHaveBeenCalled()
    })
  })

  describe("reply in conversation", () => {
    it("arms the composer with a dismissible strip showing the conversation topic and focuses the editor", async () => {
      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      expect(registeredConversationReplyHandler).not.toBeNull()
      await arm("conv_1")

      const strip = screen.getByTestId("conversation-reply-strip")
      expect(strip).toHaveTextContent("Replying in Pizza plans")
      // Focus lands a tick after arm() resolves; asserting synchronously flaked
      // under CI load (0 calls observed on 2026-08-10).
      await waitFor(() => expect(mockComposerFocus).toHaveBeenCalledTimes(1))
    })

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

    it("carries the armed directive onto a scheduled send and clears the strip", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("send this later, in the conversation")

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await arm("conv_1")

      await act(async () => {
        await capturedOnSchedule?.(new Date("2099-01-01T00:00:00.000Z"))
      })

      expect(mockScheduleMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          streamId,
          conversation: { intent: "existing", conversationId: "conv_1" },
        })
      )
      await waitFor(() => expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument())
    })

    it("stays silent when scheduling a reply whose conversation is live in this same stream", async () => {
      // Default mock: last-active stream === rendered stream, so the strip is
      // shown inline and a scheduled send behaves like the obvious happy path —
      // no toast (INV-63: the strip already shows what will happen).
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("later, same channel")

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await arm("conv_1")

      await act(async () => {
        await capturedOnSchedule?.(new Date("2099-01-01T00:00:00.000Z"))
      })

      expect(mockScheduleMutateAsync).toHaveBeenCalled()
      expect(infoToastSpy).not.toHaveBeenCalled()
    })

    it("signals that a scheduled reply will still file into a drifted (thread-live) conversation", async () => {
      // Arm same-stream (route latches inline, strip stays), then a background
      // update moves the conversation into a thread — the latch keeps the arm put
      // rather than evicting to the panel. A live send would hand off; a scheduled
      // send can't, so it files by id at fire time. Surface that so the deferred
      // reply doesn't read as a flat channel send (INV-63).
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("later, into the thread's conversation")

      const { rerender } = render(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} />
        </Wrapper>
      )
      await arm("conv_1")
      expect(mockOpenPanel).not.toHaveBeenCalled()

      vi.spyOn(useConversationsModule, "useConversationBoardPost").mockReturnValue({
        post: {
          conversation: { id: "conv_1", streamId, topicSummary: "Pizza plans" },
          recentMessages: [{ streamId: "thread_789" }],
        },
        isLoading: false,
        notFound: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useConversationsModule.useConversationBoardPost>)
      rerender(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} />
        </Wrapper>
      )
      expect(mockOpenPanel).not.toHaveBeenCalled()

      await act(async () => {
        await capturedOnSchedule?.(new Date("2099-01-01T00:00:00.000Z"))
      })

      expect(mockScheduleMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          conversation: { intent: "existing", conversationId: "conv_1" },
        })
      )
      expect(infoToastSpy).toHaveBeenCalled()
    })

    it("schedules with no directive when the composer isn't armed", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("just a normal scheduled message")

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      await act(async () => {
        await capturedOnSchedule?.(new Date("2099-01-01T00:00:00.000Z"))
      })

      expect(mockScheduleMutateAsync).toHaveBeenCalledWith(expect.objectContaining({ conversation: undefined }))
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

    it("hands off to the panel instead of filing flat when the projection isn't resolved at send time", async () => {
      // The board-post projection hasn't loaded (post null), so the last-active
      // stream is unknown. A flat `{intent:"existing"}` send could re-interleave the
      // channel if the conversation is actually thread-live — so the send is routed
      // to the panel instead, and nothing is filed inline.
      vi.spyOn(useConversationsModule, "useConversationBoardPost").mockReturnValue({
        post: null,
        isLoading: true,
        notFound: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useConversationsModule.useConversationBoardPost>)
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("late pizza take")

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await arm("conv_1")

      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockOpenPanel).toHaveBeenCalledWith(contextsModule.createConversationPanelId("conv_1"))
      expect(consumeConversationReplyOpen(workspaceId, "conv_1")).toBe(true)
      // No flat send — routing was unresolved, so the directive send never fired.
      expect(mockSendMessage).not.toHaveBeenCalled()
      // The redirect is signalled — the panel can cover this view, so the kept
      // draft needs a word or the message reads as vanished (INV-63).
      expect(infoToastSpy).toHaveBeenCalled()
    })

    it("keeps the inline reply put when a background update later moves the conversation to a thread", async () => {
      // Armed and resolved same-stream (strip shown, composer focused). A live
      // board-post update then reports the conversation living in a thread — the
      // route is latched at arm time, so it must NOT evict the user to the panel
      // mid-composition without any action from them.
      const { rerender } = render(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} />
        </Wrapper>
      )
      await arm("conv_1")
      await waitFor(() => expect(mockComposerFocus).toHaveBeenCalledTimes(1))
      expect(mockOpenPanel).not.toHaveBeenCalled()

      vi.spyOn(useConversationsModule, "useConversationBoardPost").mockReturnValue({
        post: {
          conversation: { id: "conv_1", streamId, topicSummary: "Pizza plans" },
          recentMessages: [{ streamId: "thread_789" }],
        },
        isLoading: false,
        notFound: false,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useConversationsModule.useConversationBoardPost>)
      rerender(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} />
        </Wrapper>
      )

      expect(mockOpenPanel).not.toHaveBeenCalled()
    })

    it("does not open the panel when navigating away from an armed same-stream reply", async () => {
      // Arm a same-stream reply (mock last-active === rendered stream) — inline strip,
      // no redirect. Switching streams must disarm quietly, never redirect the
      // now-stale armed conversation into the panel.
      const { rerender } = render(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} />
        </Wrapper>
      )
      await arm("conv_1")
      expect(screen.getByTestId("conversation-reply-strip")).toBeInTheDocument()
      expect(mockOpenPanel).not.toHaveBeenCalled()

      rerender(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId="stream_other" />
        </Wrapper>
      )

      expect(mockOpenPanel).not.toHaveBeenCalled()
      expect(screen.queryByTestId("conversation-reply-strip")).not.toBeInTheDocument()
    })
  })

  describe("snippet requests", () => {
    it("should open the snippet editor for its own workspace's request and ignore the same stream id queued under another workspace", () => {
      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      act(() => queueSnippetRequest(workspaceId, streamId))
      const opensAfterOwn = mockOpenSnippetEditor.mock.calls.length
      act(() => queueSnippetRequest("ws_other", streamId))
      const opensAfterOther = mockOpenSnippetEditor.mock.calls.length

      expect({ opensAfterOwn, opensAfterOther }).toEqual({ opensAfterOwn: 1, opensAfterOther: 1 })
    })
  })

  describe("attachment display", () => {
    it("should show pending attachments", () => {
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

      expect(screen.getByText("test.txt")).toBeInTheDocument()
      expect(screen.getByText("1.0 KB")).toBeInTheDocument()
    })

    it("should show failed attachment with error state", () => {
      mockComposerState.pendingAttachments = [
        {
          id: "temp_123",
          filename: "failed.txt",
          mimeType: "text/plain",
          sizeBytes: 1024,
          status: "error",
          error: "Upload failed",
        },
      ]
      mockComposerState.hasFailed = true

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      expect(screen.getByText("failed.txt")).toBeInTheDocument()
      expect(screen.getByText("Failed")).toBeInTheDocument()
    })

    it("should disable send button when uploads have failed", () => {
      mockComposerState.hasFailed = true

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      const sendButton = screen.getByRole("button", { name: /send/i })
      expect(sendButton).toBeDisabled()
    })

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

    it("should materialize uploaded attachment references before sending", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Check this " },
              {
                type: "attachmentReference",
                attrs: {
                  id: "temp_123",
                  filename: "pasted-image-1.png",
                  mimeType: "image/png",
                  sizeBytes: 68,
                  status: "uploading",
                  imageIndex: null,
                  error: null,
                },
              },
            ],
          },
        ],
      }
      mockComposerState.uploadedIds = ["attach_123"]
      mockComposerState.pendingAttachments = [
        {
          id: "attach_123",
          filename: "pasted-image-1.png",
          mimeType: "image/png",
          sizeBytes: 68,
          status: "uploaded",
        },
      ]

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)

      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSendMessage).toHaveBeenCalledWith({
        contentJson: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Check this " },
                {
                  type: "attachmentReference",
                  attrs: {
                    id: "attach_123",
                    filename: "pasted-image-1.png",
                    mimeType: "image/png",
                    sizeBytes: 68,
                    status: "uploaded",
                    imageIndex: 1,
                    error: null,
                  },
                },
              ],
            },
          ],
        },
        attachmentIds: ["attach_123"],
        attachments: [{ id: "attach_123", filename: "pasted-image-1.png", mimeType: "image/png", sizeBytes: 68 }],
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

    it("keeps IDs and picked ordinals when repeated filenames lose the middle placeholder", () => {
      const imageReference = (id: string, filename: string, imageIndex: number): JSONContent => ({
        type: "attachmentReference",
        attrs: {
          id,
          filename,
          mimeType: "image/jpeg",
          sizeBytes: 1,
          status: "uploaded",
          imageIndex,
          error: null,
        },
      })
      const content: JSONContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [imageReference("attach_1", "photo.jpg", 1), imageReference("attach_3", "photo.jpg", 3)],
          },
        ],
      }

      expect(
        materializePendingAttachmentReferences(content, [
          { id: "attach_1", filename: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 1, status: "uploaded" },
          { id: "attach_2", filename: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 1, status: "uploaded" },
          { id: "attach_3", filename: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 1, status: "uploaded" },
        ])
      ).toEqual({
        ...content,
        content: [
          ...(content.content ?? []),
          {
            type: "paragraph",
            content: [imageReference("attach_2", "photo.jpg", 2)],
          },
        ],
      })
    })

    it("materializes a still-uploading reserved attachment with persisted status 'uploaded'", () => {
      // Stored contentJson is never revisited when the bytes land, so the node
      // must not freeze a transient "uploading" into the message (it would
      // spin forever and be dropped from content_markdown — the serializer
      // skips uploading nodes). Live upload state rides the attachment
      // summaries + socket patches instead.
      const materialized = materializePendingAttachmentReferences(EMPTY_DOC, [
        {
          id: "attach_pending",
          filename: "large.mov",
          mimeType: "video/quicktime",
          sizeBytes: 1024,
          status: "uploading" as const,
        },
      ])
      expect(materialized).toMatchObject({
        content: [
          {},
          {
            content: [{ attrs: { id: "attach_pending", status: "uploaded" } }],
          },
        ],
      })
    })

    it("excludes still-reserving (temp-id) and failed attachments from the message", () => {
      const materialized = materializePendingAttachmentReferences(EMPTY_DOC, [
        { id: "temp_1", filename: "a.png", mimeType: "image/png", sizeBytes: 1, status: "uploading" as const },
        { id: "attach_err", filename: "b.png", mimeType: "image/png", sizeBytes: 1, status: "error" as const },
      ])
      expect(materialized).toEqual(EMPTY_DOC)
    })

    it("should append uploaded attachments that are missing from the editor document", () => {
      expect(
        materializePendingAttachmentReferences(EMPTY_DOC, [
          {
            id: "attach_123",
            filename: "pasted-image-1.png",
            mimeType: "image/png",
            sizeBytes: 68,
            status: "uploaded",
          },
        ])
      ).toEqual({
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
                  filename: "pasted-image-1.png",
                  mimeType: "image/png",
                  sizeBytes: 68,
                  status: "uploaded",
                  imageIndex: 1,
                  error: null,
                },
              },
            ],
          },
        ],
      })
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

    it("should say the guest DM policy closed the DM when the backend refuses it", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Hello world")
      mockSendMessage.mockRejectedValue(
        new ApiError(403, "STREAM_READ_ONLY", "Stream is read-only", { reason: "guest_dm_policy" })
      )

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(screen.getByText(GUEST_DM_CLOSED_REASON)).toBeInTheDocument()
      expect(screen.queryByText("Failed to create stream. Please try again.")).not.toBeInTheDocument()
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

    async function blockFirstSend() {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Look at this")
      mockSendMessage.mockRejectedValue(new ApiError(409, ShareErrorCodes.PRIVACY_CONFIRMATION_REQUIRED, "Confirm"))
      const warning = vi.spyOn(toast, "warning").mockReturnValue("w1")
      const dismiss = vi.spyOn(toast, "dismiss").mockReturnValue("w1")
      const view = render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))
      await waitFor(() => expect(warning).toHaveBeenCalled())
      return { warning, dismiss, ...view }
    }

    it("asks again on the next send after the share-anyway toast was swiped away", async () => {
      const { warning } = await blockFirstSend()

      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      await waitFor(() => expect(warning).toHaveBeenCalledTimes(2))
    })

    it("withdraws the share-anyway question once the draft changes", async () => {
      const { dismiss, rerender } = await blockFirstSend()
      expect(dismiss).not.toHaveBeenCalled()

      mockComposerState.content = makeDoc("Look at this instead")
      rerender(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId={streamId} />
        </Wrapper>
      )

      await waitFor(() => expect(dismiss.mock.calls).toEqual([[`share-privacy-draft-${streamId}`]]))
    })

    it("withdraws the share-anyway question when the composer moves to another stream", async () => {
      const { dismiss, rerender } = await blockFirstSend()

      rerender(
        <Wrapper>
          <MessageInput workspaceId={workspaceId} streamId="stream_other" />
        </Wrapper>
      )

      await waitFor(() => expect(dismiss.mock.calls).toEqual([[`share-privacy-draft-${streamId}`]]))
    })

    it("restores a message storage could not keep, though storage reports it as an aborted transaction", async () => {
      vi.spyOn(hooksModule, "useStreamOrDraft").mockReturnValue({
        stream: { id: streamId, isDraft: false },
        sendMessage: mockSendMessage,
      } as unknown as ReturnType<typeof hooksModule.useStreamOrDraft>)
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Keep this")
      const lost = new DOMException("SQLite storage stopped answering while committing", "OutcomeUnknownError")
      mockSendMessage.mockRejectedValue(new Dexie.AbortError("Transaction aborted", lost))

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect({
        content: mockSetContent.mock.calls,
        error: screen.queryByText("Failed to send message. Please try again.") !== null,
      }).toEqual({ content: [[EMPTY_DOC], [makeDoc("Keep this")]], error: true })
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

    it("does not restore an aborted stale send into the next stream", async () => {
      mockComposerState.canSend = true
      mockComposerState.content = makeDoc("Keep this in the old stream")
      mockSendMessage.mockRejectedValue(new DraftPromotionAbortedError("Draft promotion wait aborted"))

      render$(<MessageInput workspaceId={workspaceId} streamId={streamId} />)
      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(mockSetContent.mock.calls).toEqual([[EMPTY_DOC]])
      expect(screen.queryByText("Failed to create stream. Please try again.")).not.toBeInTheDocument()
    })
  })
})

import { describe, it, expect, vi, beforeEach } from "vitest"
import { ENCRYPTED_DICTATION_BLOCKED_REASON } from "@/components/encryption/stream-encryption-affordance"
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react"
import { act, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { InlineComposerForm } from "./board-inline-composer"
import { FeedRowHoldContext, FeedRowKeyContext } from "./feed-row-hold"
import { FloatingComposerAnchorProvider, FLOATING_COMPOSER_HEIGHT_VAR } from "@/components/composer"
import { ComposeSlotsProvider, useProvideComposeSlot } from "@/components/panes"
import { TooltipProvider } from "@/components/ui/tooltip"
import { NO_PANELS, type PanelLayout } from "@/lib/panel-tabs"
import { spyOnExport } from "@/test"
import * as composerModule from "@/components/composer"
import * as commandSendModule from "@/components/composer/use-composer-command-send"
import * as streamCommandsModule from "@/hooks/use-stream-commands"
import * as openAsideModule from "@/hooks/use-open-aside"
import * as commandDispatchQueueModule from "@/hooks/use-command-dispatch-queue"
import * as commandFailureRestoreModule from "@/hooks/use-command-failure-restore"
import * as usePointerModule from "@/hooks/use-pointer"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as hooksModule from "@/hooks"
import * as contextsModule from "@/contexts"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as streamStoreModule from "@/stores/stream-store"
import * as draftMessageModule from "@/hooks/use-draft-message"
import * as attachmentsModule from "@/hooks/use-attachments"
import { useDraftComposer as realUseDraftComposer, unsentAheadOfTyped } from "@/hooks/use-draft-composer"
import type { MessageComposerProps } from "@/components/composer"
import { ENQUEUE_COMMAND, type JSONContent } from "@threahq/types"

const EditorStub = (props: MessageComposerProps) => {
  const { composerRef } = props
  const instance = useRef({ kind: props.expanded ? "overlay" : "inplace", mounted: true })
  useEffect(() => {
    const self = instance.current
    self.mounted = true
    return () => {
      self.mounted = false
    }
  }, [])
  useEffect(() => {
    if (!composerRef) return
    composerRef.current = {
      focus: () => {
        const self = instance.current
        requestAnimationFrame(() => {
          if (!self.mounted) return
          composerFocus(self.kind)
        })
      },
      focusAfterQuoteReply: vi.fn(),
      getEditor: () => null,
      openSnippetEditor: vi.fn(),
    }
    return () => {
      composerRef.current = null
    }
  }, [composerRef])
  return (
    <div
      data-testid="editor-stub"
      data-expanded={String(!!props.expanded)}
      data-expand={props.expandHref ?? "no"}
      data-side={props.sideHref ?? "no"}
      data-has-stash={String(!!props.stashedDrafts && !!props.onStashDraft)}
      data-has-schedule={String(!!props.scheduledMessagesTrigger && !!props.scheduledMessagesTriggerFab)}
    >
      {props.placeholder}
      <button type="button" aria-label="Send" onClick={() => props.onSubmit()} />
    </div>
  )
}

const EMPTY_DOC: JSONContent = { type: "doc", content: [] }

function draftComposerStub() {
  const stub = {
    content: EMPTY_DOC,
    isLoaded: true,
    setContent: vi.fn(),
    canSend: false,
    pendingAttachments: [],
    getPendingAttachmentsSnapshot: () => [],
    setIsSending: vi.fn(),
    resolveDraft: vi.fn().mockResolvedValue(undefined),
    clearAttachments: vi.fn(),
    handleContentChange: vi.fn(),
    handleRemoveAttachment: vi.fn(),
    fileInputRef: { current: null },
    handleFileSelect: vi.fn(),
    uploadFile: vi.fn(),
    imageCount: 0,
    isSending: false,
    hasFailed: false,
    flushDraft: vi.fn().mockResolvedValue(undefined),
    restoreUnsent(unsent: JSONContent[]): JSONContent {
      const restored = unsentAheadOfTyped(unsent, this.content)
      this.setContent(restored)
      return restored
    },
  }
  stub.setContent.mockImplementation((doc: JSONContent) => {
    stub.content = doc
  })
  return stub
}

function stashComposerStub() {
  return {
    drafts: [],
    originByDraftId: new Map(),
    handleStashDraft: vi.fn().mockResolvedValue(undefined),
    handleRestoreStashed: vi.fn().mockResolvedValue({ ok: true }),
    handleDeleteStashed: vi.fn().mockResolvedValue(undefined),
  }
}

let flushDraft: ReturnType<typeof vi.fn>
let composerStub: ReturnType<typeof draftComposerStub>
let stashStub: ReturnType<typeof stashComposerStub>
let scheduleMutateAsync: ReturnType<typeof vi.fn>
let editorSpy: ReturnType<typeof vi.fn>
let composerFocus: ReturnType<typeof vi.fn<(kind: string) => void>>

beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {}
  composerFocus = vi.fn<(kind: string) => void>()
  paneLayout = NO_PANELS
  closeTab = vi.fn(() => {
    paneLayout = NO_PANELS
  })
  vi.spyOn(contextsModule, "usePanel").mockImplementation(
    () =>
      ({
        layout: paneLayout,
        hasTabs: true,
        getFocusedPanelUrl: (panelId: string) => `/?panel=${panelId}**`,
        getPanelUrl: (panelId: string) => `/?panel=${panelId}`,
        closeTab,
        setCurrentPane: vi.fn(),
      }) as unknown as ReturnType<typeof contextsModule.usePanel>
  )
  vi.spyOn(contextsModule, "usePaneFocusLanding").mockReturnValue({ current: 0 } as never)
  editorSpy = vi.fn(EditorStub)
  spyOnExport(composerModule, "MessageComposer").mockReturnValue(editorSpy as never)
  const stub = draftComposerStub()
  composerStub = stub
  flushDraft = stub.flushDraft
  spyOnExport(hooksModule, "useDraftComposer").mockReturnValue((() => stub) as never)
  stashStub = stashComposerStub()
  const stash = stashStub
  spyOnExport(hooksModule, "useStashComposer").mockReturnValue((() => stash) as never)
  scheduleMutateAsync = vi.fn().mockResolvedValue(undefined)
  spyOnExport(hooksModule, "useScheduleMessage").mockReturnValue((() => ({
    mutateAsync: scheduleMutateAsync,
  })) as never)
  vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(false)
  vi.spyOn(inputModeModule, "useInputMode").mockReturnValue("mouse")
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({ preferences: undefined } as never)
  vi.spyOn(mentionablesModule, "useMentionStreamContext").mockReturnValue(undefined as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(streamStoreModule, "useStreamFromStore").mockReturnValue(undefined as never)
  spyOnExport(commandSendModule, "useComposerCommandSend").mockReturnValue((() => ({
    availableCommands: [],
    planSend: () => null,
    dispatchCommand: vi.fn(),
  })) as never)
})

let paneLayout: PanelLayout
let closeTab: ReturnType<typeof vi.fn>

function PaneSlot() {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  const slot = useMemo(() => (node ? { node, paneFocus: null } : null), [node])
  useProvideComposeSlot("board:test", slot)
  return <div data-testid="draft-pane" ref={setNode} />
}

function Anchored({ children }: { children: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null)
  return (
    <TooltipProvider>
      <ComposeSlotsProvider>
        <div>
          <div data-testid="anchor" ref={setEl} />
          <div data-testid="in-place">
            <FloatingComposerAnchorProvider el={el}>{children}</FloatingComposerAnchorProvider>
          </div>
          <PaneSlot />
        </div>
      </ComposeSlotsProvider>
    </TooltipProvider>
  )
}

function form(overrides: Partial<Parameters<typeof InlineComposerForm>[0]> = {}) {
  return (
    <InlineComposerForm
      workspaceId="ws_1"
      streamId="stream_1"
      memoAnchorStreamId="stream_1"
      draftKey="board:test"
      placeholder="Write a reply…"
      onSubmit={vi.fn().mockResolvedValue(undefined)}
      onClose={vi.fn()}
      {...overrides}
    />
  )
}

describe("InlineComposerForm floating anchor (mobile)", () => {
  it("portals into the anchor's floating shell on mobile and publishes its height", async () => {
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
    const { unmount } = render(<Anchored>{form({ contextChip: "Replying in GPU budget" })}</Anchored>)

    const anchor = screen.getByTestId("anchor")
    await waitFor(() => expect(anchor.contains(screen.getByTestId("editor-stub"))).toBe(true))
    expect(anchor.textContent).toContain("Replying in GPU budget")
    expect(screen.getByTestId("in-place").querySelector("[data-floating-composer-marker]")).not.toBeNull()
    expect(anchor.style.getPropertyValue(FLOATING_COMPOSER_HEIGHT_VAR)).not.toBe("")
    unmount()
    expect(anchor.style.getPropertyValue(FLOATING_COMPOSER_HEIGHT_VAR)).toBe("")
  })
})

describe("InlineComposerForm in a feed", () => {
  it("should hold its card for as long as it is open", () => {
    const release = vi.fn()
    const hold = vi.fn(() => release)
    const { unmount } = render(
      <FeedRowHoldContext.Provider value={hold}>
        <FeedRowKeyContext.Provider value="conv_1">
          <Anchored>{form()}</Anchored>
        </FeedRowKeyContext.Provider>
      </FeedRowHoldContext.Provider>
    )
    expect(hold).toHaveBeenCalledWith("conv_1")
    expect(release).not.toHaveBeenCalled()
    unmount()
    expect(release).toHaveBeenCalledTimes(1)
  })
})

describe("InlineComposerForm armed reply-target strip", () => {
  beforeEach(() => {
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(false)
  })

  it("× flushes and moves the stable draft to the root scope before disarming", async () => {
    const relocateSpy = vi.fn().mockResolvedValue(null)
    spyOnExport(draftMessageModule, "relocateLoadedDraft").mockReturnValue(relocateSpy as never)
    const onCancel = vi.fn()
    render(
      <Anchored>
        {form({
          docked: true,
          draftKey: "board:branch-reply:conv_b",
          replyTarget: { title: "Sub-topic", moveDraftToKey: "board:reply:conv_root", onCancel },
        })}
      </Anchored>
    )

    await userEvent.click(screen.getByRole("button", { name: "Cancel reply in conversation" }))

    expect(relocateSpy).toHaveBeenCalledWith("ws_1", "board:branch-reply:conv_b", "board:reply:conv_root")
    expect(flushDraft).toHaveBeenCalled()
    expect(flushDraft.mock.invocationCallOrder[0]).toBeLessThan(relocateSpy.mock.invocationCallOrder[0])
    await waitFor(() => expect(onCancel).toHaveBeenCalled())
  })
})

describe("InlineComposerForm restore-on-mount", () => {
  beforeEach(() => {
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(false)
  })

  it("checks out the advertised stash row once the composer loads", async () => {
    render(<Anchored>{form({ restoreStashedIdOnMount: "draft_adv" })}</Anchored>)
    await waitFor(() => expect(stashStub.handleRestoreStashed).toHaveBeenCalledWith("draft_adv"))
    expect(stashStub.handleRestoreStashed).toHaveBeenCalledTimes(1)
  })
})

describe("InlineComposerForm refocus-after-send", () => {
  const lastComposerProps = (): MessageComposerProps => editorSpy.mock.calls.at(-1)![0] as MessageComposerProps

  beforeEach(() => {
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(false)
    composerStub.canSend = true
  })

  it("returns focus to the resting bar with its ring when the user is driving with a mouse/keyboard", async () => {
    const onClose = vi.fn()
    render(<Anchored>{form({ onClose })}</Anchored>)

    lastComposerProps().onSubmit()

    await waitFor(() => expect(onClose).toHaveBeenCalledWith({ refocus: true, quiet: false }))
  })

  it("keepOpenAfterSend: the form stays mounted and takes focus back instead of collapsing", async () => {
    const onClose = vi.fn()
    render(<Anchored>{form({ onClose, keepOpenAfterSend: true })}</Anchored>)

    lastComposerProps().onSubmit()

    await waitFor(() => expect(composerFocus).toHaveBeenCalled())
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByTestId("editor-stub")).toBeInTheDocument()
  })
})

describe("InlineComposerForm stash + schedule", () => {
  beforeEach(() => {
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(false)
  })

  const lastComposerProps = (): MessageComposerProps => editorSpy.mock.calls.at(-1)![0] as MessageComposerProps

  it("scheduling routes to the schedule mutation with the existing-conversation directive and closes", async () => {
    composerStub.canSend = true
    const onClose = vi.fn()
    render(<Anchored>{form({ scheduleTarget: { streamId: "stream_1", conversationId: "conv_1" }, onClose })}</Anchored>)

    const trigger = lastComposerProps().scheduledMessagesTrigger as ReactElement<{
      onSchedule: (when: Date) => Promise<void>
    }>
    const when = new Date("2030-01-02T10:00:00.000Z")
    await trigger.props.onSchedule(when)

    expect(scheduleMutateAsync).toHaveBeenCalledWith({
      streamId: "stream_1",
      contentJson: EMPTY_DOC,
      attachmentIds: undefined,
      scheduledFor: when.toISOString(),
      conversation: { intent: "existing", conversationId: "conv_1" },
    })
    expect(composerStub.resolveDraft).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledWith({ refocus: true, quiet: false })
  })

  it("restores the content and stays open when scheduling fails", async () => {
    const typedDoc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] }
    composerStub.canSend = true
    composerStub.content = typedDoc
    scheduleMutateAsync.mockRejectedValueOnce(new Error("offline"))
    const onClose = vi.fn()
    render(<Anchored>{form({ scheduleTarget: { streamId: "stream_1", conversationId: "conv_1" }, onClose })}</Anchored>)

    const trigger = lastComposerProps().scheduledMessagesTrigger as ReactElement<{
      onSchedule: (when: Date) => Promise<void>
    }>
    await trigger.props.onSchedule(new Date("2030-01-02T10:00:00.000Z"))

    expect(composerStub.setContent).toHaveBeenLastCalledWith(typedDoc)
    expect(onClose).not.toHaveBeenCalled()
    expect(composerStub.resolveDraft).not.toHaveBeenCalled()
  })

  it("should offer no scheduling and block dictation when the host is encrypted", () => {
    composerStub.canSend = true
    vi.spyOn(streamStoreModule, "useStreamFromStore").mockReturnValue({ e2eEnabled: true } as never)
    render(
      <Anchored>
        {form({ scheduleTarget: { streamId: "stream_1", conversationId: "conv_1" }, rejectE2e: "No E2E here" })}
      </Anchored>
    )

    const props = lastComposerProps()
    expect({
      schedule: props.scheduledMessagesTrigger ?? null,
      scheduleFab: props.scheduledMessagesTriggerFab ?? null,
      dictationBlockedReason: props.dictationBlockedReason,
    }).toEqual({ schedule: null, scheduleFab: null, dictationBlockedReason: ENCRYPTED_DICTATION_BLOCKED_REASON })
  })
})

describe("InlineComposerForm slash-command dispatch", () => {
  const SendingEditorStub = (props: MessageComposerProps) => (
    <button type="button" data-testid="send" onClick={() => void props.onSubmit()}>
      send
    </button>
  )

  let planSend: ReturnType<typeof vi.fn>
  let dispatchCommand: ReturnType<typeof vi.fn>
  let commandStreamIds: Array<string | undefined>

  beforeEach(() => {
    editorSpy = vi.fn(SendingEditorStub)
    spyOnExport(composerModule, "MessageComposer").mockReturnValue(editorSpy as never)
    planSend = vi.fn().mockReturnValue(null)
    dispatchCommand = vi.fn().mockResolvedValue(undefined)
    commandStreamIds = []
    spyOnExport(commandSendModule, "useComposerCommandSend").mockReturnValue(((
      _workspaceId: string,
      streamId: string | undefined
    ) => {
      commandStreamIds.push(streamId)
      return { availableCommands: [], planSend, dispatchCommand }
    }) as never)
    composerStub.canSend = true
  })

  it("dispatches a command against the conversation's stream instead of posting text", async () => {
    planSend.mockReturnValue({
      kind: "command",
      commandName: "compact",
      clientActionId: null,
      commandMarkdown: "/compact",
    })
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(<Anchored>{form({ onSubmit, streamId: "stream_conversation" })}</Anchored>)

    await userEvent.click(screen.getByTestId("send"))

    await waitFor(() => expect(dispatchCommand).toHaveBeenCalled())
    expect({
      dispatched: dispatchCommand.mock.calls[0][0].commandName,
      againstStream: commandStreamIds[0],
      sentAsText: onSubmit.mock.calls.length,
    }).toEqual({ dispatched: "compact", againstStream: "stream_conversation", sentAsText: 0 })
  })
})

describe("InlineComposerForm /enqueue", () => {
  const SendingEditorStub = (props: MessageComposerProps) => (
    <button type="button" data-testid="send" onClick={() => void props.onSubmit()}>
      send
    </button>
  )
  const doc = (text: string): JSONContent => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })

  const lastComposerProps = (): MessageComposerProps => editorSpy.mock.calls.at(-1)![0] as MessageComposerProps

  beforeEach(() => {
    spyOnExport(commandSendModule, "useComposerCommandSend").mockRestore()
    spyOnExport(openAsideModule, "useOpenAside").mockReturnValue((async () => {}) as never)
    spyOnExport(commandDispatchQueueModule, "useCommandDispatchQueue").mockReturnValue((() => ({
      queueCommand: vi.fn(),
    })) as never)
    spyOnExport(commandFailureRestoreModule, "useCommandFailureRestore").mockReturnValue((() => vi.fn()) as never)
    editorSpy = vi.fn(SendingEditorStub)
    spyOnExport(composerModule, "MessageComposer").mockReturnValue(editorSpy as never)
    spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => [
      { name: ENQUEUE_COMMAND, description: "Enqueue", kind: "bot-runtime", scope: "stream" },
    ]) as never)
    composerStub.canSend = true
  })

  it("should send nothing and say what's missing when /enqueue has no message", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("t1")
    composerStub.content = doc("/enqueue")
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    render(<Anchored>{form({ onSubmit, streamId: "stream_conversation" })}</Anchored>)

    await userEvent.click(screen.getByTestId("send"))

    expect({ toasts: errorToast.mock.calls, sent: onSubmit.mock.calls.length }).toEqual({
      toasts: [[commandSendModule.EMPTY_ENQUEUE_ERROR]],
      sent: 0,
    })
    errorToast.mockRestore()
  })

  it("should refuse to schedule an /enqueue and keep the draft", async () => {
    const errorToast = vi.spyOn(toast, "error").mockReturnValue("t1")
    composerStub.content = doc("/enqueue after this")
    render(
      <Anchored>
        {form({ streamId: "stream_1", scheduleTarget: { streamId: "stream_1", conversationId: "conv_1" } })}
      </Anchored>
    )

    const trigger = lastComposerProps().scheduledMessagesTrigger as ReactElement<{
      onSchedule: (when: Date) => Promise<void>
    }>
    await trigger.props.onSchedule(new Date("2030-01-02T10:00:00.000Z"))

    expect({
      toasts: errorToast.mock.calls,
      scheduled: scheduleMutateAsync.mock.calls.length,
      cleared: composerStub.setContent.mock.calls.length,
    }).toEqual({ toasts: [[commandSendModule.SCHEDULED_ENQUEUE_ERROR]], scheduled: 0, cleared: 0 })
    errorToast.mockRestore()
  })
})

describe("InlineComposerForm send window", () => {
  const typedDoc: JSONContent = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "my reply" }] }],
  }

  beforeEach(() => {
    composerStub.content = typedDoc
    composerStub.canSend = true
  })

  it("should post once when Send is pressed twice before the first post resolves", async () => {
    const stub = composerStub
    spyOnExport(hooksModule, "useDraftComposer").mockReturnValue((() => {
      const [isSending, setIsSending] = useState(false)
      return { ...stub, isSending, canSend: !isSending, setIsSending }
    }) as never)
    const onSubmit = vi.fn(() => new Promise<void>(() => {}))
    render(<Anchored>{form({ onSubmit })}</Anchored>)

    await userEvent.click(screen.getByRole("button", { name: "Send" }))
    await userEvent.click(screen.getByRole("button", { name: "Send" }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it("should restore the typed content when the post fails", async () => {
    vi.spyOn(toast, "error").mockReturnValue("t1")
    const onClose = vi.fn()
    render(<Anchored>{form({ onSubmit: vi.fn().mockRejectedValue(new Error("offline")), onClose })}</Anchored>)

    await userEvent.click(screen.getByRole("button", { name: "Send" }))

    await waitFor(() => expect(composerStub.setIsSending).toHaveBeenLastCalledWith(false))
    expect({ lastContent: composerStub.setContent.mock.calls.at(-1), closed: onClose.mock.calls.length }).toEqual({
      lastContent: [typedDoc],
      closed: 0,
    })
  })

  it("should resolve a successful post against what was sent, so text typed meanwhile stays a draft", async () => {
    render(<Anchored>{form({ onSubmit: vi.fn().mockResolvedValue(undefined) })}</Anchored>)

    await userEvent.click(screen.getByRole("button", { name: "Send" }))

    await waitFor(() =>
      expect(composerStub.resolveDraft).toHaveBeenCalledWith({ content: typedDoc, attachmentIds: [] })
    )
  })

  it("should restore a failed post ahead of what was typed while it was in flight", async () => {
    vi.spyOn(toast, "error").mockReturnValue("t1")
    const typedMeanwhile: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "typed meanwhile" }] }],
    }
    const onSubmit = vi.fn(async () => {
      composerStub.content = typedMeanwhile
      throw new Error("offline")
    })
    render(<Anchored>{form({ onSubmit })}</Anchored>)

    await userEvent.click(screen.getByRole("button", { name: "Send" }))

    await waitFor(() => expect(composerStub.setIsSending).toHaveBeenLastCalledWith(false))
    expect(composerStub.content).toEqual({
      type: "doc",
      content: [...typedDoc.content!, ...typedMeanwhile.content!],
    })
  })

  it("should leave a failed post out of a different reply armed while it was in flight", async () => {
    vi.spyOn(toast, "error").mockReturnValue("t1")
    let rejectPost!: (err: Error) => void
    const onSubmit = vi.fn(() => new Promise<void>((_, reject) => (rejectPost = reject)))
    const { rerender } = render(<Anchored>{form({ onSubmit })}</Anchored>)
    await userEvent.click(screen.getByRole("button", { name: "Send" }))

    rerender(<Anchored>{form({ onSubmit, draftKey: "board:other-reply" })}</Anchored>)
    await act(async () => rejectPost(new Error("offline")))

    await waitFor(() => expect(composerStub.setIsSending).toHaveBeenLastCalledWith(false))
    expect(composerStub.setContent.mock.calls.map(([doc]) => doc)).toEqual([
      { type: "doc", content: [{ type: "paragraph" }] },
    ])
  })
})

describe("InlineComposerForm floating slot claim (mobile)", () => {
  it("should not call onClose on mount when the mobile form claims the floating slot", async () => {
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
    const onClose = vi.fn()
    render(<Anchored>{form({ onClose })}</Anchored>)

    const anchor = screen.getByTestId("anchor")
    await waitFor(() => expect(anchor.contains(screen.getByTestId("editor-stub"))).toBe(true))

    expect({ closes: onClose.mock.calls, flushes: flushDraft.mock.calls.length }).toEqual({ closes: [], flushes: 0 })
  })
})

describe("InlineComposerForm quote insert", () => {
  const savedDraft: JSONContent = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "saved draft body" }] }],
  }
  const quote = {
    messageId: "msg_q",
    streamId: "stream_1",
    authorName: "Ada",
    authorId: "usr_ada",
    actorType: "user",
    snippet: "quoted words",
    version: null,
    range: null,
  }

  beforeEach(() => {
    spyOnExport(hooksModule, "useDraftComposer").mockReturnValue(realUseDraftComposer as never)
    vi.spyOn(draftMessageModule, "useDraftMessage").mockReturnValue({
      isLoaded: true,
      contentJson: savedDraft,
      attachments: [],
      contextRefs: [],
      loadedDraftId: "draft_1",
      saveDraft: vi.fn().mockResolvedValue(null),
      saveDraftDebounced: vi.fn(),
      cancelPendingSave: vi.fn(),
      addAttachment: vi.fn(),
      removeAttachment: vi.fn(),
      clearDraft: vi.fn(),
      resolveDraft: vi.fn(),
    } as unknown as ReturnType<typeof draftMessageModule.useDraftMessage>)
    vi.spyOn(attachmentsModule, "useAttachments").mockReturnValue({
      pendingAttachments: [],
      getPendingAttachmentsSnapshot: () => [],
      fileInputRef: { current: null },
      handleFileSelect: vi.fn(),
      removeAttachment: vi.fn(),
      cancelUpload: vi.fn(),
      uploadedIds: [],
      isUploading: false,
      isReserving: false,
      hasFailed: false,
      clear: vi.fn(),
      forget: vi.fn(),
      restore: vi.fn(),
    } as unknown as ReturnType<typeof attachmentsModule.useAttachments>)
  })

  it("should keep the saved draft and append the quote when the draft hydrates after the quote arrives", async () => {
    const onQuoteConsumed = vi.fn()
    render(<Anchored>{form({ pendingQuote: quote, onQuoteConsumed })}</Anchored>)

    await waitFor(() => expect(onQuoteConsumed).toHaveBeenCalled())

    const content = (editorSpy.mock.calls.at(-1)![0] as MessageComposerProps).content
    expect(content?.content).toEqual([
      savedDraft.content![0],
      expect.objectContaining({ type: "quoteReply", attrs: expect.objectContaining({ messageId: "msg_q" }) }),
      { type: "paragraph" },
    ])
  })
})

import type { ReactElement, ReactNode } from "react"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"
import { toast } from "sonner"
import { accountStorageKey } from "@/lib/account-storage"
import { render, renderHook, screen, userEvent, waitFor, spyOnExport, act } from "@/test"
import { ShareErrorCodes, StreamTypes } from "@threahq/types"
import { ApiError } from "@/api/client"
// eslint-disable-next-line no-restricted-imports -- the pile test resets the real draft tables it reads
import { db } from "@/db"
import * as composerModule from "@/components/composer"
import * as commandSendModule from "@/components/composer/use-composer-command-send"
import * as connectionStatusModule from "@/components/layout/connection-status"
import * as contextsModule from "@/contexts"
import * as referenceAudienceModule from "@/hooks/use-reference-audience"
import * as currentUserModule from "@/hooks/use-current-workspace-user-id"
import * as e2eSessionStore from "@/stores/e2e-session-store"
import { useDraftComposer as realUseDraftComposer } from "@/hooks/use-draft-composer"
import { useStashComposer as realUseStashComposer } from "@/hooks/use-stash-composer"
import { upsertLoadedDraft } from "@/hooks/use-draft-message"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { NEW_MESSAGE_DRAFT_KEY } from "@/lib/board/draft-keys"
import * as composePaneModule from "@/components/composer/compose-pane"
import * as hooksModule from "@/hooks"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as conversationsModule from "@/hooks/use-conversations"
import * as scopeDraftPreviewModule from "@/hooks/use-scope-draft-preview"
import * as pointerModule from "@/hooks/use-pointer"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as inputModeModule from "@/hooks/use-input-mode"
import { createMockStream } from "@/test/fixtures"
import {
  readTargetMru,
  readDraftTarget,
  readDraftType,
  writeDraftTarget,
  writeDraftType,
} from "@/lib/board-target-store"
import { NEW_SCRATCHPAD } from "@/lib/board-post-target"
import { closeCompose, useComposeOverlay } from "@/stores/compose-overlay-store"
import { NewMessageOverlay, useNewMessage } from "./new-message-composer"
import type { MessageComposerProps } from "@/components/composer"

const WS = "workspace_1"
const EMPTY_DOC = { type: "doc", content: [] }
const channel = createMockStream({
  id: "stream_c1",
  type: StreamTypes.CHANNEL,
  displayName: "General",
  slug: "general",
})

const EditorStub = (props: MessageComposerProps) => (
  <div>
    <span data-testid="placeholder">{props.placeholder}</span>
    <button type="button" data-testid="stub-send" disabled={!props.canSubmit} onClick={() => props.onSubmit()}>
      send
    </button>
  </div>
)

function draftComposerStub() {
  return {
    content: EMPTY_DOC,
    isLoaded: true,
    setContent: vi.fn(),
    canSend: true,
    pendingAttachments: [],
    getPendingAttachmentsSnapshot: () => [],
    setIsSending: vi.fn(),
    resolveDraft: vi.fn().mockResolvedValue(undefined),
    clearAttachments: vi.fn(),
    handleContentChange: vi.fn(),
    handleRemoveAttachment: vi.fn(),
    handleCancelAttachmentUpload: vi.fn(),
    fileInputRef: { current: null },
    handleFileSelect: vi.fn(),
    uploadFile: vi.fn(),
    imageCount: 0,
    isSending: false,
    hasFailed: false,
    flushDraft: vi.fn().mockResolvedValue(undefined),
  }
}

let mutateAsync: ReturnType<typeof vi.fn>
let sendMessage: ReturnType<typeof vi.fn>
let scheduleMutateAsync: ReturnType<typeof vi.fn>
let planSend: ReturnType<typeof vi.fn>
let dispatchCommand: ReturnType<typeof vi.fn>
let commandStreamIds: Array<string | undefined>
let composer: ReturnType<typeof draftComposerStub>
let composerProps: ReturnType<typeof vi.fn>

const lastComposerProps = () => composerProps.mock.calls.at(-1)![0] as MessageComposerProps

let paneIds: string[]

function renderOverlay(props: Partial<Parameters<typeof NewMessageOverlay>[0]> = {}, route = "/") {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <NewMessageOverlay workspaceId={WS} open onOpenChange={vi.fn()} {...props} />
    </MemoryRouter>
  )
}

beforeEach(() => {
  localStorage.clear()
  closeCompose()
  Element.prototype.scrollIntoView ??= () => {}
  composerProps = vi.fn(EditorStub)
  spyOnExport(composerModule, "MessageComposer").mockReturnValue(composerProps as never)
  composer = draftComposerStub()
  spyOnExport(hooksModule, "useDraftComposer").mockReturnValue((() => composer) as never)
  sendMessage = vi.fn().mockResolvedValue({})
  spyOnExport(hooksModule, "useStreamOrDraft").mockReturnValue((() => ({ sendMessage })) as never)
  vi.spyOn(mentionablesModule, "useMentionStreamContext").mockReturnValue(undefined as never)
  mutateAsync = vi.fn().mockResolvedValue("conv_1")
  vi.spyOn(conversationsModule, "useCreateBoardPost").mockReturnValue({ mutateAsync, isPending: false } as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([channel] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreamMemberships").mockReturnValue([{ streamId: channel.id }] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue(undefined as never)
  vi.spyOn(inputModeModule, "useInputMode").mockReturnValue("mouse")
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({ preferences: undefined } as never)
  vi.spyOn(connectionStatusModule, "useConnectionState").mockReturnValue("connected")
  paneIds = []
  vi.spyOn(contextsModule, "usePanel").mockImplementation(
    () => ({ layout: { columns: [[{ ids: paneIds, active: paneIds[0] ?? "" }]] }, closeTab: vi.fn() }) as never
  )
  vi.spyOn(referenceAudienceModule, "useReferenceAudience").mockReturnValue({
    sendWarning: null,
    audienceByStreamId: new Map(),
    awaitSendWarning: null,
  } as never)
  scheduleMutateAsync = vi.fn().mockResolvedValue(undefined)
  spyOnExport(hooksModule, "useScheduleMessage").mockReturnValue((() => ({
    mutateAsync: scheduleMutateAsync,
  })) as never)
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
  spyOnExport(hooksModule, "useStashComposer").mockReturnValue((() => ({
    drafts: [],
    originByDraftId: new Map(),
    setPileOpen: vi.fn(),
    handleStashDraft: vi.fn(),
    handleRestoreStashed: vi.fn(),
    handleDeleteStashed: vi.fn(),
  })) as never)
  spyOnExport(hooksModule, "useDecryptedDraftPreviews").mockReturnValue((() => new Map()) as never)
  spyOnExport(hooksModule, "useStashedDraftOrigins").mockReturnValue((() => new Map()) as never)
})

describe("NewMessageOverlay — New topic", () => {
  it("posts to the picked target as a new topic, then promotes it into the MRU and clears the draft settings + closes", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "topic")
    const onOpenChange = vi.fn()
    const onPosted = vi.fn()

    renderOverlay({ onOpenChange, onPosted })

    expect(screen.getByRole("combobox")).toHaveTextContent("general")
    expect(screen.getByTestId("placeholder")).toHaveTextContent("Write a post…")

    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ target: { type: "stream", streamId: channel.id } })
      )
    )
    expect(sendMessage).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onPosted).toHaveBeenCalledWith("conv_1")
    expect(readTargetMru(WS)).toEqual([channel.id])
    expect(readDraftTarget(WS)).toBe("")
  })

  it("scopes the command palette to the picked stream, and to no stream for a new-stream target", () => {
    writeDraftTarget(WS, channel.id)
    const { unmount } = renderOverlay()
    expect({ commandStreamId: lastComposerProps().commandStreamId, streamId: lastComposerProps().streamId }).toEqual({
      commandStreamId: channel.id,
      streamId: channel.id,
    })
    unmount()

    writeDraftTarget(WS, NEW_SCRATCHPAD)
    renderOverlay()
    expect(lastComposerProps().commandStreamId).toBeNull()
  })

  it("seeds from a persisted in-progress draft target and treats a draft saved before the type existed as a topic", () => {
    localStorage.setItem(accountStorageKey(`board:new-post:target:${WS}`)!, channel.id)
    renderOverlay()
    expect(screen.getByRole("combobox")).toHaveTextContent("general")
    expect(screen.getByRole("radio", { name: "New topic" })).toHaveAttribute("aria-checked", "true")
  })

  it("does not re-seed the target from the MRU on reopen — a fresh message always starts unpicked", async () => {
    const { rerender } = renderOverlay({ open: false })
    localStorage.setItem(accountStorageKey(`board:post-target-mru:${WS}`)!, JSON.stringify([channel.id]))
    rerender(
      <MemoryRouter>
        <NewMessageOverlay workspaceId={WS} open onOpenChange={vi.fn()} />
      </MemoryRouter>
    )
    expect(await screen.findByTestId("stub-send")).toBeDisabled()
    expect(screen.getByRole("combobox")).not.toHaveTextContent("general")
  })
})

describe("NewMessageOverlay — Message", () => {
  it("sends through the stream's own send owner with no conversation directive and confirms with an Open toast", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    const success = vi.spyOn(toast, "success").mockReturnValue("t" as never)
    const onOpenChange = vi.fn()
    const onPosted = vi.fn()

    renderOverlay({ onOpenChange, onPosted })
    expect(screen.getByTestId("placeholder")).toHaveTextContent("Write a message…")

    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
    const input = sendMessage.mock.calls[0]![0] as Record<string, unknown>
    expect(input).toMatchObject({ contentJson: EMPTY_DOC })
    expect("conversation" in input).toBe(false)
    expect(mutateAsync).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onPosted).not.toHaveBeenCalled()
    expect(success).toHaveBeenCalledWith(
      "Sent to #general",
      expect.objectContaining({ action: expect.objectContaining({ label: "Open" }) })
    )
    expect(readDraftTarget(WS)).toBe("")
  })

  it.each([
    { where: "the main route", route: `/w/${WS}/s/${channel.id}`, panes: [] },
    { where: "an open pane", route: "/", panes: [channel.id] },
  ])("stays quiet when the target stream is already in view in $where", async (c) => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    paneIds = c.panes
    const success = vi
      .spyOn(toast, "success")
      .mockClear()
      .mockReturnValue("t" as never)
    const info = vi
      .spyOn(toast, "info")
      .mockClear()
      .mockReturnValue("t" as never)

    renderOverlay({}, c.route)
    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(composer.clearAttachments).toHaveBeenCalled())
    expect(success).not.toHaveBeenCalled()
    expect(info).not.toHaveBeenCalled()
  })

  it("says the message is queued, not sent, while offline", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    vi.spyOn(connectionStatusModule, "useConnectionState").mockReturnValue("offline")
    const success = vi
      .spyOn(toast, "success")
      .mockClear()
      .mockReturnValue("t" as never)
    const info = vi
      .spyOn(toast, "info")
      .mockClear()
      .mockReturnValue("t" as never)

    renderOverlay()
    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() =>
      expect(info).toHaveBeenCalledWith(
        "Queued for #general",
        expect.objectContaining({ action: expect.objectContaining({ label: "Open" }) })
      )
    )
    expect(success).not.toHaveBeenCalled()
  })

  it("keeps the content and the draft settings and shows the failure inline when the send fails", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    sendMessage.mockRejectedValueOnce(new Error("offline"))
    const onOpenChange = vi.fn()

    renderOverlay({ onOpenChange })
    await userEvent.click(screen.getByTestId("stub-send"))

    expect(await screen.findByText("Couldn't send the message. Please try again.")).toBeInTheDocument()
    expect(composer.setContent).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(readDraftTarget(WS)).toBe(channel.id)
    expect(readDraftType(WS)).toBe("message")
  })
})

describe("NewMessageOverlay — stream composer parity", () => {
  type ScheduleTrigger = ReactElement<{ onSchedule: (when: Date) => Promise<void> }>
  const when = new Date("2030-01-02T10:00:00.000Z")

  it("passes the send mode preference through to the composer", () => {
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: { messageSendMode: "cmdEnter" },
    } as never)
    renderOverlay()
    expect(lastComposerProps().messageSendMode).toBe("cmdEnter")
  })

  it("offers scheduling only when an existing stream is the target", () => {
    const { unmount } = renderOverlay()
    expect(lastComposerProps().scheduledMessagesTrigger).toBeUndefined()
    unmount()

    writeDraftTarget(WS, NEW_SCRATCHPAD)
    const scratchpad = renderOverlay()
    expect(lastComposerProps().scheduledMessagesTrigger).toBeUndefined()
    expect(lastComposerProps().scheduledMessagesTriggerFab).toBeUndefined()
    scratchpad.unmount()

    writeDraftTarget(WS, channel.id)
    renderOverlay()
    expect(lastComposerProps().scheduledMessagesTrigger).toBeDefined()
    expect(lastComposerProps().scheduledMessagesTriggerFab).toBeDefined()
  })

  it.each([
    { type: "message" as const, conversation: undefined },
    { type: "topic" as const, conversation: { intent: "new" } },
  ])("schedules a $type into the stream with conversation $conversation, then resets and closes", async (c) => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, c.type)
    vi.spyOn(toast, "success").mockReturnValue("t" as never)
    const onOpenChange = vi.fn()
    renderOverlay({ onOpenChange })

    await act(() => (lastComposerProps().scheduledMessagesTrigger as ScheduleTrigger).props.onSchedule(when))

    expect(scheduleMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ streamId: channel.id, scheduledFor: when.toISOString(), conversation: c.conversation })
    )
    expect(sendMessage).not.toHaveBeenCalled()
    expect(mutateAsync).not.toHaveBeenCalled()
    expect(composer.resolveDraft).toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(readDraftTarget(WS)).toBe("")
  })

  it("dispatches a slash command against the selected stream instead of sending, then closes", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "topic")
    const plan = { kind: "command", commandName: "remind", clientActionId: null, commandMarkdown: "/remind" }
    planSend.mockReturnValue(plan)
    const onOpenChange = vi.fn()
    renderOverlay({ onOpenChange })

    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(dispatchCommand).toHaveBeenCalledWith(plan, null))
    expect(commandStreamIds).toContain(channel.id)
    expect(sendMessage).not.toHaveBeenCalled()
    expect(mutateAsync).not.toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it("does not plan commands for a new-stream target", async () => {
    writeDraftTarget(WS, NEW_SCRATCHPAD)
    renderOverlay()

    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(mutateAsync).toHaveBeenCalled())
    expect(planSend).not.toHaveBeenCalled()
    expect(commandStreamIds.at(-1)).toBeUndefined()
  })

  it("holds a send that needs privacy confirmation, then resends it confirmed", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "topic")
    mutateAsync.mockRejectedValueOnce(new ApiError(409, ShareErrorCodes.PRIVACY_CONFIRMATION_REQUIRED, "Confirm"))
    const warning = vi.spyOn(toast, "warning").mockReturnValue("t" as never)
    const onOpenChange = vi.fn()
    renderOverlay({ onOpenChange })

    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(warning).toHaveBeenCalled())
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(composer.setContent).not.toHaveBeenCalled()
    const options = warning.mock.calls.at(-1)![1] as unknown as { action: { onClick: () => void } }

    act(() => options.action.onClick())

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2))
    expect(mutateAsync.mock.calls[1]![0]).toMatchObject({ confirmedPrivacyWarning: true })
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })
})

describe("NewMessageOverlay — saved drafts pile (real data layer)", () => {
  const BODY = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "stash me" }] }] }

  beforeEach(async () => {
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
    vi.spyOn(currentUserModule, "useCurrentWorkspaceUserId").mockReturnValue(null)
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue({ status: "locked" } as never)
    spyOnExport(hooksModule, "useDraftComposer").mockReturnValue(realUseDraftComposer)
    spyOnExport(hooksModule, "useStashComposer").mockReturnValue(realUseStashComposer)
  })

  it("stashes the draft into its pile, clearing the editor, and restores it back", async () => {
    const stashed = await upsertLoadedDraft(WS, NEW_MESSAGE_DRAFT_KEY, { contentJson: BODY, attachments: [] })
    await seedDraftCacheFromIdb(WS)
    renderOverlay()
    await waitFor(() => expect(lastComposerProps().content).toEqual(BODY))

    await act(async () => {
      lastComposerProps().onStashDraft!()
    })

    await waitFor(() => expect(lastComposerProps().stashedDrafts!.drafts.map((d) => d.id)).toEqual([stashed.id]))
    await waitFor(() => expect(lastComposerProps().content).not.toEqual(BODY))

    await act(async () => {
      await lastComposerProps().stashedDrafts!.onRestore(stashed.id)
    })

    await waitFor(() => expect(lastComposerProps().content).toEqual(BODY))
    expect(lastComposerProps().stashedDrafts!.drafts).toEqual([])
  })
})

describe("NewMessageOverlay — type switch", () => {
  it("switches type by keyboard and persists it with the draft", async () => {
    writeDraftTarget(WS, channel.id)
    renderOverlay()

    expect(screen.getByRole("radiogroup", { name: "Message type" })).toBeInTheDocument()
    screen.getByRole("radio", { name: "New topic" }).focus()
    await userEvent.keyboard("{ArrowLeft}{Enter}")

    expect(screen.getByRole("radio", { name: "Message" })).toHaveAttribute("aria-checked", "true")
    expect(readDraftType(WS)).toBe("message")
  })

  it("is hidden for New scratchpad / New quick note targets, which always start a new stream", async () => {
    writeDraftTarget(WS, NEW_SCRATCHPAD)
    writeDraftType(WS, "message")
    renderOverlay()

    expect(screen.queryByRole("radiogroup", { name: "Message type" })).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId("stub-send"))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ target: { type: "newScratchpad", companionMode: "on" } })
      )
    )
    expect(sendMessage).not.toHaveBeenCalled()
  })
})

describe("useNewMessage", () => {
  function LocationProbe() {
    return <span data-testid="location">{useLocation().search}</span>
  }

  function setup({ hasDraft, expandHref }: { hasDraft: boolean; expandHref?: string }) {
    vi.spyOn(scopeDraftPreviewModule, "useBoardDraftsReady").mockReturnValue(true)
    vi.spyOn(scopeDraftPreviewModule, "useScopeDraftPreview").mockReturnValue(
      hasDraft ? ({ draftId: "d1", preview: "hi", attachmentCount: 0, isCheckedOut: true } as never) : null
    )
    vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(!expandHref)
    vi.spyOn(composePaneModule, "useComposePaneLinks").mockReturnValue({ expandHref, sideHref: expandHref })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter>
        {children}
        <LocationProbe />
      </MemoryRouter>
    )
    return renderHook(() => ({ newMessage: useNewMessage(WS), overlay: useComposeOverlay() }), { wrapper })
  }

  it("seeds target and type into an empty draft, then opens the sheet", () => {
    const { result } = setup({ hasDraft: false })
    act(() => result.current.newMessage.open({ target: channel.id, type: "message" }))
    expect(readDraftTarget(WS)).toBe(channel.id)
    expect(readDraftType(WS)).toBe("message")
    expect(result.current.overlay.open).toBe(true)
  })

  it("keeps a non-empty draft's own target and type", () => {
    writeDraftTarget(WS, "stream_other")
    writeDraftType(WS, "message")
    const { result } = setup({ hasDraft: true })
    act(() => result.current.newMessage.open({ target: channel.id, type: "topic" }))
    expect(readDraftTarget(WS)).toBe("stream_other")
    expect(readDraftType(WS)).toBe("message")
    expect(result.current.overlay.open).toBe(true)
  })

  it("writes the options before navigating to the focused pane", () => {
    const { result } = setup({ hasDraft: false, expandHref: "/?panel=compose" })
    act(() => result.current.newMessage.open({ type: "message" }))
    expect(readDraftType(WS)).toBe("message")
    expect(result.current.overlay.open).toBe(false)
    expect(screen.getByTestId("location")).toHaveTextContent("?panel=compose")
  })

  it("asks the sheet to focus its editor only when opened with focus, and again on each focus open", () => {
    const { result } = setup({ hasDraft: false })
    act(() => result.current.newMessage.open({ type: "message" }))
    const tapped = result.current.overlay.focusRequest
    act(() => result.current.newMessage.open({ focus: true }))
    const first = result.current.overlay.focusRequest
    act(() => result.current.newMessage.open({ focus: true }))
    expect({ tapped, firstIsSet: first > 0, refocused: result.current.overlay.focusRequest !== first }).toEqual({
      tapped: 0,
      firstIsSet: true,
      refocused: true,
    })
  })
})

describe("NewMessageOverlay — focus request", () => {
  function renderWithFocusSpy(focusRequest: number) {
    const focus = vi.fn()
    composerProps.mockImplementation((props: MessageComposerProps) => {
      if (props.composerRef) props.composerRef.current = { focus } as never
      return EditorStub(props)
    })
    const view = renderOverlay({ focusRequest })
    return { focus, view }
  }

  it("leaves the editor unfocused on a plain open", () => {
    expect(renderWithFocusSpy(0).focus).not.toHaveBeenCalled()
  })

  it("focuses the editor for each new focus request", () => {
    const { focus, view } = renderWithFocusSpy(1)
    view.rerender(
      <MemoryRouter>
        <NewMessageOverlay workspaceId={WS} open focusRequest={2} onOpenChange={vi.fn()} />
      </MemoryRouter>
    )
    expect(focus).toHaveBeenCalledTimes(2)
  })
})

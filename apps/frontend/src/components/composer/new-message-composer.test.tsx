import type { ReactElement, ReactNode } from "react"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useNavigationType } from "react-router-dom"
import { toast } from "sonner"
import { accountStorageKey } from "@/lib/account-storage"
import { render, renderHook, screen, userEvent, waitFor, spyOnExport, act } from "@/test"
import { ShareErrorCodes, StreamTypes } from "@threahq/types"
import { ApiError } from "@/api/client"
// eslint-disable-next-line no-restricted-imports -- the real-data-layer tests reset and read the draft tables directly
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
import * as draftEmptyStateModule from "@/components/timeline/draft-empty-state"
import * as hooksModule from "@/hooks"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as scopeDraftPreviewModule from "@/hooks/use-scope-draft-preview"
import * as pointerModule from "@/hooks/use-pointer"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as postedStoreModule from "@/stores/board-flash-store"
import { UNFILTERED_BOARD, boardViewKey } from "@/lib/board/filter-state"
import { loadBoardPlace, saveBoardPlace } from "@/lib/board/place-storage"
import { createMockStream } from "@/test/fixtures"
import {
  readTargetMru,
  readDraftTarget,
  readDraftType,
  writeDraftTarget,
  writeDraftType,
} from "@/lib/board-target-store"
import { NewMessageComposer } from "./new-message-composer"
import { useNewMessage } from "./use-new-message"
import type { MessageComposerProps } from "@/components/composer"

const WS = "workspace_1"
const PAGE = `/w/${WS}/new`
const EMPTY_DOC = { type: "doc", content: [] }
const channel = createMockStream({
  id: "stream_c1",
  type: StreamTypes.CHANNEL,
  displayName: "General",
  slug: "general",
})
const CHANNEL_PAGE = `/w/${WS}/s/${channel.id}`
const NEW_SCRATCHPAD_ID = "draft_new"

const EditorStub = (props: MessageComposerProps) => (
  <div data-testid={props.expanded ? "expanded-editor" : "docked-editor"}>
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
    restoreUnsent: vi.fn((unsent: unknown[]) => unsent[0]),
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

let sendMessage: ReturnType<typeof vi.fn>
let scheduleMutateAsync: ReturnType<typeof vi.fn>
let planSend: ReturnType<typeof vi.fn>
let dispatchCommand: ReturnType<typeof vi.fn>
let createScratchpad: ReturnType<typeof vi.fn>
let deleteScratchpad: ReturnType<typeof vi.fn>
let answeredBy: string | undefined
let commandStreamIds: Array<string | undefined>
let composer: ReturnType<typeof draftComposerStub>
let composerProps: ReturnType<typeof vi.fn>

const lastComposerProps = () => composerProps.mock.calls.at(-1)![0] as MessageComposerProps

function LocationProbe() {
  const location = useLocation()
  return (
    <span data-testid="location" data-navigation={useNavigationType()}>
      {location.pathname}
      {location.search}
    </span>
  )
}

function LeaveButton() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => navigate(`/w/${WS}/drafts`)}>
      leave
    </button>
  )
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[PAGE]}>
      <Routes>
        <Route path="/w/:workspaceId/new" element={<NewMessageComposer workspaceId={WS} />} />
        <Route path="*" element={null} />
      </Routes>
      <LocationProbe />
      <LeaveButton />
    </MemoryRouter>
  )
}

async function expectLandedIn(path: string) {
  await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent(path))
  expect(screen.getByTestId("location")).toHaveAttribute("data-navigation", "REPLACE")
}

function expectStillOnPage() {
  expect(screen.getByTestId("location")).toHaveTextContent(PAGE)
}

beforeEach(() => {
  localStorage.clear()
  Element.prototype.scrollIntoView ??= () => {}
  composerProps = vi.fn(EditorStub)
  spyOnExport(composerModule, "MessageComposer").mockReturnValue(composerProps as never)
  composer = draftComposerStub()
  spyOnExport(hooksModule, "useDraftComposer").mockReturnValue((() => composer) as never)
  spyOnExport(hooksModule, "useComposerHeightPublish").mockReturnValue((() => () => {}) as never)
  spyOnExport(hooksModule, "useIsMobile").mockReturnValue((() => false) as never)
  const draftScratchpads = new Map<string, { id: string; companionMode: string }>()
  createScratchpad = vi.fn(async (companionMode: string) => {
    draftScratchpads.set(NEW_SCRATCHPAD_ID, { id: NEW_SCRATCHPAD_ID, companionMode })
    return NEW_SCRATCHPAD_ID
  })
  deleteScratchpad = vi.fn(async (id: string) => void draftScratchpads.delete(id))
  spyOnExport(hooksModule, "useDraftScratchpads").mockReturnValue((() => ({
    createScratchpad,
    deleteScratchpad,
    getScratchpad: (id: string) => draftScratchpads.get(id),
  })) as never)
  answeredBy = "Ariadne"
  spyOnExport(draftEmptyStateModule, "useDraftAgentSentence").mockReturnValue((() => ({ answeredBy })) as never)
  spyOnExport(draftEmptyStateModule, "DraftAgentInlinePicker").mockReturnValue((() => (
    <span data-testid="agent-picker">{answeredBy}</span>
  )) as never)
  spyOnExport(draftEmptyStateModule, "DraftAgentTuning").mockReturnValue((() => (
    <span data-testid="agent-tuning" />
  )) as never)
  sendMessage = vi.fn().mockResolvedValue({})
  spyOnExport(hooksModule, "useStreamOrDraft").mockReturnValue((() => ({ sendMessage })) as never)
  vi.spyOn(mentionablesModule, "useMentionStreamContext").mockReturnValue(undefined as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([channel] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue([] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreamMemberships").mockReturnValue([{ streamId: channel.id }] as never)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockReturnValue(undefined as never)
  vi.spyOn(inputModeModule, "useInputMode").mockReturnValue("mouse")
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({ preferences: undefined } as never)
  vi.spyOn(connectionStatusModule, "useConnectionState").mockReturnValue("connected")
  vi.spyOn(contextsModule, "usePanel").mockReturnValue({ inFirstColumn: true } as never)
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

describe("NewMessageComposer — page layout", () => {
  it("reads as Write to <stream> as <type>, with the composer docked and collapsed", () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    renderPage()

    expect({
      target: screen.getByRole("combobox", { name: "Destination" }).textContent,
      type: screen.getByRole("combobox", { name: "Message type" }).textContent,
      docked: !!screen.queryByTestId("docked-editor"),
      expanded: !!screen.queryByTestId("expanded-editor"),
    }).toEqual({ target: "#general", type: "a message", docked: true, expanded: false })
  })

  it("asks for a stream when none is picked yet, even with recent targets", () => {
    localStorage.setItem(accountStorageKey(`board:post-target-mru:${WS}`)!, JSON.stringify([channel.id]))
    renderPage()
    expect(screen.getByRole("combobox", { name: "Destination" })).toHaveTextContent("pick a stream")
    expect(screen.getByTestId("stub-send")).toBeDisabled()
  })

  it("seeds from a persisted in-progress draft target and treats a draft saved before the type existed as a topic", () => {
    localStorage.setItem(accountStorageKey(`board:new-post:target:${WS}`)!, channel.id)
    renderPage()
    expect(screen.getByRole("combobox", { name: "Destination" })).toHaveTextContent("#general")
    expect(screen.getByRole("combobox", { name: "Message type" })).toHaveTextContent("a new topic")
  })

  it("switches the type from the inline select and persists it with the draft", async () => {
    writeDraftTarget(WS, channel.id)
    renderPage()

    await userEvent.click(screen.getByRole("combobox", { name: "Message type" }))
    await userEvent.click(await screen.findByRole("option", { name: "Message" }))

    expect(readDraftType(WS)).toBe("message")
    expect(screen.getByRole("combobox", { name: "Message type" })).toHaveTextContent("a message")
  })

  it("expands the editor in place and collapses back to the docked composer", () => {
    renderPage()
    act(() => lastComposerProps().onExpandClick!())
    expect(screen.queryByTestId("docked-editor")).toBeNull()
    act(() => lastComposerProps().onCollapse!())
    expect(screen.getByTestId("docked-editor")).toBeInTheDocument()
  })

  it("scopes the command palette to the picked stream, and to no stream without one", () => {
    const { unmount } = renderPage()
    expect(lastComposerProps().commandStreamId).toBeNull()
    unmount()

    writeDraftTarget(WS, channel.id)
    renderPage()
    expect({ commandStreamId: lastComposerProps().commandStreamId, streamId: lastComposerProps().streamId }).toEqual({
      commandStreamId: channel.id,
      streamId: channel.id,
    })
  })
})

describe("NewMessageComposer — New topic", () => {
  it("posts a new topic, clears the draft settings, lands in the stream, then reveals it on the board", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "topic")
    const posted = vi.spyOn(postedStoreModule, "notifyComposePosted")
    renderPage()
    expect(screen.getByTestId("placeholder")).toHaveTextContent("Write a post…")

    await userEvent.click(screen.getByTestId("stub-send"))

    await expectLandedIn(CHANNEL_PAGE)
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ conversation: { intent: "new" } }))
    expect(posted).toHaveBeenCalledWith()
    expect(readTargetMru(WS)).toEqual([channel.id])
    expect(readDraftTarget(WS)).toBe("")
  })

  it("has the Board open at the top, where the post is, by the time it lands", async () => {
    const view = boardViewKey("page", { ...UNFILTERED_BOARD, lens: "mine" })
    const cards = [{ id: "conv_old", placedMs: 1, offsetPx: 0 }]
    saveBoardPlace(WS, view, { cards, settledMs: 1, unseen: [], unseenDismissed: false })
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "topic")
    renderPage()

    await userEvent.click(screen.getByTestId("stub-send"))

    await expectLandedIn(CHANNEL_PAGE)
    expect(loadBoardPlace(WS, view)).toBeNull()
  })
})

describe("NewMessageComposer — leaving mid-send", () => {
  it.each([
    { type: "message" as const, pending: () => sendMessage },
    { type: "topic" as const, pending: () => sendMessage },
  ])("clears the sent $type's draft but leaves the user where they went", async (c) => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, c.type)
    let finishSend!: (value: unknown) => void
    c.pending().mockReturnValueOnce(new Promise((resolve) => (finishSend = resolve)))
    const posted = vi.spyOn(postedStoreModule, "notifyComposePosted").mockClear()
    renderPage()

    await userEvent.click(screen.getByTestId("stub-send"))
    await userEvent.click(screen.getByRole("button", { name: "leave" }))
    await act(async () => finishSend("conv_1"))

    await waitFor(() => expect(composer.resolveDraft).toHaveBeenCalled())
    expect(screen.getByTestId("location")).toHaveTextContent(`/w/${WS}/drafts`)
    expect(readDraftTarget(WS)).toBe("")
    expect(posted).not.toHaveBeenCalled()
  })
})

describe("NewMessageComposer — Message", () => {
  it("sends through the stream's own send owner with no conversation directive and lands there without a toast", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    const success = vi.spyOn(toast, "success")
    renderPage()
    expect(screen.getByTestId("placeholder")).toHaveTextContent("Write a message…")

    await userEvent.click(screen.getByTestId("stub-send"))

    await expectLandedIn(CHANNEL_PAGE)
    const input = sendMessage.mock.calls[0]![0] as Record<string, unknown>
    expect(input).toMatchObject({ contentJson: EMPTY_DOC })
    expect("conversation" in input).toBe(false)
    expect(success).not.toHaveBeenCalled()
    expect(readDraftTarget(WS)).toBe("")
  })

  it("lands in the stream after queueing the message while offline", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    vi.spyOn(connectionStatusModule, "useConnectionState").mockReturnValue("offline")
    const info = vi.spyOn(toast, "info")
    renderPage()
    expect(screen.getByTestId("placeholder")).toHaveTextContent("Type a message (sent when back online)")

    await userEvent.click(screen.getByTestId("stub-send"))

    await expectLandedIn(CHANNEL_PAGE)
    expect(info).not.toHaveBeenCalled()
  })

  it("keeps the content, the draft settings and the page, and shows the failure inline when the send fails", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    sendMessage.mockRejectedValueOnce(new Error("offline"))
    renderPage()

    await userEvent.click(screen.getByTestId("stub-send"))

    expect(await screen.findByText("Couldn't send the message. Please try again.")).toBeInTheDocument()
    expect(composer.restoreUnsent).toHaveBeenCalledWith([EMPTY_DOC])
    expectStillOnPage()
    expect(readDraftTarget(WS)).toBe(channel.id)
    expect(readDraftType(WS)).toBe("message")
  })
})

describe("NewMessageComposer — stream composer parity", () => {
  type ScheduleTrigger = ReactElement<{ onSchedule: (when: Date) => Promise<void> }>
  const when = new Date("2030-01-02T10:00:00.000Z")

  it("passes the send mode preference through to the composer", () => {
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: { messageSendMode: "cmdEnter" },
    } as never)
    renderPage()
    expect(lastComposerProps().messageSendMode).toBe("cmdEnter")
  })

  it("offers scheduling only once a stream is the target", () => {
    const { unmount } = renderPage()
    expect(lastComposerProps().scheduledMessagesTrigger).toBeUndefined()
    expect(lastComposerProps().scheduledMessagesTriggerFab).toBeUndefined()
    unmount()

    writeDraftTarget(WS, channel.id)
    renderPage()
    expect(lastComposerProps().scheduledMessagesTrigger).toBeDefined()
    expect(lastComposerProps().scheduledMessagesTriggerFab).toBeDefined()
  })

  it.each([
    { type: "message" as const, conversation: undefined },
    { type: "topic" as const, conversation: { intent: "new" } },
  ])("schedules a $type into the stream with conversation $conversation, then lands there", async (c) => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, c.type)
    renderPage()

    await act(() => (lastComposerProps().scheduledMessagesTrigger as ScheduleTrigger).props.onSchedule(when))

    expect(scheduleMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ streamId: channel.id, scheduledFor: when.toISOString(), conversation: c.conversation })
    )
    expect(sendMessage).not.toHaveBeenCalled()
    expect(composer.resolveDraft).toHaveBeenCalled()
    await expectLandedIn(CHANNEL_PAGE)
    expect(readDraftTarget(WS)).toBe("")
  })

  it("dispatches a slash command against the selected stream instead of sending, then lands there", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "topic")
    const plan = { kind: "command", commandName: "remind", clientActionId: null, commandMarkdown: "/remind" }
    planSend.mockReturnValue(plan)
    renderPage()

    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(dispatchCommand).toHaveBeenCalledWith(plan, null))
    expect(commandStreamIds).toContain(channel.id)
    expect(sendMessage).not.toHaveBeenCalled()
    await expectLandedIn(CHANNEL_PAGE)
  })

  it("holds a send that needs privacy confirmation, then resends it confirmed", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "topic")
    sendMessage.mockRejectedValueOnce(new ApiError(409, ShareErrorCodes.PRIVACY_CONFIRMATION_REQUIRED, "Confirm"))
    const warning = vi.spyOn(toast, "warning").mockReturnValue("t" as never)
    renderPage()

    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(warning).toHaveBeenCalled())
    expectStillOnPage()
    expect(composer.restoreUnsent).toHaveBeenCalledWith([EMPTY_DOC])
    const options = warning.mock.calls.at(-1)![1] as unknown as { action: { onClick: () => void } }

    act(() => options.action.onClick())

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2))
    expect(sendMessage.mock.calls[1]![0]).toMatchObject({ confirmedPrivacyWarning: true })
    await expectLandedIn(CHANNEL_PAGE)
  })
})

describe("NewMessageComposer — real data layer", () => {
  const BODY = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "carry me" }] }] }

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
    renderPage()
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

  it("keeps text typed while the send is in flight as the next draft", async () => {
    const later = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "and then" }] }] }
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    let land = () => {}
    sendMessage.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)))
    await upsertLoadedDraft(WS, NEW_MESSAGE_DRAFT_KEY, { contentJson: BODY, attachments: [] })
    await seedDraftCacheFromIdb(WS)
    renderPage()
    await waitFor(() => expect(lastComposerProps().content).toEqual(BODY))

    await userEvent.click(screen.getByTestId("stub-send"))
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    act(() => lastComposerProps().onContentChange(later))
    await act(async () => land())
    await expectLandedIn(CHANNEL_PAGE)

    await waitFor(async () => {
      const loaded = await db.composerLoaded.get([WS, NEW_MESSAGE_DRAFT_KEY])
      const draft = loaded?.draftId ? await db.drafts.get(loaded.draftId) : undefined
      expect(draft?.contentJson).toEqual(later)
    })
  })
})

describe("NewMessageComposer — new scratchpad target", () => {
  async function pickDestination(option: string) {
    await userEvent.click(screen.getByRole("combobox", { name: "Destination" }))
    await userEvent.click(await screen.findByText(option))
  }

  it.each([
    { option: "New scratchpad", companionMode: "on", shown: "a new scratchpad" },
    { option: "New quick note", companionMode: "off", shown: "a new quick note" },
  ])("stays on the page as $shown, with the agent lines in place of the type", async (c) => {
    answeredBy = c.companionMode === "on" ? "Ariadne" : undefined
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    renderPage()

    await pickDestination(c.option)

    await waitFor(() => expect(screen.getByRole("combobox", { name: "Destination" })).toHaveTextContent(c.shown))
    expectStillOnPage()
    expect(createScratchpad).toHaveBeenCalledWith(c.companionMode)
    expect({
      type: screen.queryByRole("combobox", { name: "Message type" }),
      agent: screen.queryByTestId("agent-picker")?.textContent,
      tuning: !!screen.queryByTestId("agent-tuning"),
      sent: sendMessage.mock.calls.length,
      canSend: !(screen.getByTestId("stub-send") as HTMLButtonElement).disabled,
    }).toEqual({
      type: null,
      agent: c.companionMode === "on" ? "Ariadne" : undefined,
      tuning: c.companionMode === "on",
      sent: 0,
      canSend: true,
    })
  })

  it("goes back to a stream when another destination is picked, dropping the unused scratchpad and keeping the type", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    renderPage()
    await pickDestination("New scratchpad")
    await waitFor(() => expect(readDraftTarget(WS)).toBe(NEW_SCRATCHPAD_ID))

    await pickDestination("#general")

    await waitFor(() => expect(deleteScratchpad).toHaveBeenCalledWith(NEW_SCRATCHPAD_ID))
    expect(readDraftTarget(WS)).toBe(channel.id)
    expect(screen.getByRole("combobox", { name: "Message type" })).toHaveTextContent("a message")
    expect(screen.queryByTestId("agent-picker")).toBeNull()
  })

  it("sends the first message into the new scratchpad as a plain message and lands in it", async () => {
    writeDraftType(WS, "topic")
    renderPage()
    await pickDestination("New scratchpad")
    await waitFor(() => expect(readDraftTarget(WS)).toBe(NEW_SCRATCHPAD_ID))

    await userEvent.click(screen.getByTestId("stub-send"))

    await expectLandedIn(`/w/${WS}/s/${NEW_SCRATCHPAD_ID}`)
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty("conversation")
    expect(deleteScratchpad).not.toHaveBeenCalled()
    expect({ target: readDraftTarget(WS), recents: readTargetMru(WS) }).toEqual({ target: "", recents: [] })
  })
})

describe("NewMessageComposer — existing scratchpad target", () => {
  const scratchpad = createMockStream({ id: "stream_pad", type: StreamTypes.SCRATCHPAD, displayName: "Ideas" })

  it("lists the scratchpad and sends into it as a plain message, with no type to pick", async () => {
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([channel, scratchpad] as never)
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamMemberships").mockReturnValue([
      { streamId: channel.id },
      { streamId: scratchpad.id },
    ] as never)
    writeDraftType(WS, "topic")
    renderPage()

    await userEvent.click(screen.getByRole("combobox", { name: "Destination" }))
    await userEvent.click(await screen.findByText("Ideas"))
    await waitFor(() => expect(readDraftTarget(WS)).toBe(scratchpad.id))
    expect(screen.queryByRole("combobox", { name: "Message type" })).toBeNull()

    await userEvent.click(screen.getByTestId("stub-send"))

    await expectLandedIn(`/w/${WS}/s/${scratchpad.id}`)
    expect(sendMessage.mock.calls[0][0]).not.toHaveProperty("conversation")
  })
})

describe("useNewMessage", () => {
  function setup({ hasDraft, sideHref }: { hasDraft: boolean; sideHref?: string }) {
    vi.spyOn(scopeDraftPreviewModule, "useBoardDraftsReady").mockReturnValue(true)
    vi.spyOn(scopeDraftPreviewModule, "useScopeDraftPreview").mockReturnValue(
      hasDraft ? ({ draftId: "d1", preview: "hi", attachmentCount: 0, isCheckedOut: true } as never) : null
    )
    vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(!sideHref)
    vi.spyOn(composePaneModule, "usePaneLinks").mockReturnValue({ expandHref: sideHref, sideHref })
    vi.spyOn(contextsModule, "usePanel").mockReturnValue({ layout: { columns: [] }, setCurrentPane: vi.fn() } as never)
    vi.spyOn(contextsModule, "useCurrentPane").mockReturnValue(null)
    vi.spyOn(contextsModule, "usePaneFocusLanding").mockReturnValue({ current: 0 })
    const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>
    return renderHook(() => useNewMessage(WS), { wrapper })
  }

  it("seeds target and type into an empty draft", () => {
    const { result } = setup({ hasDraft: false })
    act(() => result.current.prefill({ target: channel.id, type: "message" }))
    expect([readDraftTarget(WS), readDraftType(WS)]).toEqual([channel.id, "message"])
  })

  it("keeps a non-empty draft's own target and type", () => {
    writeDraftTarget(WS, "stream_other")
    writeDraftType(WS, "message")
    const { result } = setup({ hasDraft: true })
    act(() => result.current.prefill({ target: channel.id, type: "topic" }))
    expect([readDraftTarget(WS), readDraftType(WS)]).toEqual(["stream_other", "message"])
  })

  it("links to the page as a side pane on a fine pointer, and to the page itself otherwise", () => {
    expect(setup({ hasDraft: false, sideHref: "/w/ws?panel=page:new" }).result.current.href).toBe(
      "/w/ws?panel=page:new"
    )
    expect(setup({ hasDraft: false }).result.current.href).toBe(PAGE)
  })
})

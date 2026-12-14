import type { ReactNode } from "react"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"
import { toast } from "sonner"
import { accountStorageKey } from "@/lib/account-storage"
import { render, renderHook, screen, userEvent, waitFor, spyOnExport, act } from "@/test"
import { StreamTypes } from "@threahq/types"
import * as composerModule from "@/components/composer"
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
let composer: ReturnType<typeof draftComposerStub>

function renderOverlay(props: Partial<Parameters<typeof NewMessageOverlay>[0]> = {}) {
  return render(
    <MemoryRouter>
      <NewMessageOverlay workspaceId={WS} open onOpenChange={vi.fn()} {...props} />
    </MemoryRouter>
  )
}

beforeEach(() => {
  localStorage.clear()
  closeCompose()
  Element.prototype.scrollIntoView ??= () => {}
  spyOnExport(composerModule, "MessageComposer").mockReturnValue(EditorStub as never)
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

  it("should scope the palette to no stream instead of the route's when a target is picked", () => {
    writeDraftTarget(WS, channel.id)
    const composerProps = vi.fn(EditorStub)
    spyOnExport(composerModule, "MessageComposer").mockReturnValue(composerProps as never)

    renderOverlay()

    const props = composerProps.mock.calls.at(-1)![0] as MessageComposerProps
    expect({ commandStreamId: props.commandStreamId, streamId: props.streamId }).toEqual({
      commandStreamId: null,
      streamId: channel.id,
    })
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

  it("keeps the content and the draft settings when the send fails", async () => {
    writeDraftTarget(WS, channel.id)
    writeDraftType(WS, "message")
    sendMessage.mockRejectedValueOnce(new Error("offline"))
    const error = vi.spyOn(toast, "error").mockReturnValue("t" as never)
    const onOpenChange = vi.fn()

    renderOverlay({ onOpenChange })
    await userEvent.click(screen.getByTestId("stub-send"))

    await waitFor(() => expect(error).toHaveBeenCalledWith("Couldn't send the message. Please try again."))
    expect(composer.setContent).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(readDraftTarget(WS)).toBe(channel.id)
    expect(readDraftType(WS)).toBe("message")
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
})

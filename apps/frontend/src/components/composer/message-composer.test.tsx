import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { spyOnExport } from "@/test/spy"
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { forwardRef, useEffect, useImperativeHandle, useState, type ForwardedRef } from "react"
import { createPortal } from "react-dom"
import { MessageComposer } from "./message-composer"
import type { CachedDraft } from "@/hooks"
import type { PendingAttachment } from "@/hooks/use-attachments"
import type { JSONContent } from "@threahq/types"
import * as useMobileModule from "@/hooks/use-mobile"
import * as usePointerModule from "@/hooks/use-pointer"
import * as contextsModule from "@/contexts"
import * as editorModule from "@/components/editor"
import * as micButtonModule from "./mic-button"
import * as pendingAttachmentsModule from "@/components/timeline/pending-attachments"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { useReportScheduledCount, useStashedDraftsBridge } from "./stashed-drafts-open-context"
import type { ComposerSendWarning, SendWarning } from "@/lib/reference-audience"
import { Editor } from "@tiptap/core"
import { createEditorExtensions } from "@/components/editor/editor-extensions"

let isMobileMockValue = false
let actionBarSpy: ReturnType<typeof spyOnExport<typeof editorModule, "EditorActionBar">>
const mockRichEditorFocus = vi.fn()
const mockInsertFiles = vi.fn(() => true)
const mockInsertTranscribedText = vi.fn()
// The `/attachment` picker's "Upload a file…" entry, as the editor hands it up.
let capturedRequestFileUpload: (() => void) | undefined
const mockInsertDictationChunk = vi.fn()
const mockCancelPendingInlineUpload = vi.fn()
// A real TipTap editor for tests that need the document itself to change.
let realEditor: Editor | null = null
let capturedEditorSendMode: string | undefined

type MockEditorInstance = {
  id: string
  getJSON: () => JSONContent
  commands: { commitEmoticon: () => boolean }
  isActive: () => boolean
  on: () => void
  off: () => void
  storage: Record<string, unknown>
}

const MockRichEditor = forwardRef<
  {
    focus: () => void
    insertMention: () => void
    insertSlash: () => void
    insertEmoji: () => void
    openSnippetEditor: () => void
    insertFiles: (files: File[]) => boolean
    cancelPendingInlineUpload: () => void
    insertTranscribedText: (text: string, options?: { joinPrevious?: boolean }) => void
    insertDictationChunk: (args: { chunkId: string; contentJson: JSONContent }) => void
    getEditor: () => MockEditorInstance | null
  },
  {
    value: JSONContent
    onChange: (v: JSONContent) => void
    onSubmit: () => void
    placeholder: string
    disabled: boolean
    ariaLabel?: string
    ariaDescribedBy?: string
    onRequestFileUpload?: () => void
    onFocus?: () => void
    messageSendMode?: string
  }
>(function MockRichEditor(
  {
    value,
    onChange,
    onSubmit,
    placeholder,
    disabled,
    ariaLabel,
    ariaDescribedBy,
    onRequestFileUpload,
    onFocus,
    messageSendMode,
  },
  ref
) {
  capturedRequestFileUpload = onRequestFileUpload
  capturedEditorSendMode = messageSendMode
  const valueRef = { current: value }
  valueRef.current = value
  const [editorInstance, setEditorInstance] = useState<MockEditorInstance | null>(null)
  useEffect(() => {
    const timer = setTimeout(
      () =>
        setEditorInstance({
          id: "mock-editor",
          getJSON: () => valueRef.current,
          commands: { commitEmoticon: () => false },
          isActive: () => false,
          on: () => undefined,
          off: () => undefined,
          storage: {},
        }),
      0
    )
    return () => clearTimeout(timer)
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      focus: mockRichEditorFocus,
      insertMention: () => undefined,
      insertSlash: () => undefined,
      insertEmoji: () => undefined,
      openSnippetEditor: () => undefined,
      insertFiles: mockInsertFiles,
      cancelPendingInlineUpload: mockCancelPendingInlineUpload,
      insertTranscribedText: mockInsertTranscribedText,
      insertDictationChunk: mockInsertDictationChunk,
      getEditor: () => (realEditor as unknown as MockEditorInstance | null) ?? editorInstance,
    }),
    [editorInstance]
  )

  return (
    <div data-testid="rich-editor-wrapper">
      <textarea
        data-testid="rich-editor"
        data-content-type="json"
        onChange={(e) => {
          // Simulate content change by creating a simple doc with the text
          const text = e.target.value
          onChange({
            type: "doc",
            content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : undefined }],
          })
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.metaKey) onSubmit()
        }}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        onFocus={onFocus}
      />
    </div>
  )
})

const MockEditorToolbar = ({
  editor,
  isVisible,
  showSpecialInputControls,
}: {
  editor: { id: string } | null
  isVisible: boolean
  showSpecialInputControls?: boolean
}) =>
  isVisible ? (
    <div
      data-testid="mobile-editor-toolbar"
      data-has-editor={editor ? "yes" : "no"}
      data-has-special-input-controls={showSpecialInputControls ? "yes" : "no"}
    >
      {showSpecialInputControls && (
        <>
          <button type="button">Indent</button>
          <button type="button">Dedent</button>
        </>
      )}
    </div>
  ) : null

const MockEditorActionBar = (props: Record<string, unknown>) => (
  <div data-testid="editor-action-bar">
    <button
      type="button"
      aria-label="Formatting"
      onClick={() => (props.onFormatOpenChange as (v: boolean) => void)!(!(props.formatOpen as boolean))}
    >
      Aa
    </button>
    {/* The folded foot swaps its row for the marks toolbar while formatting;
        mirror that so the toolbar assertions read through the same contract. */}
    {props.formatFoot && props.formatOpen ? (
      <div data-testid="composer-format-toolbar">
        <MockEditorToolbar
          editor={(props.formatFoot as { editor: { id: string } | null }).editor}
          isVisible
          showSpecialInputControls
        />
      </div>
    ) : null}
    <button
      type="button"
      aria-label={props.mobileExpanded ? "Minimize composer" : "Expand composer"}
      onClick={() => (props.onMobileExpandedChange as (v: boolean) => void)?.(!(props.mobileExpanded as boolean))}
    >
      {props.mobileExpanded ? "Minimize" : "Expand"}
    </button>
    {props.trailingContent as any}
    {(props.formatFoot as { sendButton?: React.ReactNode } | undefined)?.sendButton}
  </div>
)

const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }

describe("MessageComposer", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockRichEditorFocus.mockClear()
    mockInsertFiles.mockClear()
    mockCancelPendingInlineUpload.mockClear()
    capturedRequestFileUpload = undefined
    mockInsertTranscribedText.mockClear()
    mockInsertDictationChunk.mockClear()
    isMobileMockValue = false
    vi.useRealTimers()
    vi.spyOn(useMobileModule, "useIsMobile").mockImplementation(() => isMobileMockValue)
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockImplementation(() => isMobileMockValue)
    spyOnExport(editorModule, "RichEditor").mockReturnValue(MockRichEditor as unknown as typeof editorModule.RichEditor)
    spyOnExport(editorModule, "EditorToolbar").mockReturnValue(
      MockEditorToolbar as unknown as typeof editorModule.EditorToolbar
    )
    actionBarSpy = spyOnExport(editorModule, "EditorActionBar").mockReturnValue(
      MockEditorActionBar as unknown as typeof editorModule.EditorActionBar
    )
  })

  afterEach(() => {
    vi.useRealTimers()
    realEditor?.destroy()
    realEditor = null
  })

  const defaultProps = {
    content: EMPTY_DOC,
    onContentChange: vi.fn(),
    pendingAttachments: [] as PendingAttachment[],
    onRemoveAttachment: vi.fn(),
    fileInputRef: { current: null },
    onFileSelect: vi.fn(),
    onSubmit: vi.fn(),
    canSubmit: false,
  }

  it("preserves active interim before the composer and editor refs unmount", () => {
    const recovered: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "visible interim" }] }],
    }
    const prepareSendAsIs = vi.fn()
    const MockMicButton = forwardRef(function MockMicButton(
      props: { onInsertPolishedChunk: (args: { chunkId: string; contentJson: JSONContent }) => void },
      ref: ForwardedRef<{ abort: () => void; prepareSendAsIs: () => void }>
    ) {
      useImperativeHandle(ref, () => ({
        abort: vi.fn(),
        prepareSendAsIs: () => {
          prepareSendAsIs()
          props.onInsertPolishedChunk({ chunkId: "local_recovery_1", contentJson: recovered })
        },
      }))
      return null
    })
    spyOnExport(micButtonModule, "MicButton").mockReturnValue(
      MockMicButton as unknown as typeof micButtonModule.MicButton
    )

    const { unmount } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" scopeId="stream_a" />)
    unmount()

    expect(prepareSendAsIs).toHaveBeenCalledOnce()
    expect(mockInsertDictationChunk).toHaveBeenCalledWith({
      chunkId: "local_recovery_1",
      contentJson: recovered,
    })
  })

  it("forwards hard-join recovery through the plain committed-text editor seam", async () => {
    const MockMicButton = forwardRef(function MockMicButton(
      props: { onInsertText: (text: string, options?: { joinPrevious?: boolean }) => void },
      ref: ForwardedRef<{ abort: () => void; prepareSendAsIs: () => void }>
    ) {
      useImperativeHandle(ref, () => ({ abort: vi.fn(), prepareSendAsIs: vi.fn() }))
      useEffect(() => {
        props.onInsertText("lo", { joinPrevious: true })
      }, [props])
      return null
    })
    spyOnExport(micButtonModule, "MicButton").mockReturnValue(
      MockMicButton as unknown as typeof micButtonModule.MicButton
    )

    render(<MessageComposer {...defaultProps} workspaceId="ws_1" />)

    await waitFor(() => expect(mockInsertTranscribedText).toHaveBeenCalledWith("lo", { joinPrevious: true }))
  })

  it("aborts active dictation when a nonempty draft is cleared", async () => {
    const abort = vi.fn()
    const MockMicButton = forwardRef(function MockMicButton(
      props: { onActiveChange: (active: boolean) => void },
      ref: ForwardedRef<{ abort: () => void; prepareSendAsIs: () => void }>
    ) {
      useImperativeHandle(ref, () => ({ abort, prepareSendAsIs: vi.fn() }))
      useEffect(() => props.onActiveChange(true), [props])
      return null
    })
    spyOnExport(micButtonModule, "MicButton").mockReturnValue(
      MockMicButton as unknown as typeof micButtonModule.MicButton
    )
    const nonempty: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "draft" }] }],
    }
    const { rerender } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" content={nonempty} />)

    rerender(<MessageComposer {...defaultProps} workspaceId="ws_1" content={EMPTY_DOC} />)

    await waitFor(() => expect(abort).toHaveBeenCalledOnce())
  })

  it("should send the in-flight dictation tail when Send is pressed mid-take", async () => {
    realEditor = new Editor({
      element: document.createElement("div"),
      extensions: createEditorExtensions({ placeholder: "" }),
      content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "typed" }] }] },
    })
    const MockMicButton = forwardRef(function MockMicButton(
      _props: unknown,
      ref: ForwardedRef<{ abort: () => void; prepareSendAsIs: () => void }>
    ) {
      useImperativeHandle(ref, () => ({
        abort: vi.fn(),
        prepareSendAsIs: () => {
          if (realEditor && !realEditor.isDestroyed) {
            realEditor.commands.insertContentAt(realEditor.state.doc.content.size - 1, " spoken")
          }
        },
      }))
      return null
    })
    spyOnExport(micButtonModule, "MicButton").mockReturnValue(
      MockMicButton as unknown as typeof micButtonModule.MicButton
    )
    const onSubmit = vi.fn()
    render(<MessageComposer {...defaultProps} workspaceId="ws_1" onSubmit={onSubmit} canSubmit={true} />)

    await userEvent.click(screen.getByRole("button", { name: /send/i }))

    expect(onSubmit.mock.calls[0]?.[0]).toEqual({
      type: "doc",
      content: [{ type: "paragraph", attrs: expect.anything(), content: [{ type: "text", text: "typed spoken" }] }],
    })
  })

  it("should keep the mobile mic mounted across a tap-outside blur while a dictation take is active", async () => {
    isMobileMockValue = true
    const take = { start: () => {}, mounts: 0, unmounts: 0 }
    const MockMicButton = forwardRef(function MockMicButton(
      props: { onActiveChange: (active: boolean) => void },
      ref: ForwardedRef<{ abort: () => void; prepareSendAsIs: () => void }>
    ) {
      useImperativeHandle(ref, () => ({ abort: vi.fn(), prepareSendAsIs: vi.fn() }))
      take.start = () => props.onActiveChange(true)
      useEffect(() => {
        take.mounts++
        return () => {
          take.unmounts++
        }
      }, [])
      return <div data-testid="mic" />
    })
    spyOnExport(micButtonModule, "MicButton").mockReturnValue(
      MockMicButton as unknown as typeof micButtonModule.MicButton
    )
    const onMobileChromeOpenChange = vi.fn()
    render(<MessageComposer {...defaultProps} workspaceId="ws_1" onMobileChromeOpenChange={onMobileChromeOpenChange} />)
    const editor = screen.getByTestId("rich-editor")
    fireEvent.focus(editor)
    await screen.findByTestId("mic")
    const mountsBeforeTake = { mounts: take.mounts, unmounts: take.unmounts }
    act(() => take.start())

    fireEvent.blur(editor, { relatedTarget: null })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))

    expect({
      chromeOpen: onMobileChromeOpenChange.mock.lastCall?.[0],
      mic: { mounts: take.mounts - mountsBeforeTake.mounts, unmounts: take.unmounts - mountsBeforeTake.unmounts },
    }).toEqual({ chromeOpen: true, mic: { mounts: 0, unmounts: 0 } })
  })

  it("should keep Enter as a newline on mobile when the send preference is Enter", () => {
    isMobileMockValue = true
    render(<MessageComposer {...defaultProps} messageSendMode="enter" />)

    expect(capturedEditorSendMode).toBe("cmdEnter")
  })

  it("should let an input in a portaled picker take focus on mousedown, while action bar buttons keep the editor's", () => {
    isMobileMockValue = true
    const PortaledPicker = () => createPortal(<input aria-label="Schedule time" />, document.body)
    render(<MessageComposer {...defaultProps} initialMobileChromeOpen scheduledMessagesTrigger={<PortaledPicker />} />)

    expect({
      portaledInputKeepsDefault: fireEvent.mouseDown(screen.getByLabelText("Schedule time")),
      actionBarButtonKeepsDefault: fireEvent.mouseDown(screen.getByRole("button", { name: "Formatting" })),
    }).toEqual({ portaledInputKeepsDefault: true, actionBarButtonKeepsDefault: false })
  })

  describe("rendering", () => {
    it("on touch, the expanded shell puts the action bar at the foot and opens the format toolbar on Aa", async () => {
      isMobileMockValue = true
      render(<MessageComposer {...defaultProps} expanded />)

      // No top toolbar: the editor scroller would carry it out of view once the
      // keyboard shortens the pane. The foot holds the action bar with Send,
      // and the format toolbar starts closed — the same one row of chrome every
      // other composer in the app opens with on a phone.
      const actionBar = screen.getByTestId("editor-action-bar")
      expect(actionBar).toContainElement(screen.getByRole("button", { name: "Send" }))
      expect(screen.queryByRole("button", { name: /show actions/i })).not.toBeInTheDocument()
      expect(screen.queryByTestId("composer-format-toolbar")).not.toBeInTheDocument()

      await userEvent.click(screen.getByRole("button", { name: "Formatting" }))
      expect(screen.getByTestId("composer-format-toolbar")).toContainElement(
        screen.getByTestId("mobile-editor-toolbar")
      )
    })

    it("should only consume shell escape when collapse is available", () => {
      const { rerender } = render(<MessageComposer {...defaultProps} expanded />)

      const instructions = screen.getByText(/Press Escape to leave the editor\./)
      const shell = instructions.parentElement as HTMLDivElement
      const escapeWithoutCollapse = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })

      shell.dispatchEvent(escapeWithoutCollapse)

      expect(escapeWithoutCollapse.defaultPrevented).toBe(false)

      const onCollapse = vi.fn()
      rerender(<MessageComposer {...defaultProps} expanded onCollapse={onCollapse} />)

      const escapeWithCollapse = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })

      shell.dispatchEvent(escapeWithCollapse)

      expect(escapeWithCollapse.defaultPrevented).toBe(true)
      expect(onCollapse).toHaveBeenCalledOnce()
    })
  })

  describe("disabled state", () => {
    it("should keep editor editable when isSubmitting is true (prevents mobile keyboard close)", () => {
      render(<MessageComposer {...defaultProps} isSubmitting={true} />)

      expect(screen.getByTestId("rich-editor")).not.toBeDisabled()
    })
  })

  describe("interactions", () => {
    it("should call onSubmit when submit button is clicked", async () => {
      const onSubmit = vi.fn()
      render(<MessageComposer {...defaultProps} onSubmit={onSubmit} canSubmit={true} />)

      const button = screen.getByRole("button", { name: /send/i })
      await userEvent.click(button)

      expect(onSubmit).toHaveBeenCalled()
    })
  })

  describe("attachments", () => {
    it("inserts picked files at the editor selection by default on mobile", async () => {
      isMobileMockValue = true
      vi.spyOn(contextsModule, "usePreferencesOptional").mockReturnValue({
        preferences: {},
      } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)
      const onFileSelect = vi.fn()
      const { container } = render(<MessageComposer {...defaultProps} onFileSelect={onFileSelect} />)
      const file = new File(["notes"], "notes.txt", { type: "text/plain" })

      await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, file)

      expect(mockInsertFiles).toHaveBeenCalledWith([file])
      expect(onFileSelect).not.toHaveBeenCalled()
    })

    it("inserts inline on desktop when the pick came from /attachment", async () => {
      isMobileMockValue = false
      const onFileSelect = vi.fn()
      const { container } = render(<MessageComposer {...defaultProps} onFileSelect={onFileSelect} />)
      const file = new File(["notes"], "notes.txt", { type: "text/plain" })

      act(() => capturedRequestFileUpload?.())
      await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, file)

      expect({ inlineInsertCalls: mockInsertFiles.mock.calls, fallbackCalls: onFileSelect.mock.calls }).toEqual({
        inlineInsertCalls: [[[file]]],
        fallbackCalls: [],
      })
    })

    it("disarms a cancelled /attachment pick so the next paperclip pick is not hijacked", async () => {
      isMobileMockValue = false
      const onFileSelect = vi.fn()
      const { container } = render(<MessageComposer {...defaultProps} onFileSelect={onFileSelect} />)
      const file = new File(["q3"], "q3.pdf", { type: "application/pdf" })

      // Armed by `/attachment` → "Upload a file…", then the OS dialog is dismissed.
      act(() => capturedRequestFileUpload?.())
      const input = container.querySelector('input[type="file"]') as HTMLInputElement
      fireEvent(input, new Event("cancel"))
      expect(mockCancelPendingInlineUpload).toHaveBeenCalled()

      await userEvent.upload(input, file)

      expect({
        selectedFiles: Array.from(onFileSelect.mock.calls[0]?.[0].target.files ?? []),
        inlineInsertCalls: mockInsertFiles.mock.calls,
      }).toEqual({ selectedFiles: [file], inlineInsertCalls: [] })
    })
  })

  describe("mobile state handling", () => {
    it("sends from the collapsed preview's Send", async () => {
      isMobileMockValue = true
      const onSubmit = vi.fn()
      render(<MessageComposer {...defaultProps} onSubmit={onSubmit} canSubmit={true} />)

      await userEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(onSubmit).toHaveBeenCalled()
    })

    it("renders editor in preview mode when mobile unfocused with content", () => {
      isMobileMockValue = true

      const nestedDoc: JSONContent = {
        type: "doc",
        content: [
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [{ type: "paragraph", content: [{ type: "text", text: "First item" }] }],
              },
            ],
          },
        ],
      }

      render(<MessageComposer {...defaultProps} content={nestedDoc} />)

      // Editor is rendered (not hidden) — CSS clips it to single-line preview
      expect(screen.getByTestId("rich-editor")).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Formatting" })).not.toBeInTheDocument()
    })

    it("reveals the mobile chrome when typing reaches the collapsed (hidden) editor", () => {
      isMobileMockValue = true

      render(<MessageComposer {...defaultProps} />)

      // Collapsed resting state — no action bar.
      expect(screen.queryByRole("button", { name: "Formatting" })).not.toBeInTheDocument()

      // The editor stays mounted at zero height while collapsed, and a race
      // (stream switch without blur) can leave it focused. Typing evidence
      // must open the chrome, not feed a hidden editor with a broken caret.
      fireEvent(screen.getByTestId("rich-editor"), new InputEvent("beforeinput", { bubbles: true }))

      expect(screen.getByRole("button", { name: "Formatting" })).toBeInTheDocument()
      // The caret is left where it was — no focus("end") jump.
      expect(mockRichEditorFocus).not.toHaveBeenCalled()
    })

    it("marks the + with what the hidden pickers are holding", async () => {
      isMobileMockValue = true
      // The real foot: the drafts and scheduled pickers live off-screen behind
      // it, so the + is the only place their presence can show.
      actionBarSpy.mockRestore()
      const MockMicButton = forwardRef(function MockMicButton(
        _props: unknown,
        ref: ForwardedRef<{ abort: () => void; prepareSendAsIs: () => void }>
      ) {
        useImperativeHandle(ref, () => ({ abort: vi.fn(), prepareSendAsIs: vi.fn() }))
        return null
      })
      spyOnExport(micButtonModule, "MicButton").mockReturnValue(
        MockMicButton as unknown as typeof micButtonModule.MicButton
      )
      // Stands in for ScheduledMessagesPicker: the count reaches the composer
      // through the bridge, not through a prop.
      const ScheduledStub = () => {
        useReportScheduledCount(1)
        return null
      }
      const draft: CachedDraft = {
        id: "draft_1",
        workspaceId: "ws_1",
        scope: "stream:stream_1",
        contentJson: EMPTY_DOC,
        attachments: [],
        clientUpdatedAt: Date.now(),
      }

      render(
        <MemoryRouter>
          <MessageComposer
            {...defaultProps}
            workspaceId="ws_1"
            initialMobileChromeOpen
            stashedDrafts={{
              workspaceId: "ws_1",
              drafts: [draft, { ...draft, id: "draft_2" }],
              canStashCurrent: false,
              onStashCurrent: vi.fn(),
              onRestore: vi.fn(),
              onDelete: vi.fn(),
            }}
            scheduledMessagesTrigger={<ScheduledStub />}
          />
        </MemoryRouter>
      )

      const more = await screen.findByRole("button", { name: "More (2 saved drafts, 1 scheduled)" })
      fireEvent.click(more)
      const menu = within(screen.getByTestId("composer-foot-menu"))
      expect(menu.getByRole("button", { name: "Drafts (2 saved)" })).toBeInTheDocument()
      expect(menu.getByRole("button", { name: "Schedule (1 pending)" })).toBeInTheDocument()
    })

    it("collapses when focus lands in another composer's + menu, and stays for its own", () => {
      isMobileMockValue = true
      vi.useFakeTimers()
      // The real foot: its + menu is portaled to <body>, so only the chrome
      // marker can tell whose menu focus landed in.
      actionBarSpy.mockRestore()

      render(
        <>
          <div data-testid="composer-a">
            <MessageComposer {...defaultProps} scopeId="stream_a" />
          </div>
          <div data-testid="composer-b">
            <MessageComposer {...defaultProps} scopeId="stream_b" />
          </div>
        </>
      )
      const rootA = screen.getByTestId("composer-a")
      const rootB = screen.getByTestId("composer-b")
      for (const root of [rootA, rootB]) fireEvent.click(within(root).getByTestId("rich-editor-wrapper"))
      expect(within(rootA).getByRole("button", { name: "Formatting" })).toBeInTheDocument()
      expect(within(rootB).getByRole("button", { name: "Formatting" })).toBeInTheDocument()

      fireEvent.click(within(rootB).getByRole("button", { name: "More" }))
      const rowInB = within(screen.getByTestId("composer-foot-menu")).getByRole("button", { name: "Expand editor" })

      fireEvent.blur(within(rootA).getByTestId("rich-editor"), { relatedTarget: rowInB })
      act(() => vi.advanceTimersByTime(200))
      expect(within(rootA).queryByRole("button", { name: "Formatting" })).not.toBeInTheDocument()

      fireEvent.blur(within(rootB).getByTestId("rich-editor"), { relatedTarget: rowInB })
      act(() => vi.advanceTimersByTime(200))
      expect(within(rootB).getByRole("button", { name: "Formatting" })).toBeInTheDocument()
    })

    it("keeps the attachment tray mounted across a mobile chrome toggle, so a chip tap still activates", () => {
      isMobileMockValue = true
      let trayMounts = 0
      const activate = vi.fn()
      const MockTray = () => {
        useEffect(() => {
          trayMounts += 1
        }, [])
        return (
          <button type="button" data-testid="tray-chip" onClick={activate}>
            screenshot.png
          </button>
        )
      }
      spyOnExport(pendingAttachmentsModule, "PendingAttachments").mockReturnValue(
        MockTray as unknown as typeof pendingAttachmentsModule.PendingAttachments
      )
      const attachments: PendingAttachment[] = [
        { id: "att_1", filename: "screenshot.png", mimeType: "image/png", sizeBytes: 2048, status: "uploaded" },
      ]

      const onMobileChromeOpenChange = vi.fn()
      render(
        <MessageComposer
          {...defaultProps}
          pendingAttachments={attachments}
          onMobileChromeOpenChange={onMobileChromeOpenChange}
        />
      )
      expect(trayMounts).toBe(1)
      expect(onMobileChromeOpenChange).toHaveBeenLastCalledWith(false)

      // Tapping a chip focuses it, which opens the mobile chrome. The tray must
      // keep its one React position through that: a remount tears the chip down
      // before its click lands (and drops the tray's own preview state).
      const chip = screen.getByTestId("tray-chip")
      fireEvent.focus(chip)
      fireEvent.click(chip)

      expect(onMobileChromeOpenChange).toHaveBeenLastCalledWith(true)
      expect(trayMounts).toBe(1)
      expect(activate).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId("tray-chip")).toBe(chip)
    })
  })

  describe("stash shortcut (Cmd/Ctrl+S)", () => {
    const draft: CachedDraft = {
      id: "draft_1",
      workspaceId: "ws_1",
      scope: "stream:stream_1",
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "stashed body" }] }] },
      attachments: [],
      clientUpdatedAt: Date.now(),
    }

    function renderWithPicker(props: Partial<Parameters<typeof MessageComposer>[0]> = {}) {
      const onStashDraft = vi.fn()
      const onRestore = vi.fn()
      render(
        <MemoryRouter>
          <MessageComposer
            {...defaultProps}
            onStashDraft={onStashDraft}
            stashedDrafts={{
              workspaceId: "ws_1",
              drafts: [draft],
              canStashCurrent: false,
              onStashCurrent: vi.fn(),
              onRestore,
              onDelete: vi.fn(),
            }}
            {...props}
          />
        </MemoryRouter>
      )
      return { onStashDraft, onRestore }
    }

    it("opens the drafts picker instead of stashing when the composer is empty", async () => {
      const { onStashDraft } = renderWithPicker({ content: EMPTY_DOC })

      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "s", metaKey: true })

      expect(await screen.findByText("stashed body")).toBeInTheDocument()
      expect(onStashDraft).not.toHaveBeenCalled()
    })

    it("stashes (and does not open the picker) when the composer has content", () => {
      const { onStashDraft } = renderWithPicker({
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "wip" }] }] },
      })

      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "s", metaKey: true })

      expect(onStashDraft).toHaveBeenCalledOnce()
      expect(screen.queryByText("stashed body")).not.toBeInTheDocument()
    })
  })

  it("reports focused mobile typing only while the draft has text", () => {
    isMobileMockValue = true
    const onMobileTypingChange = vi.fn()
    const draft: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Draft" }] }],
    }
    const { rerender } = render(
      <MessageComposer {...defaultProps} content={draft} onMobileTypingChange={onMobileTypingChange} />
    )

    fireEvent.focus(screen.getByTestId("rich-editor"))
    expect(onMobileTypingChange).toHaveBeenLastCalledWith(true)

    rerender(<MessageComposer {...defaultProps} content={EMPTY_DOC} onMobileTypingChange={onMobileTypingChange} />)
    expect(onMobileTypingChange).toHaveBeenLastCalledWith(false)
  })

  describe("mobile drag-resize", () => {
    beforeEach(() => {
      isMobileMockValue = true
      localStorage.clear()
      // The open chrome mounts the real MicButton, whose dictation session
      // drives editor methods the mock editor doesn't implement.
      const MockMicButton = forwardRef(function MockMicButton(
        _props: unknown,
        ref: ForwardedRef<{ abort: () => void; prepareSendAsIs: () => void }>
      ) {
        useImperativeHandle(ref, () => ({ abort: vi.fn(), prepareSendAsIs: vi.fn() }))
        return null
      })
      spyOnExport(micButtonModule, "MicButton").mockReturnValue(
        MockMicButton as unknown as typeof micButtonModule.MicButton
      )
    })

    it("drags the open composer's max-height and persists it on release", () => {
      const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
      const handle = screen.getByTestId("composer-resize-handle")
      const root = container.firstElementChild as HTMLElement
      expect(root.style.maxHeight).toBe("")
      // jsdom measures the shell at 0px, so the drag grows from the compact
      // one-line floor: a 260px upward pull lands at 260px.
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 600 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 340 })
      expect(root.style.minHeight).toBe("260px")
      expect(root.style.maxHeight).toBe("260px")
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 340 })
      expect(localStorage.getItem("threa:composer-drag-height")).toBe("260")
    })

    it("returns to natural growth after submitting", () => {
      const onSubmit = vi.fn()
      const { container } = render(
        <MessageComposer
          {...defaultProps}
          scopeId="stream_a"
          workspaceId="ws_1"
          initialMobileChromeOpen
          canSubmit
          onSubmit={onSubmit}
        />
      )
      const handle = screen.getByTestId("composer-resize-handle")
      const root = container.firstElementChild as HTMLElement
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 600 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 340 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 340 })
      expect(root.style.minHeight).toBe("260px")
      expect(localStorage.getItem("threa:composer-drag-height")).toBe("260")

      fireEvent.click(screen.getByRole("button", { name: /send/i }))

      expect(onSubmit).toHaveBeenCalled()
      expect(root.style.minHeight).toBe("")
      expect(root.style.maxHeight).toBe("")
      expect(localStorage.getItem("threa:composer-drag-height")).toBeNull()
    })

    it("reclamps the persisted height when the visible viewport shrinks", () => {
      const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport")
      const visualViewport = new EventTarget() as EventTarget & { height: number }
      visualViewport.height = 800
      Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport })
      localStorage.setItem("threa:composer-drag-height", "700")
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        expect(root.style.minHeight).toBe("700px")
        expect(root.style.maxHeight).toBe("700px")
        act(() => screen.getByTestId("rich-editor").focus())

        visualViewport.height = 400
        act(() => visualViewport.dispatchEvent(new Event("resize")))

        expect(root.style.minHeight).toBe("400px")
        expect(root.style.maxHeight).toBe("400px")

        const handle = screen.getByTestId("composer-resize-handle")
        fireEvent.pointerDown(handle, { pointerId: 1, clientY: 300 })
        fireEvent.pointerMove(handle, { pointerId: 1, clientY: 280 })
        fireEvent.pointerUp(handle, { pointerId: 1, clientY: 280 })
        expect(root.style.minHeight).toBe("400px")
        expect(root.style.maxHeight).toBe("400px")
        expect(localStorage.getItem("threa:composer-drag-height")).toBe("700")

        visualViewport.height = 800
        act(() => visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.minHeight).toBe("700px")
        expect(root.style.maxHeight).toBe("700px")
      } finally {
        if (originalVisualViewport) Object.defineProperty(window, "visualViewport", originalVisualViewport)
        else Reflect.deleteProperty(window, "visualViewport")
      }
    })
  })

  describe("send audience question", () => {
    const DRAFT: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
    }

    function sendWarning(tone: SendWarning["tone"], exposed = ["stream_src"], settled = true): ComposerSendWarning {
      return {
        warning: {
          tone,
          lead: { streamId: exposed[0], count: 3, sampleUserIds: ["usr_a"] },
          exposed: { reveal: tone === "reveal" ? exposed : [], unreachable: tone === "unreachable" ? exposed : [] },
          convertibleStreamIds: tone === "reveal" ? exposed : [],
        },
        names: ["Ada"],
        settled,
        targetKey: "stream:stream_dest",
      }
    }

    async function renderAsking(tone: SendWarning["tone"], warning = sendWarning(tone)) {
      const onSubmit = vi.fn()
      const view = render(
        <MessageComposer {...defaultProps} content={DRAFT} canSubmit onSubmit={onSubmit} sendWarning={warning} />
      )
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      return { onSubmit, ...view }
    }

    it("asks on the first Enter instead of sending", async () => {
      const { onSubmit } = await renderAsking("reveal")
      expect({ submitted: onSubmit.mock.calls.length, tone: screen.getByTestId("send-ask").dataset.tone }).toEqual({
        submitted: 0,
        tone: "reveal",
      })
    })

    it("sends once with the confirmation flag on the second Enter", async () => {
      const { onSubmit } = await renderAsking("reveal")
      const primary = within(screen.getByTestId("send-ask")).getByRole("button", { name: /send/i })
      expect(primary).toHaveFocus()
      fireEvent.keyDown(primary, { key: "Enter" })
      expect(onSubmit.mock.calls).toEqual([[DRAFT, { confirmedPrivacyWarning: true }]])
      expect(screen.queryByTestId("send-ask")).not.toBeInTheDocument()
    })

    it("a schedule asks in its own words, and Enter schedules rather than sends", async () => {
      const onSubmit = vi.fn()
      const onSchedule = vi.fn()
      const ScheduleStub = () => {
        const bridge = useStashedDraftsBridge()
        return <button onClick={() => bridge?.askBeforeSend(onSchedule, "Schedule")}>Schedule stub</button>
      }
      render(
        <MessageComposer
          {...defaultProps}
          content={DRAFT}
          canSubmit
          onSubmit={onSubmit}
          sendWarning={sendWarning("unreachable")}
          scheduledMessagesTrigger={<ScheduleStub />}
        />
      )
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
      fireEvent.click(screen.getByRole("button", { name: "Schedule stub" }))
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
      const primary = within(screen.getByTestId("send-ask")).getByRole("button", { name: /schedule anyway/i })
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })

      expect({ primary: primary.textContent, scheduled: onSchedule.mock.calls, sent: onSubmit.mock.calls }).toEqual({
        primary: expect.stringContaining("Schedule anyway"),
        scheduled: [[undefined]],
        sent: [],
      })
    })

    function mountRealEditor(content: JSONContent[]): Editor {
      // Conversions need a workspace, which also mounts the mic; dictation is out of scope here.
      spyOnExport(micButtonModule, "MicButton").mockReturnValue(
        (() => null) as unknown as typeof micButtonModule.MicButton
      )
      realEditor = new Editor({
        element: document.createElement("div"),
        extensions: createEditorExtensions({ placeholder: "" }),
        content: { type: "doc", content },
      })
      return realEditor
    }

    const linkChip = (streamId: string, messageId: string): JSONContent => ({
      type: "inAppLink",
      attrs: { url: `${window.location.origin}/w/ws_1/s/${streamId}?m=${messageId}`, streamId, messageId, name: "" },
    })

    it("Use link turns the share into a link chip and the next Send goes out without asking", async () => {
      const editor = mountRealEditor([
        { type: "paragraph", content: [{ type: "text", text: "see" }] },
        { type: "sharedMessage", attrs: { streamId: "stream_src", messageId: "msg_1" } },
      ])
      const onSubmit = vi.fn()
      const props = { ...defaultProps, workspaceId: "ws_1", canSubmit: true, onSubmit }
      const { rerender } = render(
        <MessageComposer {...props} content={editor.getJSON()} sendWarning={sendWarning("reveal")} />
      )
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      await userEvent.click(within(screen.getByTestId("send-ask")).getByRole("button", { name: /^Use link/ }))
      expect({
        submitted: onSubmit.mock.calls.length,
        asking: screen.queryByTestId("send-ask"),
        doc: editor.getJSON().content?.map((node) => node.content?.[0]?.type ?? node.type),
      }).toEqual({ submitted: 0, asking: null, doc: ["text", "inAppLink"] })

      // The host recomputes the warning from the converted draft: the same source, now an unreachable link.
      rerender(<MessageComposer {...props} content={editor.getJSON()} sendWarning={sendWarning("unreachable")} />)
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      expect({ calls: onSubmit.mock.calls, asking: screen.queryByTestId("send-ask") }).toEqual({
        calls: [[editor.getJSON(), undefined]],
        asking: null,
      })
    })

    it("Share instead turns the link into a share and the next Send goes out confirmed", async () => {
      const editor = mountRealEditor([
        { type: "paragraph", content: [{ type: "text", text: "see " }, linkChip("stream_src", "msg_1")] },
      ])
      const onSubmit = vi.fn()
      const unreachable: ComposerSendWarning = {
        warning: {
          tone: "unreachable",
          lead: { streamId: "stream_src", count: 2, sampleUserIds: [] },
          exposed: { reveal: [], unreachable: ["stream_src"] },
          convertibleStreamIds: ["stream_src"],
        },
        names: [],
        settled: true,
        targetKey: "stream:stream_dest",
      }
      const props = { ...defaultProps, workspaceId: "ws_1", canSubmit: true, onSubmit }
      const { rerender } = render(<MessageComposer {...props} content={editor.getJSON()} sendWarning={unreachable} />)
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      await userEvent.click(within(screen.getByTestId("send-ask")).getByRole("button", { name: /^Share instead/ }))
      expect(editor.getJSON().content?.map((node) => node.type)).toEqual(["paragraph", "sharedMessage"])
      expect(onSubmit).not.toHaveBeenCalled()

      // The host recomputes the warning from the converted draft: the same source, now a share.
      rerender(<MessageComposer {...props} content={editor.getJSON()} sendWarning={sendWarning("reveal")} />)
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      expect({ calls: onSubmit.mock.calls, asking: screen.queryByTestId("send-ask") }).toEqual({
        calls: [[editor.getJSON(), { confirmedPrivacyWarning: true }]],
        asking: null,
      })
    })

    function renderAskingWithDetail(warning: ComposerSendWarning) {
      spyOnExport(micButtonModule, "MicButton").mockReturnValue(
        (() => null) as unknown as typeof micButtonModule.MicButton
      )
      vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
        { id: "usr_a", name: "Ada Lovelace" },
        { id: "usr_b", name: "Grace Hopper" },
      ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
      vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([
        { id: "stream_src", type: "channel", slug: "leadership", displayName: "leadership" },
      ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>)
      const onSubmit = vi.fn()
      render(
        <MessageComposer
          {...defaultProps}
          workspaceId="ws_1"
          content={DRAFT}
          canSubmit
          onSubmit={onSubmit}
          sendWarning={warning}
        />
      )
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      return { onSubmit }
    }

    const revealToMany: ComposerSendWarning = {
      ...sendWarning("reveal"),
      warning: {
        ...sendWarning("reveal").warning,
        lead: { streamId: "stream_src", count: 4, sampleUserIds: ["usr_a", "usr_b"] },
      },
      names: ["Ada Lovelace", "Grace Hopper"],
    }

    it("tapping the question opens who it is about, and answering there sends", async () => {
      const { onSubmit } = renderAskingWithDetail(revealToMany)
      await userEvent.click(screen.getByTestId("send-ask-detail-trigger"))
      const detail = screen.getByTestId("send-ask-detail")
      expect(screen.getByRole("dialog", { name: /will see this message/ })).toContainElement(detail)
      expect({
        people: within(detail)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
        explanation: within(detail).getByText(/nothing else from/).textContent,
      }).toEqual({
        people: [expect.stringContaining("Ada Lovelace"), expect.stringContaining("Grace Hopper"), "+2 more"],
        explanation: "They see the shared message, nothing else from #leadership.",
      })

      await userEvent.click(within(detail).getByRole("button", { name: "Send" }))
      expect({
        calls: onSubmit.mock.calls,
        detail: screen.queryByTestId("send-ask-detail"),
        asking: screen.queryByTestId("send-ask"),
      }).toEqual({ calls: [[DRAFT, { confirmedPrivacyWarning: true }]], detail: null, asking: null })
    })

    it("sends an unreachable warning without the flag after the second Enter", async () => {
      const { onSubmit } = await renderAsking("unreachable")
      expect(screen.getByTestId("send-ask").dataset.tone).toBe("unreachable")
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      expect(onSubmit.mock.calls).toEqual([[DRAFT, undefined]])
    })
  })
})

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { spyOnExport } from "@/test/spy"
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { forwardRef, useEffect, useImperativeHandle, useState, type ForwardedRef } from "react"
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
import * as analyticsModule from "@/lib/analytics/posthog"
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
  }
>(function MockRichEditor(
  { value, onChange, onSubmit, placeholder, disabled, ariaLabel, ariaDescribedBy, onRequestFileUpload, onFocus },
  ref
) {
  capturedRequestFileUpload = onRequestFileUpload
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

  const installOrientationViewport = (width: number, height: number, angle: number) => {
    const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport")
    const originalOrientation = Object.getOwnPropertyDescriptor(window, "orientation")
    const originalScreenOrientation = Object.getOwnPropertyDescriptor(window.screen, "orientation")
    const originalScreenWidth = Object.getOwnPropertyDescriptor(window.screen, "width")
    const originalScreenHeight = Object.getOwnPropertyDescriptor(window.screen, "height")
    const originalInnerWidth = Object.getOwnPropertyDescriptor(window, "innerWidth")
    const originalInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")
    const visualViewport = new EventTarget() as EventTarget & { height: number; width: number }
    Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport })
    Object.defineProperty(window.screen, "orientation", { configurable: true, value: undefined })
    Object.defineProperty(window.screen, "width", { configurable: true, value: 390 })
    Object.defineProperty(window.screen, "height", { configurable: true, value: 800 })
    const setViewport = (nextWidth: number, nextHeight: number, nextAngle: number, layoutHeight = nextHeight) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: nextWidth })
      Object.defineProperty(window, "innerHeight", { configurable: true, value: layoutHeight })
      Object.defineProperty(window, "orientation", { configurable: true, writable: true, value: nextAngle })
      visualViewport.width = nextWidth
      visualViewport.height = nextHeight
    }
    setViewport(width, height, angle)
    return {
      visualViewport,
      setViewport,
      restore: () => {
        if (originalVisualViewport) Object.defineProperty(window, "visualViewport", originalVisualViewport)
        else Reflect.deleteProperty(window, "visualViewport")
        if (originalOrientation) Object.defineProperty(window, "orientation", originalOrientation)
        else Reflect.deleteProperty(window, "orientation")
        if (originalScreenOrientation) Object.defineProperty(window.screen, "orientation", originalScreenOrientation)
        else Reflect.deleteProperty(window.screen, "orientation")
        if (originalScreenWidth) Object.defineProperty(window.screen, "width", originalScreenWidth)
        else Reflect.deleteProperty(window.screen, "width")
        if (originalScreenHeight) Object.defineProperty(window.screen, "height", originalScreenHeight)
        else Reflect.deleteProperty(window.screen, "height")
        if (originalInnerWidth) Object.defineProperty(window, "innerWidth", originalInnerWidth)
        else Reflect.deleteProperty(window, "innerWidth")
        if (originalInnerHeight) Object.defineProperty(window, "innerHeight", originalInnerHeight)
        else Reflect.deleteProperty(window, "innerHeight")
      },
    }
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

  describe("rendering", () => {
    it("should render the editor", () => {
      render(<MessageComposer {...defaultProps} />)

      expect(screen.getByTestId("rich-editor")).toBeInTheDocument()
    })

    it("should render the upload button", () => {
      render(<MessageComposer {...defaultProps} />)

      // Upload button has aria-label "Attach files" via tooltip
      expect(screen.getByRole("button", { name: /attach files/i })).toBeInTheDocument()
    })

    it("should render the submit button with default label", () => {
      render(<MessageComposer {...defaultProps} />)

      expect(screen.getByRole("button", { name: /send/i })).toBeInTheDocument()
    })

    it("should render custom submit label", () => {
      render(<MessageComposer {...defaultProps} submitLabel="Reply" />)

      expect(screen.getByRole("button", { name: /reply/i })).toBeInTheDocument()
    })

    it("should render custom placeholder", () => {
      render(<MessageComposer {...defaultProps} placeholder="Write a reply..." />)

      expect(screen.getByPlaceholderText("Write a reply...")).toBeInTheDocument()
    })

    it("should give the editor an accessible name and instructions", () => {
      render(<MessageComposer {...defaultProps} />)

      const editor = screen.getByRole("textbox", { name: "Message input" })
      const instructions = screen.getByText(/Tab and Shift\+Tab indent content\./)

      expect(editor).toHaveAttribute("aria-describedby", instructions.getAttribute("id"))
      expect(instructions).toHaveTextContent("Press Escape to leave the editor.")
    })

    it("should announce the close-on-escape instruction when expanded with a way to collapse", () => {
      const { rerender } = render(<MessageComposer {...defaultProps} expanded onCollapse={vi.fn()} />)

      expect(screen.getByRole("textbox", { name: "Expanded message editor" })).toBeInTheDocument()
      expect(screen.getByText(/Press Escape again to close the expanded editor\./)).toBeInTheDocument()

      rerender(<MessageComposer {...defaultProps} expanded />)
      expect(screen.getByRole("textbox", { name: "Expanded message editor" })).toBeInTheDocument()
      expect(screen.queryByText(/close the expanded editor/)).not.toBeInTheDocument()
    })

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

  describe("submit button states", () => {
    it("should disable submit button when canSubmit is false", () => {
      render(<MessageComposer {...defaultProps} canSubmit={false} />)

      expect(screen.getByRole("button", { name: /send/i })).toBeDisabled()
    })

    it("should enable submit button when canSubmit is true", () => {
      render(<MessageComposer {...defaultProps} canSubmit={true} />)

      expect(screen.getByRole("button", { name: /send/i })).not.toBeDisabled()
    })

    it("should show submitting label when isSubmitting is true", () => {
      render(<MessageComposer {...defaultProps} isSubmitting={true} submittingLabel="Creating..." />)

      expect(screen.getByRole("button", { name: /creating/i })).toBeInTheDocument()
    })

    it("should show tooltip when hasFailed is true", () => {
      render(<MessageComposer {...defaultProps} hasFailed={true} />)

      const button = screen.getByRole("button", { name: /send/i })
      expect(button).toBeDisabled()
    })
  })

  describe("disabled state", () => {
    it("should disable editor when disabled is true", () => {
      render(<MessageComposer {...defaultProps} disabled={true} />)

      expect(screen.getByTestId("rich-editor")).toBeDisabled()
    })

    it("should disable upload button when disabled is true", () => {
      render(<MessageComposer {...defaultProps} disabled={true} />)

      expect(screen.getByRole("button", { name: /attach files/i })).toBeDisabled()
    })

    it("should keep editor editable when isSubmitting is true (prevents mobile keyboard close)", () => {
      render(<MessageComposer {...defaultProps} isSubmitting={true} />)

      expect(screen.getByTestId("rich-editor")).not.toBeDisabled()
    })
  })

  describe("interactions", () => {
    it("should call onContentChange when typing", async () => {
      const onContentChange = vi.fn()
      render(<MessageComposer {...defaultProps} onContentChange={onContentChange} />)

      const editor = screen.getByTestId("rich-editor")
      await userEvent.type(editor, "H")

      expect(onContentChange).toHaveBeenCalled()
      expect(onContentChange).toHaveBeenCalledWith(expect.objectContaining({ type: "doc" }))
    })

    it("should call onSubmit when submit button is clicked", async () => {
      const onSubmit = vi.fn()
      render(<MessageComposer {...defaultProps} onSubmit={onSubmit} canSubmit={true} />)

      const button = screen.getByRole("button", { name: /send/i })
      await userEvent.click(button)

      expect(onSubmit).toHaveBeenCalled()
    })
  })

  describe("composer_opened analytics", () => {
    it("should capture composer_opened when the editor gains focus", () => {
      const capture = vi.spyOn(analyticsModule, "capture").mockImplementation(() => {})
      render(<MessageComposer {...defaultProps} />)

      fireEvent.focus(screen.getByTestId("rich-editor"))

      expect(capture).toHaveBeenCalledWith("composer_opened")
    })

    it("should not capture composer_opened again when the editor is focused a second time in the same mount", () => {
      const capture = vi.spyOn(analyticsModule, "capture").mockImplementation(() => {})
      render(<MessageComposer {...defaultProps} />)

      fireEvent.focus(screen.getByTestId("rich-editor"))
      fireEvent.blur(screen.getByTestId("rich-editor"))
      fireEvent.focus(screen.getByTestId("rich-editor"))

      expect(capture).toHaveBeenCalledTimes(1)
    })
  })

  describe("attachments", () => {
    it("should render pending attachments", () => {
      const attachments: PendingAttachment[] = [
        { id: "attach_1", filename: "test.txt", mimeType: "text/plain", sizeBytes: 1024, status: "uploaded" },
      ]

      render(<MessageComposer {...defaultProps} pendingAttachments={attachments} />)

      expect(screen.getByText("test.txt")).toBeInTheDocument()
    })

    it("should not render attachments section when empty", () => {
      render(<MessageComposer {...defaultProps} pendingAttachments={[]} />)

      expect(screen.queryByText(/\.txt$/)).not.toBeInTheDocument()
    })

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

    it("disarms a stale /attachment request when the paperclip starts a new pick", async () => {
      isMobileMockValue = false
      const onFileSelect = vi.fn()
      const { container } = render(<MessageComposer {...defaultProps} onFileSelect={onFileSelect} />)
      const file = new File(["q3"], "q3.pdf", { type: "application/pdf" })

      act(() => capturedRequestFileUpload?.())
      await userEvent.click(screen.getByLabelText("Attach files"))
      expect(mockCancelPendingInlineUpload).toHaveBeenCalled()

      await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, file)

      expect({
        selectedFiles: Array.from(onFileSelect.mock.calls[0]?.[0].target.files ?? []),
        inlineInsertCalls: mockInsertFiles.mock.calls,
      }).toEqual({ selectedFiles: [file], inlineInsertCalls: [] })
    })

    it("keeps the attachment-row flow when inline insertion is disabled", async () => {
      isMobileMockValue = true
      vi.spyOn(contextsModule, "usePreferencesOptional").mockReturnValue({
        preferences: { mobileInlineAttachments: false },
      } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)
      const onFileSelect = vi.fn()
      const { container } = render(<MessageComposer {...defaultProps} onFileSelect={onFileSelect} />)
      const file = new File(["notes"], "notes.txt", { type: "text/plain" })

      await userEvent.upload(container.querySelector('input[type="file"]') as HTMLInputElement, file)

      expect({
        selectedFiles: Array.from(onFileSelect.mock.calls[0]?.[0].target.files ?? []),
        inlineInsertCalls: mockInsertFiles.mock.calls,
      }).toEqual({ selectedFiles: [file], inlineInsertCalls: [] })
    })
  })

  describe("collapsed composer action side", () => {
    // The collapsed row renders its own Send button rather than going through
    // EditorActionBar (which this suite mocks), so it needs mirroring of its
    // own — it was the one surface the original change missed.
    function collapsedRow(side: "left" | "right") {
      isMobileMockValue = true
      vi.spyOn(contextsModule, "usePreferencesOptional").mockReturnValue({
        preferences: { accessibility: { composerActionSide: side } },
      } as unknown as ReturnType<typeof contextsModule.usePreferencesOptional>)

      render(<MessageComposer {...defaultProps} placeholder="Write a reply..." />)
      return screen.getByText("Write a reply...").parentElement
    }

    it("keeps Send trailing the preview by default", () => {
      expect(collapsedRow("right")).not.toHaveClass("flex-row-reverse")
    })

    it("mirrors so Send leads the preview", () => {
      expect(collapsedRow("left")).toHaveClass("flex-row-reverse")
    })
  })

  describe("sending while the previous send is in flight", () => {
    const typedNext = () => {
      realEditor = new Editor({
        element: document.createElement("div"),
        extensions: createEditorExtensions({ placeholder: "" }),
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "lol" }] }] },
      })
      return realEditor
    }
    const inFlight = { ...defaultProps, canSubmit: false, isSubmitting: true }
    const settled = { ...defaultProps, canSubmit: true, isSubmitting: false }

    it("should send the next message once the in-flight send finishes when Enter lands during it", () => {
      const editor = typedNext()
      const onSubmit = vi.fn()
      const { rerender } = render(<MessageComposer {...inFlight} content={editor.getJSON()} onSubmit={onSubmit} />)

      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      const duringSend = onSubmit.mock.calls.length
      rerender(<MessageComposer {...settled} content={editor.getJSON()} onSubmit={onSubmit} />)

      expect({ duringSend, calls: onSubmit.mock.calls }).toEqual({
        duringSend: 0,
        calls: [[editor.getJSON(), undefined]],
      })
    })

    it("should send the next message once the in-flight send finishes when Send is tapped during it", async () => {
      const editor = typedNext()
      const onSubmit = vi.fn()
      const { rerender } = render(<MessageComposer {...inFlight} content={editor.getJSON()} onSubmit={onSubmit} />)

      await userEvent.click(screen.getByRole("button", { name: /sending/i }))
      rerender(<MessageComposer {...settled} content={editor.getJSON()} onSubmit={onSubmit} />)

      expect(onSubmit.mock.calls).toEqual([[editor.getJSON(), undefined]])
    })

    it("should keep the text unsent when the editor changed before the in-flight send finished", () => {
      const editor = typedNext()
      const onSubmit = vi.fn()
      const { rerender } = render(<MessageComposer {...inFlight} content={editor.getJSON()} onSubmit={onSubmit} />)

      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      // A failed send restores its own content ahead of what was typed meanwhile.
      editor.commands.setContent({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "ok" }] },
          { type: "paragraph", content: [{ type: "text", text: "lol" }] },
        ],
      })
      rerender(<MessageComposer {...settled} content={editor.getJSON()} onSubmit={onSubmit} />)

      expect(onSubmit).not.toHaveBeenCalled()
    })

    it("should not resend when Enter is pressed again on content its in-flight send left in place", async () => {
      const editor = typedNext()
      const content = editor.getJSON()
      const onSubmit = vi.fn()
      const { rerender } = render(<MessageComposer {...settled} content={content} onSubmit={onSubmit} />)

      await act(async () => {
        fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      })
      // This host keeps the text until its send succeeds, and the send then fails.
      rerender(<MessageComposer {...inFlight} content={content} onSubmit={onSubmit} />)
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      rerender(<MessageComposer {...settled} content={content} onSubmit={onSubmit} />)

      expect(onSubmit.mock.calls).toEqual([[content, undefined]])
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

    it("shows a slash command in the collapsed preview", () => {
      isMobileMockValue = true

      render(
        <MessageComposer
          {...defaultProps}
          content={{
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [
                  { type: "slashCommand", attrs: { name: "compact", clientActionId: null } },
                  { type: "text", text: " focus on tests" },
                ],
              },
            ],
          }}
        />
      )

      expect(screen.getByText("/compact focus on tests")).toBeInTheDocument()
    })

    it("reports chrome closure after focus leaves", () => {
      isMobileMockValue = true
      vi.useFakeTimers()
      const onMobileChromeOpenChange = vi.fn()

      render(<MessageComposer {...defaultProps} onMobileChromeOpenChange={onMobileChromeOpenChange} />)
      expect(onMobileChromeOpenChange).toHaveBeenLastCalledWith(false)

      fireEvent.click(screen.getByTestId("rich-editor-wrapper"))
      expect(onMobileChromeOpenChange).toHaveBeenLastCalledWith(true)

      fireEvent.blur(screen.getByTestId("rich-editor"))
      act(() => vi.advanceTimersByTime(200))
      expect(onMobileChromeOpenChange).toHaveBeenLastCalledWith(false)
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

    it("resets mobile focus state when scope changes", () => {
      isMobileMockValue = true

      const { rerender } = render(<MessageComposer {...defaultProps} scopeId="scope-a" />)

      expect(screen.queryByRole("button", { name: "Formatting" })).not.toBeInTheDocument()

      // Click editor area to focus (not the textarea itself, which the guard skips)
      fireEvent.click(screen.getByTestId("rich-editor-wrapper"))
      expect(screen.getByRole("button", { name: "Formatting" })).toBeInTheDocument()

      rerender(<MessageComposer {...defaultProps} scopeId="scope-b" />)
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

    it("reveals the mobile chrome when IME composition starts in the collapsed editor", () => {
      isMobileMockValue = true

      render(<MessageComposer {...defaultProps} />)

      fireEvent.compositionStart(screen.getByTestId("rich-editor"))

      expect(screen.getByRole("button", { name: "Formatting" })).toBeInTheDocument()
      expect(mockRichEditorFocus).not.toHaveBeenCalled()
    })

    it("closes mobile formatting toolbar on blur", () => {
      isMobileMockValue = true
      vi.useFakeTimers()

      render(<MessageComposer {...defaultProps} />)

      fireEvent.click(screen.getByTestId("rich-editor-wrapper"))

      const formatButton = screen.getByRole("button", { name: "Formatting" })
      fireEvent.click(formatButton)
      expect(screen.getByTestId("mobile-editor-toolbar")).toBeInTheDocument()

      fireEvent.blur(screen.getByTestId("rich-editor"))
      act(() => {
        vi.advanceTimersByTime(200)
      })

      expect(screen.queryByTestId("mobile-editor-toolbar")).not.toBeInTheDocument()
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

    it("updates mobile toolbar editor when editor instance becomes available asynchronously", () => {
      isMobileMockValue = true
      vi.useFakeTimers()

      render(<MessageComposer {...defaultProps} />)

      fireEvent.click(screen.getByTestId("rich-editor-wrapper"))
      fireEvent.click(screen.getByRole("button", { name: "Formatting" }))

      expect(screen.getByTestId("mobile-editor-toolbar")).toHaveAttribute("data-has-editor", "no")

      act(() => {
        vi.advanceTimersByTime(10)
      })

      expect(screen.getByTestId("mobile-editor-toolbar")).toHaveAttribute("data-has-editor", "yes")
    })

    it("shows mobile indent controls in the formatting toolbar", () => {
      isMobileMockValue = true

      render(<MessageComposer {...defaultProps} />)

      fireEvent.click(screen.getByTestId("rich-editor-wrapper"))
      fireEvent.click(screen.getByRole("button", { name: "Formatting" }))

      expect(screen.getByTestId("mobile-editor-toolbar")).toHaveAttribute("data-has-special-input-controls", "yes")
      expect(screen.getByRole("button", { name: "Indent" })).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Dedent" })).toBeInTheDocument()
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

    it("keeps the chosen size when a disabled submit shortcut is ignored", () => {
      const onSubmit = vi.fn()
      const { container } = render(
        <MessageComposer
          {...defaultProps}
          scopeId="stream_a"
          workspaceId="ws_1"
          initialMobileChromeOpen
          onSubmit={onSubmit}
        />
      )
      const handle = screen.getByTestId("composer-resize-handle")
      const root = container.firstElementChild as HTMLElement
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 600 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 340 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 340 })

      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })

      expect(onSubmit).not.toHaveBeenCalled()
      expect(root.style.minHeight).toBe("260px")
      expect(root.style.maxHeight).toBe("260px")
      expect(localStorage.getItem("threa:composer-drag-height")).toBe("260")
    })

    it("returns to natural growth when the compose scope changes", () => {
      const { container, rerender } = render(
        <MessageComposer {...defaultProps} scopeId="stream_a" workspaceId="ws_1" initialMobileChromeOpen />
      )
      const handle = screen.getByTestId("composer-resize-handle")
      const root = container.firstElementChild as HTMLElement
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 600 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 340 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientY: 340 })
      expect(root.style.minHeight).toBe("260px")

      rerender(<MessageComposer {...defaultProps} scopeId="stream_b" workspaceId="ws_1" initialMobileChromeOpen />)

      expect(root.style.minHeight).toBe("")
      expect(root.style.maxHeight).toBe("")
      expect(localStorage.getItem("threa:composer-drag-height")).toBeNull()
    })

    it("clamps a downward drag to the compact one-line composer", () => {
      const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
      const handle = screen.getByTestId("composer-resize-handle")
      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 300 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 700 })
      expect((container.firstElementChild as HTMLElement).style.maxHeight).toBe("104px")
    })

    it("keeps its dragged height when the formatting popover opens (nothing in flow to make room for)", () => {
      localStorage.setItem("threa:composer-drag-height", "200")
      const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
      const root = container.firstElementChild as HTMLElement
      expect(root.style.minHeight).toBe("200px")

      fireEvent.click(screen.getByRole("button", { name: "Formatting" }))
      expect(screen.getByTestId("mobile-editor-toolbar")).toBeInTheDocument()
      expect(root.style.minHeight).toBe("200px")
    })

    it("keeps the floor when 75% of a short viewport would dip below it", () => {
      const originalInnerHeight = window.innerHeight
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 100 })
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const handle = screen.getByTestId("composer-resize-handle")
        fireEvent.pointerDown(handle, { pointerId: 1, clientY: 600 })
        fireEvent.pointerMove(handle, { pointerId: 1, clientY: 100 })
        expect((container.firstElementChild as HTMLElement).style.maxHeight).toBe("104px")
      } finally {
        Object.defineProperty(window, "innerHeight", { configurable: true, value: originalInnerHeight })
      }
    })

    it("keeps one scroll owner and anchors its visible content from the bottom while dragging", () => {
      render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
      const handle = screen.getByTestId("composer-resize-handle")
      const scroller = screen.getByTestId("composer-editor-scroll")
      let clientHeight = 200
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, get: () => clientHeight },
        scrollHeight: { configurable: true, get: () => 600 },
      })
      scroller.scrollTop = 360

      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 300 })
      clientHeight = 100
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: 500 })

      expect(scroller.scrollTop).toBe(460)
      expect(scroller).toHaveClass("overflow-y-auto")
      expect(scroller).not.toHaveClass("max-h-[200px]")
    })

    it("keeps mobile mode on a touch-primary landscape viewport", () => {
      vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(false)
      isMobileMockValue = true
      const viewport = installOrientationViewport(800, 800, 90)
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        expect(screen.getByTestId("composer-resize-handle")).toBeInTheDocument()
        act(() => screen.getByTestId("rich-editor").focus())

        viewport.setViewport(800, 400, 90, 800)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))

        expect(root.style.maxHeight).toBe("200px")
      } finally {
        viewport.restore()
      }
    })

    it("settles resize-before-orientation against the rotated viewport", () => {
      vi.useFakeTimers()
      const viewport = installOrientationViewport(390, 800, 0)
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        const editor = screen.getByTestId("rich-editor")
        act(() => editor.focus())

        viewport.setViewport(390, 400, 0)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.maxHeight).toBe("200px")

        viewport.setViewport(800, 200, 0, 390)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        viewport.setViewport(800, 200, 90, 390)
        act(() => window.dispatchEvent(new Event("orientationchange")))
        act(() => vi.advanceTimersByTime(600))
        expect(root.style.maxHeight).toBe("104px")

        viewport.setViewport(800, 390, 90)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.maxHeight).toBe("")
        expect(document.activeElement).toBe(editor)
      } finally {
        viewport.restore()
      }
    })

    it("settles orientation-before-resize without losing the keyboard cap", () => {
      vi.useFakeTimers()
      const viewport = installOrientationViewport(800, 390, 90)
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        const editor = screen.getByTestId("rich-editor")
        act(() => editor.focus())

        viewport.setViewport(800, 200, 90, 390)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.maxHeight).toBe("104px")

        viewport.setViewport(800, 200, 0, 800)
        act(() => window.dispatchEvent(new Event("orientationchange")))
        viewport.setViewport(390, 400, 0, 800)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        act(() => vi.advanceTimersByTime(600))
        expect(root.style.maxHeight).toBe("200px")

        viewport.setViewport(390, 800, 0)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.maxHeight).toBe("")
        expect(document.activeElement).toBe(editor)
      } finally {
        viewport.restore()
      }
    })

    it("keeps the keyboard cap through a same-orientation split resize", () => {
      vi.useFakeTimers()
      const viewport = installOrientationViewport(390, 800, 0)
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        act(() => screen.getByTestId("rich-editor").focus())

        viewport.setViewport(390, 400, 0)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.maxHeight).toBe("200px")

        viewport.setViewport(500, 300, 0)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        act(() => vi.advanceTimersByTime(600))
        expect(root.style.maxHeight).toBe("150px")

        viewport.setViewport(500, 624, 0)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.maxHeight).toBe("")
      } finally {
        viewport.restore()
      }
    })

    it("commits an angle-only rotation after it settles", () => {
      vi.useFakeTimers()
      const viewport = installOrientationViewport(800, 390, 90)
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        act(() => screen.getByTestId("rich-editor").focus())

        viewport.setViewport(800, 390, 270)
        act(() => window.dispatchEvent(new Event("orientationchange")))
        act(() => vi.advanceTimersByTime(600))
        viewport.setViewport(800, 250, 270, 390)
        act(() => viewport.visualViewport.dispatchEvent(new Event("resize")))

        expect(root.style.maxHeight).toBe("125px")
      } finally {
        viewport.restore()
      }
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

    it("lets the minimize control return a max-dragged composer to its natural default", () => {
      localStorage.setItem("threa:composer-drag-height", "260")
      const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
      const root = container.firstElementChild as HTMLElement
      const handle = screen.getByTestId("composer-resize-handle")

      fireEvent.pointerDown(handle, { pointerId: 1, clientY: 600 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientY: -600 })
      expect(root).toHaveAttribute("data-composer-expanded", "true")

      fireEvent.pointerUp(handle, { pointerId: 1, clientY: -600 })
      fireEvent.click(screen.getByRole("button", { name: "Minimize composer" }))

      expect(root).not.toHaveAttribute("data-composer-expanded")
      expect(root.style.minHeight).toBe("")
      expect(root.style.maxHeight).toBe("")
      expect(localStorage.getItem("threa:composer-drag-height")).toBeNull()
    })

    it("ignores a stale keyboard-sized visual viewport until an editor is focused", () => {
      const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport")
      const originalInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight")
      const visualViewport = new EventTarget() as EventTarget & { height: number }
      visualViewport.height = 400
      Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport })
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 })
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        root.parentElement!.style.paddingBottom = "12px"
        act(() => visualViewport.dispatchEvent(new Event("resize")))

        fireEvent.click(screen.getByRole("button", { name: "Expand composer" }))
        expect(root.style.minHeight).toBe("788px")
        expect(root.style.maxHeight).toBe("788px")

        act(() => screen.getByTestId("rich-editor").focus())
        expect(root.style.minHeight).toBe("388px")
        expect(root.style.maxHeight).toBe("388px")
      } finally {
        if (originalVisualViewport) Object.defineProperty(window, "visualViewport", originalVisualViewport)
        else Reflect.deleteProperty(window, "visualViewport")
        if (originalInnerHeight) Object.defineProperty(window, "innerHeight", originalInnerHeight)
        else Reflect.deleteProperty(window, "innerHeight")
      }
    })

    it("matches fullscreen top spacing to the shell bottom inset on coarse sm layouts", () => {
      const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport")
      const visualViewport = new EventTarget() as EventTarget & { height: number }
      visualViewport.height = 800
      Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport })
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        root.parentElement!.style.paddingTop = "24px"
        root.parentElement!.style.paddingBottom = "16px"
        act(() => visualViewport.dispatchEvent(new Event("resize")))

        fireEvent.click(screen.getByRole("button", { name: "Expand composer" }))
        expect(root.style.minHeight).toBe("784px")
        expect(root.style.maxHeight).toBe("784px")
      } finally {
        if (originalVisualViewport) Object.defineProperty(window, "visualViewport", originalVisualViewport)
        else Reflect.deleteProperty(window, "visualViewport")
      }
    })

    it("reclamps expanded mode when the visible viewport shrinks", () => {
      const originalVisualViewport = Object.getOwnPropertyDescriptor(window, "visualViewport")
      const visualViewport = new EventTarget() as EventTarget & { height: number }
      visualViewport.height = 800
      Object.defineProperty(window, "visualViewport", { configurable: true, value: visualViewport })
      try {
        const { container } = render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
        const root = container.firstElementChild as HTMLElement
        act(() => screen.getByTestId("rich-editor").focus())
        fireEvent.click(screen.getByRole("button", { name: "Expand composer" }))
        expect(root).toHaveAttribute("data-composer-expanded", "true")

        visualViewport.height = 400
        act(() => visualViewport.dispatchEvent(new Event("resize")))

        expect(root.style.minHeight).toBe("400px")
        expect(root.style.maxHeight).toBe("400px")

        visualViewport.height = 800
        act(() => visualViewport.dispatchEvent(new Event("resize")))
        expect(root.style.minHeight).toBe("800px")
        expect(root.style.maxHeight).toBe("800px")
      } finally {
        if (originalVisualViewport) Object.defineProperty(window, "visualViewport", originalVisualViewport)
        else Reflect.deleteProperty(window, "visualViewport")
      }
    })

    it("overlays a compact handle on the card instead of reserving a full-width row", () => {
      render(<MessageComposer {...defaultProps} workspaceId="ws_1" initialMobileChromeOpen />)
      const handle = screen.getByTestId("composer-resize-handle")
      expect(handle.parentElement).toHaveAttribute("data-composer-card")
      expect(handle).toHaveAttribute("data-suppress-pull-refresh")
      expect(handle).toHaveClass("absolute", "w-16")
      expect(handle).not.toHaveClass("-mx-3", "h-5")
    })

    it("shows the handle only while the mobile chrome is open", () => {
      render(<MessageComposer {...defaultProps} workspaceId="ws_1" />)
      expect(screen.queryByTestId("composer-resize-handle")).not.toBeInTheDocument()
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

    it("still asks but leaves consent to the server while the answer is stale", async () => {
      const { onSubmit } = await renderAsking("reveal", sendWarning("reveal", ["stream_src"], false))
      fireEvent.click(within(screen.getByTestId("send-ask")).getByRole("button", { name: /send/i }))
      expect(onSubmit.mock.calls).toEqual([[DRAFT, undefined]])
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

    it("dismisses the question when the editor is clicked", async () => {
      await renderAsking("reveal")
      await userEvent.click(screen.getByTestId("rich-editor"))
      expect(screen.queryByTestId("send-ask")).not.toBeInTheDocument()
    })

    it("dismisses the question on Escape", async () => {
      const { onSubmit } = await renderAsking("reveal")
      fireEvent.keyDown(within(screen.getByTestId("send-ask")).getByRole("button", { name: /send/i }), {
        key: "Escape",
      })
      expect(screen.queryByTestId("send-ask")).not.toBeInTheDocument()
      expect(onSubmit).not.toHaveBeenCalled()
    })

    it("does not ask again for sources already consented to", async () => {
      const { onSubmit } = await renderAsking("reveal")
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      expect({ calls: onSubmit.mock.calls, asking: screen.queryByTestId("send-ask") }).toEqual({
        calls: [
          [DRAFT, { confirmedPrivacyWarning: true }],
          [DRAFT, { confirmedPrivacyWarning: true }],
        ],
        asking: null,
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

    it("Escape in the detail closes only the detail; the next Escape takes the question away", async () => {
      renderAskingWithDetail(revealToMany)
      await userEvent.click(screen.getByTestId("send-ask-detail-trigger"))
      await userEvent.keyboard("{Escape}")
      expect({
        detail: screen.queryByTestId("send-ask-detail"),
        asking: screen.queryByTestId("send-ask") !== null,
        focused: document.activeElement === screen.getByTestId("send-ask-detail-trigger"),
      }).toEqual({ detail: null, asking: true, focused: true })

      await userEvent.keyboard("{Escape}")
      expect(screen.queryByTestId("send-ask")).not.toBeInTheDocument()
    })

    it("the row keeps focus off its own presses but not off the detail's", async () => {
      renderAskingWithDetail(revealToMany)
      await userEvent.click(screen.getByTestId("send-ask-detail-trigger"))
      expect({
        row: fireEvent.mouseDown(screen.getByTestId("send-ask")),
        detail: fireEvent.mouseDown(within(screen.getByTestId("send-ask-detail")).getAllByRole("listitem")[0]),
        status: within(screen.getByTestId("send-ask")).getByRole("status").textContent,
      }).toEqual({ row: false, detail: true, status: expect.stringContaining("will see this message") })
    })

    it("on a phone the primary drops 'anyway' and the detail opens as a sheet", async () => {
      isMobileMockValue = true
      renderAskingWithDetail(sendWarning("unreachable"))
      const primary = within(screen.getByTestId("send-ask")).getByRole("button", { name: /^Send/ })
      await userEvent.click(screen.getByTestId("send-ask-detail-trigger"))
      expect({
        primary: primary.textContent,
        sheet: screen.getByTestId("send-ask-detail").closest("[data-vaul-drawer]") !== null,
      }).toEqual({ primary: "Send", sheet: true })
    })

    it("sends an unreachable warning without the flag after the second Enter", async () => {
      const { onSubmit } = await renderAsking("unreachable")
      expect(screen.getByTestId("send-ask").dataset.tone).toBe("unreachable")
      fireEvent.keyDown(screen.getByTestId("rich-editor"), { key: "Enter", metaKey: true })
      expect(onSubmit.mock.calls).toEqual([[DRAFT, undefined]])
    })
  })
})

import { it, expect, vi, beforeEach, afterEach } from "vitest"
import { createRef, useLayoutEffect, useState, type RefObject } from "react"
import { act, render, cleanup, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { spyOnExport } from "@/test/spy"
import * as mentionablesModule from "@/hooks/use-mentionables"
import * as emojiModule from "@/hooks/use-workspace-emoji"
import * as giphyModule from "@/hooks/use-giphy-enabled"
import * as streamCommandsModule from "@/hooks/use-stream-commands"
import * as createDocModule from "@/hooks/use-create-doc"
import * as contextsModule from "@/contexts"
import { RichEditor, type RichEditorHandle } from "@/components/editor/rich-editor"
import * as useDraftMessageModule from "./use-draft-message"
import * as useAttachmentsModule from "./use-attachments"
import { useDraftComposer } from "./use-draft-composer"

// The code block mounts a React node view, whose `flushSync` runs any pending
// effects in the middle of the paste's DOM update.
const PASTED_MARKDOWN = [
  "## Pasted heading",
  "",
  "first paragraph",
  "",
  "```ts",
  "const x = 1",
  "```",
  "",
  "tail",
].join("\n")

let setLoadedDraftId: (id: string | null) => void = () => {}
let renderedLoadedDraftId: string | null = null

beforeEach(() => {
  spyOnExport(mentionablesModule, "useMentionables").mockReturnValue((() => ({
    mentionables: [],
    isLoading: false,
  })) as never)
  spyOnExport(emojiModule, "useWorkspaceEmoji").mockReturnValue((() => ({
    emojis: [],
    emojiWeights: {},
    toEmoji: () => null,
    toShortcode: () => null,
  })) as never)
  spyOnExport(giphyModule, "useGiphyEnabled").mockReturnValue((() => false) as never)
  spyOnExport(streamCommandsModule, "useStreamCommands").mockReturnValue((() => []) as never)
  spyOnExport(createDocModule, "useCreateDoc").mockReturnValue((() => ({
    enabled: false,
    run: async () => null,
  })) as never)
  spyOnExport(contextsModule, "usePreferences").mockReturnValue((() => ({ preferences: {} })) as never)

  // The loaded-draft pointer arrives the way a Dexie live query delivers it: a
  // plain state update outside any event, so React renders it at default
  // priority and runs its passive effects in a later task.
  vi.spyOn(useDraftMessageModule, "useDraftMessage").mockImplementation(() => {
    const [loadedDraftId, setId] = useState<string | null>("draft_1")
    setLoadedDraftId = setId
    renderedLoadedDraftId = loadedDraftId
    return {
      isLoaded: true,
      contentJson: { type: "doc", content: [{ type: "paragraph" }] },
      attachments: [],
      contextRefs: [],
      loadedDraftId,
      saveDraft: vi.fn().mockResolvedValue(null),
      saveDraftDebounced: vi.fn(),
      cancelPendingSave: vi.fn(),
      addAttachment: vi.fn(),
      removeAttachment: vi.fn(),
      clearDraft: vi.fn(),
      resolveDraft: vi.fn(),
    } as unknown as ReturnType<typeof useDraftMessageModule.useDraftMessage>
  })
  vi.spyOn(useAttachmentsModule, "useAttachments").mockReturnValue({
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
  } as unknown as ReturnType<typeof useAttachmentsModule.useAttachments>)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function pasteMarkdown(editorRef: RefObject<RichEditorHandle | null>, text: string) {
  const event = new Event("paste", { cancelable: true }) as ClipboardEvent
  Object.defineProperty(event, "clipboardData", {
    value: { getData: (type: string) => (type === "text/plain" ? text : ""), files: [], types: ["text/plain"] },
  })
  editorRef.current!.getEditor()!.view.pasteText(text, event)
}

/**
 * Pastes in the gap a slow commit leaves between rendering the cleared pointer
 * and running its passive effects: a layout effect holds the commit past the
 * scheduler's 5 ms slice, so the passive effects yield to the next task and the
 * queued paste lands first — the window the CI run hit.
 */
function PasteBeforePassiveEffects({
  loadedDraftId,
  editorRef,
}: {
  loadedDraftId: string | null
  editorRef: RefObject<RichEditorHandle | null>
}) {
  useLayoutEffect(() => {
    if (loadedDraftId !== null) return
    const start = performance.now()
    while (performance.now() - start < 10) {
      // hold the commit
    }
    queueMicrotask(() => pasteMarkdown(editorRef, PASTED_MARKDOWN))
  }, [loadedDraftId, editorRef])
  return null
}

function Composer({ editorRef }: { editorRef: RefObject<RichEditorHandle | null> }) {
  const composer = useDraftComposer({ workspaceId: "ws_1", draftKey: "stream:stream_1", scopeId: "stream_1" })
  return (
    <>
      <RichEditor
        ref={editorRef}
        value={composer.content}
        onChange={composer.handleContentChange}
        onSubmit={() => undefined}
        ariaLabel="Message input"
      />
      <PasteBeforePassiveEffects loadedDraftId={renderedLoadedDraftId} editorRef={editorRef} />
    </>
  )
}

it("should keep a paste that lands before the composer reacts to its own emptied draft being removed", async () => {
  const editorRef = createRef<RichEditorHandle>()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
        <Routes>
          <Route path="/w/:workspaceId/s/:streamId" element={<Composer editorRef={editorRef} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const editor = editorRef.current!.getEditor()!
  act(() => {
    editor.commands.insertContent("text that gets cut")
  })
  act(() => {
    editor.commands.clearContent(true)
  })

  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = false
  try {
    setLoadedDraftId(null)
    await new Promise((resolve) => setTimeout(resolve, 100))
  } finally {
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
  }

  const textbox = screen.getByRole("textbox", { name: "Message input" })
  expect({
    blocks: Array.from(textbox.children).map((block) => block.textContent),
    heading: textbox.querySelector("h2")?.textContent,
    code: textbox.querySelector("pre code")?.textContent,
    doc: editor.getJSON().content?.map((block) => block.type),
  }).toEqual({
    blocks: ["Pasted heading", "first paragraph", expect.stringContaining("const x = 1"), "tail"],
    heading: "Pasted heading",
    code: "const x = 1",
    doc: ["heading", "paragraph", "codeBlock", "paragraph"],
  })
})

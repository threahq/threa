import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react"
import { EditorContent, useEditor, type Editor } from "@tiptap/react"
import type * as Y from "yjs"
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
import type { Awareness } from "y-protocols/awareness"
import { toast } from "sonner"
import { Archive, Paperclip } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { SCROLL_FADE_PX } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { PaneAttachTarget, carriesAttachment } from "@/components/panes/pane-drop"
import { createDocumentExtensions } from "@/components/editor/editor-extensions"
import { FileDropCaret, focusDropPoint } from "@/components/editor/file-drop-caret-extension"
import { EDITOR_CONTENT_CLASS } from "@/components/editor/editor-content-class"
import { EditorBehaviors, handleBeforeInput } from "@/components/editor/editor-behaviors"
import { isProseMirrorClipboardEvent } from "@/components/editor/editor-markdown"
import { serializeClipboardSlice } from "@/components/editor/clipboard-copy"
import { insertPlainText, isPlainTextPaste } from "@/components/editor/plain-text-paste"
import { insertFilesIntoEditor, namePastedImages, settleUpload } from "@/components/editor/insert-files"
import { insertPastedText } from "@/components/editor/multiline-blocks"
import {
  useMentionSuggestion,
  useChannelSuggestion,
  useEmojiSuggestion,
  useDocSuggestion,
  useDocCreateSuggestion,
} from "@/components/editor/triggers"
import { tryInsertDocChip } from "@/components/editor/in-app-link-chip"
import { EditorToolbar } from "@/components/editor/editor-toolbar"
import { ComposerPillDndProvider } from "@/components/editor/composer-pill-dnd"
import { ComposerPillActions } from "@/components/editor/composer-pill-actions"
import type { AttachmentReferenceAttrs } from "@/components/editor/attachment-reference-extension"
import { uploadGalleryType, type UploadGalleryType } from "@/components/gallery/upload-preview"
import { useGalleryAttachmentUrls, type GalleryUrlKind } from "@/components/gallery/use-gallery-attachment-urls"
import { MediaViewerContext, type MediaViewer } from "@/components/editor/media-viewer-context"
import { HistoryBackClose } from "@/components/ui/history-back-close"
import { MediaGallery, type GalleryItem } from "@/components/image-gallery"
import { attachmentContentUrl } from "@/api"
import { useMediaGallery } from "@/contexts/media-gallery-context"
import { usePreferences } from "@/contexts"
import { useBlockExitModeRef } from "@/components/editor/use-block-exit-mode-ref"
import { useRevealReady } from "@/contexts/coordinated-loading-context"
import { useMentionables, useMarkdownTriggerLookups } from "@/hooks/use-mentionables"
import { useEmoticonConversion, useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import type { EffectiveArchived } from "@/hooks/use-effective-archived"
import { useStreamName } from "@/hooks/use-stream-name"
import { useAttachments } from "@/hooks/use-attachments"
import { useIsMobile } from "@/hooks/use-mobile"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useKeyboardLift } from "@/hooks/use-keyboard-lift"
import { useInputMode } from "@/hooks/use-input-mode"
import { useLatest } from "@/hooks/use-latest"
import { keepEditorFocusProps } from "@/lib/keep-editor-focus"
import { getEffectiveEditorBindings } from "@/lib/keyboard-shortcuts"
import { cn } from "@/lib/utils"
import { useWorkspaceStream, type CachedStream } from "@/stores/workspace-store"
import type { DocSyncView } from "./use-doc-sync"
import { useDocBlockThreads } from "./use-doc-block-threads"
import { DocBlockGutter } from "./doc-block-gutter"
import { DocHistoryButtons } from "./doc-history-buttons"
import { DocTitle } from "./doc-title"
import { DocBacklinks } from "./doc-backlinks"
import { useCaretAboveToolbar } from "./use-caret-above-toolbar"
import { useDocBlockLanding } from "./use-doc-block-landing"
import { droppedFilesWithHandles, openFilesFor } from "@/lib/uploads/file-handles"

const COLUMN_CLASS = "mx-auto w-full max-w-3xl px-4 sm:px-6"

const EDITOR_SURFACE_CLASS = cn("w-full outline-hidden text-sm", EDITOR_CONTENT_CLASS)

const DROPPABLE_TEXT_TYPES = ["text/plain", "text/uri-list", "text/html"]

const DOC_SEND_MODE = { current: "cmdEnter" as const }
const NO_SUBMIT = { current: () => {} }

const pickDocHost = (row: CachedStream) => ({
  id: row.id,
  displayName: row.displayName,
  parentStreamId: row.parentStreamId,
})

interface DocPaneBodyProps {
  workspaceId: string
  docId: string
  canWrite: boolean | null
  view: DocSyncView
  archived: EffectiveArchived
  onUnarchive?: () => void
}

export function DocPaneBody({ workspaceId, docId, canWrite, view, archived, onUnarchive }: DocPaneBodyProps) {
  useRevealReady(view.phase === "error" || (view.phase === "ready" && canWrite !== null))

  if (view.phase === "error") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-sm text-muted-foreground">This doc couldn't be loaded.</p>
        <Button variant="outline" onClick={view.retry}>
          Retry
        </Button>
      </div>
    )
  }

  if (view.phase === "loading" || canWrite === null) {
    return (
      <div className={cn(COLUMN_CLASS, "space-y-3 py-8")} aria-busy="true" aria-label="Loading doc">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    )
  }

  return (
    <DocEditor
      key={view.ydoc.guid}
      workspaceId={workspaceId}
      docId={docId}
      joinCount={view.joinCount}
      ydoc={view.ydoc}
      awareness={view.presence.awareness}
      canWrite={canWrite}
      onBlur={view.flush}
      archived={archived}
      onUnarchive={onUnarchive}
    />
  )
}

interface DocEditorProps {
  workspaceId: string
  docId: string
  joinCount: number
  ydoc: Y.Doc
  awareness: Awareness
  canWrite: boolean
  onBlur: () => void
  archived: EffectiveArchived
  onUnarchive?: () => void
}

function DocEditor({
  workspaceId,
  docId,
  joinCount,
  ydoc,
  awareness,
  canWrite,
  onBlur,
  archived,
  onUnarchive,
}: DocEditorProps) {
  const isMobile = useIsMobile()
  const isTouch = useInputMode() === "touch"
  const toolbarAtBottom = useIsMobileOrCoarse()
  const { openMedia } = useMediaGallery()
  const mediaViewer = useMemo<MediaViewer>(() => ({ open: openMedia, readOnly: !canWrite }), [openMedia, canWrite])
  const threads = useDocBlockThreads(workspaceId, docId, joinCount)
  const [column, setColumn] = useState<HTMLDivElement | null>(null)
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false)

  const { mentionables } = useMentionables()
  const { getMentionType, isKnownChannel } = useMarkdownTriggerLookups(mentionables)
  const { suggestionConfig: mentionConfig, renderMentionList } = useMentionSuggestion()
  const { suggestionConfig: channelConfig, renderChannelList } = useChannelSuggestion()
  const { emojis, emojiWeights, toEmoji, fromEmoticon } = useWorkspaceEmoji(workspaceId)
  const emoticonToEmoji = useEmoticonConversion(fromEmoticon)
  const { suggestionConfig: emojiConfig, renderEmojiGrid } = useEmojiSuggestion({ emojis, emojiWeights })
  const docHost = useWorkspaceStream(workspaceId, docId, pickDocHost)?.parentStreamId ?? undefined
  const { suggestionConfig: docConfig, renderDocList } = useDocSuggestion(docHost, docId)
  const { docCreateOptions, renderDocCreateList } = useDocCreateSuggestion(docId, docId)
  const { uploadFile, imageCount } = useAttachments(workspaceId, { e2eEnabled: false })

  const markdownParseOptions = useMemo(() => ({ emojiAsText: true, isKnownChannel }), [isKnownChannel])
  const latestLookups = useLatest({ getMentionType, toEmoji, parseOptions: markdownParseOptions })
  const latestUpload = useLatest({ uploadFile, imageCount })
  const editorRef = useRef<Editor | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const placeholderIdsRef = useRef(new Set<string>())
  const { preferences } = usePreferences()
  const customBindings = preferences?.keyboardShortcuts
  const keyBindingsRef = useRef<Record<string, string>>({})
  keyBindingsRef.current = useMemo(() => getEffectiveEditorBindings(customBindings ?? {}), [customBindings])
  const blockExitModeRef = useBlockExitModeRef()

  const insertFiles = (files: File[]) => {
    const editor = editorRef.current
    if (!editor?.isEditable) return false
    return insertFilesIntoEditor(editor, files, (file) => latestUpload().uploadFile(file), {
      mediaDisplay: "inline",
      onPlaceholdersInserted: (tempIds) => tempIds.forEach((id) => placeholderIdsRef.current.add(id)),
      onUploadFailed: (tempId, error) => {
        settleUpload(editor, () =>
          editor
            .chain()
            .command(({ tr }) => {
              tr.setMeta("addToHistory", false)
              return true
            })
            .removeAttachmentReferences(tempId)
            .run()
        )
        toast.error("Couldn't upload the file", { description: error instanceof Error ? error.message : undefined })
      },
    })
  }

  useLayoutEffect(() => {
    const placeholderIds = placeholderIdsRef.current
    return () => {
      const editor = editorRef.current
      if (!editor || editor.isDestroyed) return
      const stranded = new Set<string>()
      editor.state.doc.descendants((node) => {
        if (
          node.type.name === "attachmentReference" &&
          node.attrs.status === "uploading" &&
          placeholderIds.has(node.attrs.id)
        ) {
          stranded.add(node.attrs.id)
        }
      })
      stranded.forEach((id) => editor.commands.removeAttachmentReferences(id))
    }
  }, [])

  const extensions = useMemo(
    () => [
      ...createDocumentExtensions({
        ydoc,
        awareness,
        placeholder: "Start writing…",
        mentionSuggestion: mentionConfig,
        channelSuggestion: channelConfig,
        emojiSuggestion: emojiConfig,
        docSearchSuggestion: docConfig,
        docCreate: docCreateOptions,
        toEmoji,
        emoticonToEmoji,
        workspaceId,
      }),
      EditorBehaviors.configure({
        sendModeRef: DOC_SEND_MODE,
        onSubmitRef: NO_SUBMIT,
        keyBindingsRef,
        blockExitModeRef,
      }),
      FileDropCaret.configure({ takesFiles: () => true }),
    ],
    [
      ydoc,
      awareness,
      mentionConfig,
      channelConfig,
      emojiConfig,
      docConfig,
      docCreateOptions,
      toEmoji,
      emoticonToEmoji,
      workspaceId,
    ]
  )

  const editor = useEditor({
    extensions,
    editable: canWrite,
    onBlur,
    editorProps: {
      scrollMargin: toolbarAtBottom ? { top: 5, right: 5, bottom: SCROLL_FADE_PX, left: 5 } : undefined,
      scrollThreshold: toolbarAtBottom ? { top: 0, right: 0, bottom: SCROLL_FADE_PX, left: 0 } : undefined,
      attributes: { class: EDITOR_SURFACE_CLASS, "aria-label": "Doc" },
      clipboardTextSerializer: serializeClipboardSlice,
      handlePaste: (view, event) => {
        const pasteAsPlainText = isPlainTextPaste(view)
        if (!pasteAsPlainText && isProseMirrorClipboardEvent(event)) return false

        const files = event.clipboardData?.files
        if (files && files.length > 0) {
          const handled = insertFiles(namePastedImages(Array.from(files), latestUpload().imageCount))
          if (handled) event.preventDefault()
          return handled
        }

        const text = event.clipboardData?.getData("text/plain")
        if (!text || !editorRef.current) return false
        if (!pasteAsPlainText && tryInsertDocChip(editorRef.current, text, { workspaceId, selfDocId: docId })) {
          event.preventDefault()
          return true
        }
        const insert = pasteAsPlainText ? insertPlainText : insertPastedText
        const { getMentionType, toEmoji, parseOptions } = latestLookups()
        const handled = insert(editorRef.current, text, getMentionType, toEmoji, parseOptions)
        if (handled) event.preventDefault()
        return handled
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved) return false
        const files = droppedFilesWithHandles(event.dataTransfer)
        if (files.length === 0) return false
        if (editorRef.current) focusDropPoint(editorRef.current, event)
        const handled = insertFiles(files)
        if (handled) event.preventDefault()
        return handled
      },
      handleDOMEvents: {
        beforeinput: (_view, event) => {
          const current = editorRef.current
          if (!current) return false
          const inputEvent = event as InputEvent
          if (
            inputEvent.inputType === "insertText" &&
            !current.view.composing &&
            typeof inputEvent.data === "string" &&
            tryInsertDocChip(current, inputEvent.data, { workspaceId, selfDocId: docId })
          ) {
            event.preventDefault()
            return true
          }
          return handleBeforeInput(current, inputEvent, latestLookups())
        },
      },
    },
  })
  editorRef.current = editor
  useDocBlockLanding(editor, docId)
  useKeyboardLift(rootRef, toolbarAtBottom)
  useCaretAboveToolbar(editor, scrollerRef, toolbarAtBottom)

  useEffect(() => {
    if (editor && editor.isEditable !== canWrite) editor.setEditable(canWrite)
  }, [editor, canWrite])

  const [focused, setFocused] = useState(false)
  useEffect(() => {
    if (!editor) return
    const onFocus = () => setFocused(true)
    const onBlur = () => setFocused(false)
    editor.on("focus", onFocus)
    editor.on("blur", onBlur)
    return () => {
      editor.off("focus", onFocus)
      editor.off("blur", onBlur)
    }
  }, [editor])

  const onDragOver = (event: DragEvent) => {
    if (!carriesAttachment(event.dataTransfer)) return
    event.preventDefault()
    if (!canWrite) event.dataTransfer.dropEffect = "none"
  }
  const fileInputRef = useRef<HTMLInputElement>(null)
  const onFilesPicked = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ""
    if (files.length === 0 || !editor) return
    editor.commands.focus()
    insertFiles(files)
  }

  const attachAtEnd = (files: File[]) => {
    editor?.commands.focus("end")
    return insertFiles(files)
  }
  const onDrop = (event: DragEvent) => {
    if (event.defaultPrevented || !carriesAttachment(event.dataTransfer)) return
    if (canWrite && editor) {
      if (attachAtEnd(droppedFilesWithHandles(event.dataTransfer))) {
        event.preventDefault()
        return
      }
    }
    if (!DROPPABLE_TEXT_TYPES.some((type) => event.dataTransfer.getData(type))) event.preventDefault()
  }

  const toolbar = canWrite && (
    <div
      className={cn(COLUMN_CLASS, "shrink-0", toolbarAtBottom && "relative py-1.5")}
      onMouseDown={keepEditorFocusProps(toolbarAtBottom).onMouseDown}
    >
      {toolbarAtBottom && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-full bg-linear-to-t from-background to-transparent"
          style={{ height: SCROLL_FADE_PX }}
        />
      )}
      <EditorToolbar
        editor={editor}
        isVisible
        inline
        inlinePosition={toolbarAtBottom ? "foot" : "above"}
        linkPopoverOpen={linkPopoverOpen}
        onLinkPopoverOpenChange={setLinkPopoverOpen}
        showSpecialInputControls={isMobile}
        touch={isTouch}
        trailingContent={
          <>
            <DocHistoryButtons editor={editor} ydoc={ydoc} docId={docId} touch={isTouch} />
            <AttachButton
              touch={isTouch}
              onAttach={() =>
                openFilesFor(fileInputRef.current, {
                  onChange: onFilesPicked,
                  preferInput: isMobile || isTouch,
                })
              }
            />
          </>
        }
      />
      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={onFilesPicked} />
    </div>
  )

  return (
    <MediaViewerContext.Provider value={mediaViewer}>
      <ComposerPillDndProvider editor={editor}>
        <div
          ref={rootRef}
          className="flex h-full flex-col"
          data-suppress-pull-refresh="true"
          data-refuses-files={canWrite ? undefined : ""}
          onDragOver={onDragOver}
          onDrop={onDrop}
        >
          {isMobile && <HistoryBackClose open={focused} onClose={() => editor?.commands.blur()} />}
          {!toolbarAtBottom && toolbar}
          {archived.isArchived && (
            <DocArchivedBar
              workspaceId={workspaceId}
              sealedById={archived.ownArchived ? null : archived.sealedById}
              onUnarchive={onUnarchive}
            />
          )}
          <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
            <div
              ref={setColumn}
              className={cn(
                COLUMN_CLASS,
                "relative flex min-h-full flex-col py-8 pr-10",
                archived.isArchived && "opacity-60 grayscale"
              )}
            >
              <DocTitle
                workspaceId={workspaceId}
                docId={docId}
                canWrite={canWrite}
                onSubmit={() => editor?.commands.focus("start")}
                className="mb-4"
              />
              <EditorContent editor={editor} />
              <DocBlockGutter
                editor={editor}
                container={column}
                docId={docId}
                threads={threads}
                canComment={canWrite}
              />
              <DocBacklinks workspaceId={workspaceId} docId={docId} />
              {renderMentionList()}
              {renderChannelList()}
              {renderEmojiGrid()}
              {renderDocList()}
              {renderDocCreateList()}
              {canWrite && (
                <div
                  className="min-h-24 flex-1 cursor-text"
                  aria-hidden="true"
                  onMouseDown={(event) => {
                    event.preventDefault()
                    editor?.commands.focus("end")
                  }}
                />
              )}
            </div>
          </div>
          {toolbarAtBottom && toolbar}
        </div>
        <PaneAttachTarget root={rootRef} attach={canWrite && editor ? attachAtEnd : null} />
        {canWrite && <ComposerPillActions editor={editor} />}
        <DocGallery editor={editor} workspaceId={workspaceId} />
      </ComposerPillDndProvider>
    </MediaViewerContext.Provider>
  )
}

interface DocArchivedBarProps {
  workspaceId: string
  sealedById: string | null
  onUnarchive?: () => void
}

function DocArchivedBar({ workspaceId, sealedById, onUnarchive }: DocArchivedBarProps) {
  const sealedByName = useStreamName(workspaceId, sealedById ?? "", "activity")
  return (
    <div className="shrink-0 border-b bg-muted">
      <div className={cn(COLUMN_CLASS, "flex min-h-11 items-center gap-2 py-1.5 text-sm font-medium")}>
        <Archive className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{sealedByName ? `Archived with ${sealedByName}` : "Archived"}</span>
        {onUnarchive && (
          <Button variant="outline" className="shrink-0" onClick={onUnarchive}>
            Unarchive
          </Button>
        )}
      </div>
    </div>
  )
}

function docGalleryItems(doc: ProseMirrorNode, workspaceId: string, urls: Map<string, string>): GalleryItem[] {
  const items: GalleryItem[] = []
  const seen = new Set<string>()
  doc.descendants((node) => {
    if (node.type.name !== "attachmentReference") return
    const attrs = node.attrs as AttachmentReferenceAttrs
    const type = uploadGalleryType(attrs)
    if (!type || attrs.status !== "uploaded" || seen.has(attrs.id)) return
    seen.add(attrs.id)
    const base = { filename: attrs.filename, attachmentId: attrs.id }
    if (type === "image") {
      const thumbnailUrl = attachmentContentUrl(workspaceId, attrs.id, { variant: "thumbnail" })
      items.push({ ...base, type, url: attachmentContentUrl(workspaceId, attrs.id), thumbnailUrl })
    } else if (type === "video") items.push({ ...base, type, url: urls.get(attrs.id) ?? "", thumbnailUrl: "" })
    else items.push({ ...base, type, url: urls.get(attrs.id) ?? "" })
  })
  return items
}

function galleryUrlKind(type: UploadGalleryType | null): GalleryUrlKind {
  if (!type || type === "image") return null
  return type === "video" ? "video" : "document"
}

function DocGallery({ editor, workspaceId }: { editor: Editor | null; workspaceId: string }) {
  const { mediaAttachmentId, openMedia, closeMedia } = useMediaGallery()
  const [doc, setDoc] = useState<ProseMirrorNode | null>(null)
  const open = mediaAttachmentId !== null

  useEffect(() => {
    if (!editor || !open) return
    const sync = () => setDoc(editor.state.doc)
    sync()
    editor.on("update", sync)
    return () => {
      editor.off("update", sync)
    }
  }, [editor, open])

  const selected = useMemo(() => {
    if (!doc || !mediaAttachmentId) return null
    let found: AttachmentReferenceAttrs | null = null
    doc.descendants((node) => {
      if (!found && node.type.name === "attachmentReference" && node.attrs.id === mediaAttachmentId) {
        found = node.attrs as AttachmentReferenceAttrs
      }
      return !found
    })
    return found
  }, [doc, mediaAttachmentId])
  const urls = useGalleryAttachmentUrls(
    workspaceId,
    mediaAttachmentId,
    galleryUrlKind(selected && uploadGalleryType(selected))
  )

  const items = useMemo(() => (doc ? docGalleryItems(doc, workspaceId, urls) : []), [doc, workspaceId, urls])
  const index = items.findIndex((item) => item.attachmentId === mediaAttachmentId)
  return (
    <MediaGallery
      isOpen={index !== -1}
      onClose={closeMedia}
      items={items}
      initialIndex={Math.max(0, index)}
      workspaceId={workspaceId}
      onItemChange={openMedia}
    />
  )
}

function AttachButton({ touch, onAttach }: { touch: boolean; onAttach: () => void }) {
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Attach files"
      className="shrink-0 p-0"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onAttach}
    >
      <Paperclip className="h-4 w-4" />
    </Button>
  )
  if (touch) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="bottom" className="text-xs">
        Attach files
      </TooltipContent>
    </Tooltip>
  )
}

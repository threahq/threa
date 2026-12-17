import {
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useContext,
  useMemo,
  forwardRef,
  useImperativeHandle,
} from "react"
import { isAndroid, isiOS } from "@tiptap/core"
import { flushSync } from "react-dom"
import { useEditor, EditorContent, type Editor } from "@tiptap/react"
import { GapCursor } from "@tiptap/pm/gapcursor"
import type { ResolvedPos } from "@tiptap/pm/model"
import { Selection, type PluginKey } from "@tiptap/pm/state"
import { useParams } from "react-router-dom"
import { ComposerPillDndProvider } from "./composer-pill-dnd"
import { countAttachmentReferences } from "./attachment-reference-counts"
import { buildImageIndexByAttachment } from "@/components/timeline/attachment-image-index"
import { findUploadJob } from "@/lib/uploads/upload-manager"
import { createEditorExtensions } from "./editor-extensions"
import { FileDropCaret, focusDropPoint } from "./file-drop-caret-extension"
import { insertFilesIntoEditor, namePastedImages } from "./insert-files"
import { EDITOR_CONTENT_CLASS } from "./editor-content-class"
import { applyExternalEditorContent } from "./apply-external-content"
import { ReferenceAudienceContext, NO_REFERENCE_AUDIENCE } from "./reference-audience-context"
import { ComposerPillActions } from "./composer-pill-actions"
import { getDictationChunkPositions } from "./dictation-chunk-extension"
import { EditorBehaviors, isSuggestionActive } from "./editor-behaviors"
import { useBlockExitModeRef } from "./use-block-exit-mode-ref"
import { openSelectedMath } from "./math-extension"
import { EditorToolbar } from "./editor-toolbar"
import { serializeToMarkdown, parseMarkdown, isProseMirrorClipboardEvent } from "./editor-markdown"
import { serializeClipboardSlice } from "./clipboard-copy"
import { insertPlainText, isPlainTextPaste } from "./plain-text-paste"
import { handleBeforeInputLinkPaste, pasteLinkOverSelection } from "./paste-link-over-selection"
import {
  useMentionSuggestion,
  useChannelSuggestion,
  useCommandSuggestion,
  useEmojiSuggestion,
  useMemoSuggestion,
  useDocSuggestion,
  useDocCreateSuggestion,
  useCommandArgPicker,
  useAttachmentPicker,
  isDocCreatePending,
} from "./triggers"
import { parseMemoUrl } from "@/lib/memo-url"
import { tryInsertDocChip, tryInsertInAppLinkChip } from "./in-app-link-chip"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { getPerfCapture } from "@/lib/perf/capture"
import { readDroppedUrl } from "@/lib/stream-drag"
import { MentionPluginKey } from "./triggers/mention-extension"
import { CommandPluginKey } from "./triggers/command-extension"
import { EmojiPluginKey } from "./triggers/emoji-extension"
import { EmojiGlyphPluginKey } from "./emoji-glyph-extension"
import { shouldRemoveTriggerOnToggle, type SuggestionPluginState } from "./trigger-toggle"
import {
  handleBeforeInputAtomDelete,
  handleBeforeInputGraphemeDelete,
  handleBeforeInputKeyboardPaste,
  handleBeforeInputNewline,
  insertPastedText,
} from "./multiline-blocks"
import { useMentionables, useMarkdownTriggerLookups } from "@/hooks/use-mentionables"
import { useEmoticonConversion, useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useGiphyEnabled } from "@/hooks/use-giphy-enabled"
import { GiphyPickerDialog } from "./giphy-picker-dialog"
import { SnippetEditorDialog } from "./snippet-editor-dialog"
import {
  shouldConvertPasteToSnippet,
  defaultSnippetFilename,
  detectSnippetFormat,
  snippetMimeForFilename,
  SNIPPET_FALLBACK_FILENAME,
} from "./snippet-paste"
import type { EmojiEntry, GiphyGif, ReferenceAudience } from "@threahq/types"
import { cn } from "@/lib/utils"
import { PaneFocusContext } from "@/components/panes/pane-focus"
import { usePreferences } from "@/contexts"
import { getEffectiveEditorBindings, getEffectiveKeyBinding, matchesKeyBinding } from "@/lib/keyboard-shortcuts"
import type { PendingAttachment, UploadResult } from "@/hooks/use-attachments"
import type {
  MessageSendMode,
  JSONContent,
  VoiceReplacementAckStatus,
  VoiceTranscriptReplacementSourceV4,
} from "@threahq/types"
import type { MentionStreamContext } from "@/hooks/use-mentionables"
import { droppedFilesWithHandles } from "@/lib/uploads/file-handles"

export interface RichEditorHandle {
  focus(): void
  focusAfterQuoteReply(): void
  insertMention(): void
  insertSlash(): void
  insertEmoji(): void
  openSnippetEditor(): void
  insertFiles(files: File[]): boolean
  insertDroppedLink(data: DataTransfer): void
  cancelPendingInlineUpload(): void
  removeAttachmentReferences(attachmentId: string): void
  insertTranscribedText(text: string, options?: { joinPrevious?: boolean }): void
  setDictationInterim(text: string): void
  insertDictationChunk(args: {
    chunkId: string
    contentJson: JSONContent
    afterChunkId?: string
    joinPrevious?: boolean
  }): boolean
  replaceDictationChunk?(args: { chunkId: string; contentJson: JSONContent }): boolean
  replaceDictationChunks?(args: {
    sources: VoiceTranscriptReplacementSourceV4[]
    resultChunkId: string
    contentJson: JSONContent
  }): VoiceReplacementAckStatus
  lockDictationChunk(args: { chunkId: string }): void
  lockAllDictationChunks(): void
  getDictationChunkContent?(chunkId: string): JSONContent | null
  getEditor(): import("@tiptap/react").Editor | null
}

const NO_TRAY_ATTACHMENTS: readonly PendingAttachment[] = []

function isValidGapCursorPosition($pos: ResolvedPos): boolean {
  const gapCursor = GapCursor as typeof GapCursor & {
    valid?: (position: ResolvedPos) => boolean
  }

  return gapCursor.valid?.($pos) ?? false
}

interface RichEditorProps {
  value: JSONContent
  onChange: (json: JSONContent) => void
  onSubmit: () => void
  onFileUpload?: (file: File) => Promise<UploadResult>
  imageCount?: number
  placeholder?: string
  disabled?: boolean
  className?: string
  messageSendMode?: MessageSendMode
  autoFocus?: boolean
  scopeId?: string
  staticToolbarOpen?: boolean
  disableSelectionToolbar?: boolean
  onEditLastMessage?: () => void
  onHistoryStep?: (delta: -1 | 1) => void
  toolbarTrailingContent?: React.ReactNode
  belowToolbarContent?: React.ReactNode
  ariaLabel: string
  ariaDescribedBy?: string
  ariaErrorMessage?: string
  blurOnEscape?: boolean
  onEscapeBlur?: () => void
  onFocus?: () => void
  streamContext?: MentionStreamContext
  memoAnchorStreamId?: string
  audienceByStreamId?: ReadonlyMap<string, ReferenceAudience>
  commandStreamId?: string | null
  includeStreamCommands?: boolean
  enableMentions?: boolean
  enableChannels?: boolean
  enableCommands?: boolean
  enableEmoji?: boolean
  jumboEmojiMax?: number | null
  enableMemoEmbed?: boolean
  enableDocEmbed?: boolean
  trayAttachments?: readonly PendingAttachment[]
  onRequestFileUpload?: () => void
}

function isEditorCompletelyEmpty(editor: import("@tiptap/react").Editor | null | undefined): boolean {
  if (!editor) {
    return false
  }

  const { doc } = editor.state
  return (
    doc.childCount === 1 &&
    !!doc.firstChild &&
    doc.firstChild.type.name === "paragraph" &&
    doc.firstChild.content.size === 0
  )
}

function hasNoTypedText(editor: import("@tiptap/react").Editor | null | undefined): boolean {
  if (!editor) {
    return false
  }

  const { doc } = editor.state
  const block = doc.firstChild
  if (doc.childCount !== 1 || block?.type.name !== "paragraph") {
    return false
  }

  let hasReference = false
  let onlyWhitespace = true
  block.forEach((node) => {
    if (node.type.name === "attachmentReference") {
      hasReference = true
    } else if (!node.isText || node.text?.trim()) {
      onlyWhitespace = false
    }
  })
  return onlyWhitespace && (hasReference || block.content.size === 0)
}

function submitFromKeyboard(editor: Editor | null, onSubmitRef: { current: () => void }) {
  if (editor) flushSync(() => editor.commands.commitEmoticon())
  onSubmitRef.current()
}

function emojiAtomToEditableText(
  node: JSONContent,
  toEmoji?: (shortcode: string) => string | null,
  getEmoji?: (shortcode: string) => EmojiEntry | undefined
): JSONContent {
  if (node.type === "emoji") {
    const shortcode = typeof node.attrs?.shortcode === "string" ? node.attrs.shortcode : ""
    if (shortcode && getEmoji?.(shortcode)?.type === "custom") return node
    const emoji = typeof node.attrs?.emoji === "string" ? node.attrs.emoji : toEmoji?.(shortcode)
    if (!emoji && shortcode && toEmoji) return node
    return {
      type: "text",
      text: emoji ?? (shortcode ? `:${shortcode}:` : "\uFFFC"),
      marks: node.marks,
    }
  }

  if (!node.content) {
    return node
  }

  return {
    ...node,
    content: node.content.map((child) => emojiAtomToEditableText(child, toEmoji, getEmoji)),
  }
}

export const RichEditor = forwardRef<RichEditorHandle, RichEditorProps>(function RichEditor(
  {
    value,
    onChange,
    onSubmit,
    onFileUpload,
    imageCount = 0,
    placeholder = "Type a message...",
    disabled = false,
    className,
    messageSendMode = "enter",
    autoFocus = false,
    scopeId,
    staticToolbarOpen = false,
    disableSelectionToolbar = false,
    onEditLastMessage,
    onHistoryStep,
    toolbarTrailingContent,
    belowToolbarContent,
    ariaLabel,
    ariaDescribedBy,
    ariaErrorMessage,
    blurOnEscape = false,
    onEscapeBlur,
    onFocus: onFocusProp,
    streamContext,
    memoAnchorStreamId,
    audienceByStreamId = NO_REFERENCE_AUDIENCE,
    commandStreamId,
    includeStreamCommands,
    enableMentions = true,
    enableChannels = true,
    enableCommands = true,
    enableEmoji = true,
    jumboEmojiMax = null,
    enableMemoEmbed = true,
    enableDocEmbed = enableMemoEmbed,
    trayAttachments,
    onRequestFileUpload,
  },
  ref
) {
  const containerRef = useRef<HTMLDivElement>(null)
  const isInternalUpdate = useRef(false)
  const lastEmittedValueRef = useRef<JSONContent | null>(null)
  const [externalSyncNonce, setExternalSyncNonce] = useState(0)
  const externalSyncFailuresRef = useRef(0)
  const [isFocused, setIsFocused] = useState(false)
  const [hasSelection, setHasSelection] = useState(false)
  const [isInTable, setIsInTable] = useState(false)
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [toolbarVisible, setToolbarVisible] = useState(false)
  const hideTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isInviteMode = useMemo(() => {
    if (!value || !value.content || value.content.length === 0) return false
    const firstBlock = value.content[0]
    const firstInline = firstBlock?.content?.[0]
    if (firstInline?.type === "slashCommand" && firstInline.attrs?.name === "invite") return true
    const firstText = firstInline?.text ?? ""
    return typeof firstText === "string" && /^\/invite\b/.test(firstText)
  }, [value])

  const mentionStreamContext = useMemo<MentionStreamContext | undefined>(() => {
    if (!streamContext) return undefined
    return { ...streamContext, inviteMode: isInviteMode }
  }, [streamContext, isInviteMode])

  const { workspaceId } = useParams<{ workspaceId: string }>()

  const giphyEnabled = useGiphyEnabled(workspaceId) && enableCommands
  const [giphyOpen, setGiphyOpen] = useState(false)

  const [snippetDraft, setSnippetDraft] = useState<{ text: string; filename: string } | null>(null)
  const snippetInsertPosRef = useRef<number | null>(null)
  const pendingUploadInsertPosRef = useRef<number | null>(null)
  const snippetCountRef = useRef(0)
  const snippetEnabled = !!onFileUpload && enableCommands
  const canUploadFromPicker = !!onFileUpload && !!onRequestFileUpload
  const attachmentCommandEnabled = enableCommands && (canUploadFromPicker || (trayAttachments ?? []).length > 0)

  const openSnippetEditor = useCallback(() => {
    const editorInstance = editorRef.current
    if (!editorInstance || !onFileUploadRef.current) return
    snippetInsertPosRef.current = editorInstance.state.selection.from
    snippetCountRef.current += 1
    setSnippetDraft({ text: "", filename: defaultSnippetFilename(snippetCountRef.current) })
  }, [])

  const openAttachmentPickerRef = useRef<() => void>(() => {})
  const openAttachmentPicker = useCallback(() => openAttachmentPickerRef.current(), [])

  const { mentionables } = useMentionables()
  const { getMentionType, isKnownChannel } = useMarkdownTriggerLookups(mentionables)
  const { suggestionConfig: mentionConfig, renderMentionList } = useMentionSuggestion(mentionStreamContext)
  const { suggestionConfig: channelConfig, renderChannelList } = useChannelSuggestion()
  const { docCreateOptions, renderDocCreateList, canCreate: canCreateDoc } = useDocCreateSuggestion(memoAnchorStreamId)
  const {
    suggestionConfig: commandConfig,
    renderCommandList,
    isKnownCommand: isKnownSlashCommand,
    pickableArgsFor,
    commandArgsFor,
  } = useCommandSuggestion({
    includeMemoSearch: enableMemoEmbed,
    includeDocSearch: enableDocEmbed,
    includeDocCreate: enableDocEmbed && canCreateDoc,
    includeGiphy: giphyEnabled,
    includeSnippet: snippetEnabled,
    includeAttachment: attachmentCommandEnabled,
    onOpenGiphy: () => setGiphyOpen(true),
    onOpenSnippet: openSnippetEditor,
    onOpenAttachment: openAttachmentPicker,
    commandStreamId,
    includeStreamCommands,
  })
  const { suggestionConfig: memoConfig, renderMemoList } = useMemoSuggestion(memoAnchorStreamId)
  const { suggestionConfig: docConfig, renderDocList } = useDocSuggestion(memoAnchorStreamId)
  const insertLinkChip = useStableCallback(
    (editor: import("@tiptap/react").Editor, text: string, at?: number) =>
      (enableDocEmbed && workspaceId !== undefined && tryInsertDocChip(editor, text, { workspaceId }, at)) ||
      tryInsertInAppLinkChip(editor, text, at)
  )

  const { emojis, emojiWeights, toEmoji, getEmoji, fromEmoticon } = useWorkspaceEmoji(workspaceId ?? "")
  const toEmojiStable = useStableCallback(toEmoji)
  const getEmojiStable = useStableCallback(getEmoji)
  const emoticonToEmoji = useEmoticonConversion(fromEmoticon)
  const { suggestionConfig: emojiConfig, renderEmojiGrid } = useEmojiSuggestion({ emojis, emojiWeights })

  const getMentionTypeRef = useRef(getMentionType)
  getMentionTypeRef.current = getMentionType
  const toEmojiRef = useRef(toEmoji)
  toEmojiRef.current = toEmoji
  const markdownParseOptions = useMemo(
    () => ({
      enableMentions,
      enableChannels,
      isKnownChannel,
      enableSlashCommands: enableCommands,
      isKnownCommand: enableCommands ? isKnownSlashCommand : undefined,
      enableEmoji,
      emojiAsText: true,
    }),
    [enableMentions, enableChannels, isKnownChannel, enableCommands, enableEmoji, isKnownSlashCommand]
  )
  const markdownParseOptionsRef = useRef(markdownParseOptions)
  markdownParseOptionsRef.current = markdownParseOptions
  const editableValue = useMemo(
    () => (enableEmoji ? emojiAtomToEditableText(value, toEmoji, getEmoji) : emojiAtomToEditableText(value)),
    [value, enableEmoji, toEmoji, getEmoji]
  )

  const onFileUploadRef = useRef(onFileUpload)
  onFileUploadRef.current = onFileUpload

  const uploadScopeVersionRef = useRef(0)
  const uploadScopeIdRef = useRef(scopeId)
  if (uploadScopeIdRef.current !== scopeId) {
    uploadScopeIdRef.current = scopeId
    uploadScopeVersionRef.current += 1
  }

  const imageCountRef = useRef(imageCount)
  imageCountRef.current = imageCount

  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit
  const messageSendModeRef = useRef(messageSendMode)
  messageSendModeRef.current = messageSendMode
  const onEditLastMessageRef = useRef(onEditLastMessage)
  onEditLastMessageRef.current = onEditLastMessage
  const onHistoryStepRef = useRef(onHistoryStep)
  onHistoryStepRef.current = onHistoryStep
  const onEscapeBlurRef = useRef(onEscapeBlur)
  onEscapeBlurRef.current = onEscapeBlur

  const { preferences } = usePreferences()
  const customBindings = preferences?.keyboardShortcuts ?? {}
  const effectiveEditorBindings = useMemo(() => getEffectiveEditorBindings(customBindings), [customBindings])
  const keyBindingsRef = useRef<Record<string, string>>({})
  keyBindingsRef.current = effectiveEditorBindings
  const blockExitModeRef = useBlockExitModeRef()
  const paneFocusBindingRef = useRef<string | undefined>(undefined)
  const paneFocus = useContext(PaneFocusContext)
  paneFocusBindingRef.current = paneFocus ? getEffectiveKeyBinding("togglePaneFocus", customBindings) : undefined

  const editorRef = useRef<ReturnType<typeof useEditor>>(null)
  const onFocusRef = useRef(onFocusProp)
  const autoFocusRef = useRef(autoFocus)

  const { renderArgPicker, handleArgPickerKeyDown } = useCommandArgPicker(editorRef, pickableArgsFor)
  const argPickerKeyDownRef = useRef(handleArgPickerKeyDown)
  argPickerKeyDownRef.current = handleArgPickerKeyDown

  const onRequestFileUploadRef = useRef(onRequestFileUpload)
  onRequestFileUploadRef.current = onRequestFileUpload
  const requestAttachmentUpload = useCallback((anchorPos: number) => {
    pendingUploadInsertPosRef.current = anchorPos
    onRequestFileUploadRef.current?.()
  }, [])
  const {
    openAttachmentPicker: openPicker,
    renderAttachmentPicker,
    handleAttachmentPickerKeyDown,
    isAttachmentPickerOpen,
  } = useAttachmentPicker(editorRef, {
    attachments: trayAttachments ?? NO_TRAY_ATTACHMENTS,
    onRequestUpload: canUploadFromPicker ? requestAttachmentUpload : undefined,
  })
  openAttachmentPickerRef.current = openPicker
  const attachmentPickerKeyDownRef = useRef(handleAttachmentPickerKeyDown)
  attachmentPickerKeyDownRef.current = handleAttachmentPickerKeyDown
  const attachmentPickerOpenRef = useRef(isAttachmentPickerOpen)
  attachmentPickerOpenRef.current = isAttachmentPickerOpen

  const lastParsedState = useRef({ count: mentionables.length, hasCurrentUser: false })
  const pendingMentionReparse = useRef(false)
  const extensions = useMemo(
    () => [
      ...createEditorExtensions({
        placeholder,
        mentionSuggestion: enableMentions ? mentionConfig : undefined,
        channelSuggestion: enableChannels ? channelConfig : undefined,
        commandSuggestion: enableCommands ? commandConfig : undefined,
        commandArgsFor: enableCommands ? commandArgsFor : undefined,
        emojiSuggestion: enableEmoji ? emojiConfig : undefined,
        memoSearchSuggestion: enableMemoEmbed ? memoConfig : undefined,
        docSearchSuggestion: enableDocEmbed ? docConfig : undefined,
        docCreate: enableDocEmbed ? docCreateOptions : undefined,
        toEmoji: enableEmoji ? toEmojiStable : undefined,
        getEmoji: enableEmoji ? getEmojiStable : undefined,
        emoticonToEmoji: enableEmoji ? emoticonToEmoji : undefined,
        workspaceId,
      }),
      FileDropCaret.configure({ takesFiles: () => onFileUploadRef.current !== undefined }),
      EditorBehaviors.configure({
        sendModeRef: messageSendModeRef,
        onSubmitRef: onSubmitRef,
        keyBindingsRef: keyBindingsRef,
        blockExitModeRef,
      }),
    ],
    [
      placeholder,
      mentionConfig,
      channelConfig,
      commandConfig,
      commandArgsFor,
      emojiConfig,
      memoConfig,
      docConfig,
      docCreateOptions,
      emoticonToEmoji,
      enableMentions,
      enableChannels,
      enableCommands,
      enableEmoji,
      enableMemoEmbed,
      enableDocEmbed,
      workspaceId,
    ]
  )

  const shouldBeVisible =
    !staticToolbarOpen &&
    !disableSelectionToolbar &&
    ((isFocused && hasSelection) || (isFocused && isInTable) || linkPopoverOpen || dropdownOpen)
  useEffect(() => {
    if (shouldBeVisible) {
      if (hideTimeoutRef.current) {
        clearTimeout(hideTimeoutRef.current)
        hideTimeoutRef.current = null
      }
      setToolbarVisible(true)
    } else {
      hideTimeoutRef.current = setTimeout(() => {
        setToolbarVisible(false)
      }, 150)
    }
    return () => {
      if (hideTimeoutRef.current) {
        clearTimeout(hideTimeoutRef.current)
      }
    }
  }, [shouldBeVisible])

  const handleFilesInsert = useCallback(
    (files: File[], editorInstance: ReturnType<typeof useEditor> | null): boolean => {
      const uploadFn = onFileUploadRef.current
      if (!uploadFn || !editorInstance) return false
      const uploadScopeVersion = uploadScopeVersionRef.current
      return insertFilesIntoEditor(editorInstance, files, uploadFn, {
        isStillTargeting: () =>
          uploadScopeVersion === uploadScopeVersionRef.current && editorRef.current === editorInstance,
      })
    },
    []
  )

  const insertFiles = useCallback(
    (files: File[]): boolean => {
      const editorInstance = editorRef.current
      const anchorPos = pendingUploadInsertPosRef.current
      pendingUploadInsertPosRef.current = null
      if (anchorPos !== null && editorInstance && !editorInstance.isDestroyed) {
        editorInstance
          .chain()
          .focus()
          .setTextSelection(Math.min(anchorPos, editorInstance.state.doc.content.size))
          .run()
      }
      return handleFilesInsert(files, editorInstance)
    },
    [handleFilesInsert]
  )

  const insertDroppedLink = useCallback(
    (data: DataTransfer) => {
      const current = editorRef.current
      const url = readDroppedUrl(data)
      if (!current?.isEditable || !url) return
      const { to, $to } = current.state.selection
      if ($to.parent.type.spec.code || !insertLinkChip(current, url, to)) {
        current.chain().focus(to).insertContent({ type: "text", text: url }).run()
      }
    },
    [insertLinkChip]
  )

  const cancelPendingInlineUpload = useCallback(() => {
    pendingUploadInsertPosRef.current = null
  }, [])

  const removeAttachmentReferences = useCallback((attachmentId: string) => {
    const editorInstance = editorRef.current
    if (!editorInstance || editorInstance.isDestroyed) return
    editorInstance.commands.removeAttachmentReferences(attachmentId)
  }, [])

  const handleSnippetSave = useCallback(
    ({ text, filename }: { text: string; filename: string }) => {
      const editorInstance = editorRef.current
      const insertPos = snippetInsertPosRef.current
      setSnippetDraft(null)
      snippetInsertPosRef.current = null
      const uploadFn = onFileUploadRef.current
      if (!editorInstance || editorInstance.isDestroyed || !uploadFn) return

      const safeName = filename.trim() || SNIPPET_FALLBACK_FILENAME
      const file = new File([text], safeName, { type: snippetMimeForFilename(safeName) })

      const chain = editorInstance.chain().focus()
      if (insertPos != null) {
        const clamped = Math.min(insertPos, editorInstance.state.doc.content.size)
        chain.setTextSelection(clamped)
      }
      chain.run()

      handleFilesInsert([file], editorInstance)
    },
    [handleFilesInsert]
  )

  const handleGifSelect = useCallback((gif: GiphyGif) => {
    const editorInstance = editorRef.current
    if (!editorInstance || editorInstance.isDestroyed) return
    editorInstance
      .chain()
      .focus()
      .insertGiphyEmbed({ giphyUrl: gif.previewUrl, title: gif.title, width: gif.width, height: gif.height })
      .run()
  }, [])

  const editor = useEditor({
    extensions,
    content: editableValue,
    editable: !disabled,
    onCreate: ({ editor }) => {
      if (isiOS() || isAndroid()) {
        if (autoFocusRef.current) editor.commands.focus("end")
        return
      }
      const focusedAtCreate = document.activeElement
      const focusWhenAttached = () => {
        if (!autoFocusRef.current || editor.isDestroyed) return
        const focused = document.activeElement
        if (focused !== focusedAtCreate && focused !== document.body) return
        if (!editor.view.dom.isConnected) {
          requestAnimationFrame(focusWhenAttached)
          return
        }
        editor.view.focus()
        editor.view.dispatch(editor.state.tr.setSelection(Selection.atEnd(editor.state.doc)).scrollIntoView())
      }
      requestAnimationFrame(focusWhenAttached)
    },
    onUpdate: ({ editor }) => {
      if (isInternalUpdate.current) return
      const content = editor.getJSON()
      lastEmittedValueRef.current = content
      onChange(content)
    },
    onFocus: () => {
      setIsFocused(true)
      onFocusRef.current?.()
    },
    onBlur: () => {
      setIsFocused(false)
      setDropdownOpen(false)
    },
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": ariaLabel,
        "aria-multiline": "true",
        ...(ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {}),
        ...(ariaErrorMessage ? { "aria-invalid": "true", "aria-errormessage": ariaErrorMessage } : {}),
        class: cn("min-h-[40px] max-h-[200px] overflow-y-auto w-full py-2 outline-none text-sm", EDITOR_CONTENT_CLASS),
      },
      clipboardTextSerializer: serializeClipboardSlice,
      handlePaste: (view, event) => {
        const pasteAsPlainText = isPlainTextPaste(view)

        if (!pasteAsPlainText && isProseMirrorClipboardEvent(event)) {
          return false
        }

        const files = event.clipboardData?.files
        if (files && files.length > 0 && onFileUploadRef.current && editorRef.current) {
          event.preventDefault()
          handleFilesInsert(namePastedImages(Array.from(files), imageCountRef.current), editorRef.current)
          return true
        }

        const text = event.clipboardData?.getData("text/plain")
        if (!text || !editorRef.current) {
          return false
        }

        if (!pasteAsPlainText && pasteLinkOverSelection(editorRef.current, text)) {
          event.preventDefault()
          return true
        }

        if (!pasteAsPlainText && enableMemoEmbed) {
          const memoId = parseMemoUrl(text.trim())
          if (memoId) {
            editorRef.current.commands.insertMemoEmbed({ memoId })
            event.preventDefault()
            return true
          }
        }

        if (!pasteAsPlainText && insertLinkChip(editorRef.current, text)) {
          event.preventDefault()
          return true
        }

        if (onFileUploadRef.current && shouldConvertPasteToSnippet(text)) {
          event.preventDefault()
          snippetInsertPosRef.current = editorRef.current.state.selection.from
          snippetCountRef.current += 1
          const detected = detectSnippetFormat(text)
          setSnippetDraft({ text, filename: defaultSnippetFilename(snippetCountRef.current, detected.extension) })
          return true
        }

        const insert = pasteAsPlainText ? insertPlainText : insertPastedText
        const handled = insert(
          editorRef.current,
          text,
          enableMentions ? getMentionTypeRef.current : undefined,
          enableEmoji ? toEmojiRef.current : undefined,
          markdownParseOptionsRef.current
        )
        if (handled) {
          event.preventDefault()
        }

        return handled
      },
      handleDOMEvents: {
        beforeinput: (_view, event) => {
          const editor = editorRef.current
          if (!editor) return false

          const suggestionActive = isSuggestionActive(editor)
          if (handleBeforeInputNewline(editor, event as InputEvent, { allowDuringComposition: suggestionActive })) {
            return true
          }
          if (suggestionActive) return false

          if (handleBeforeInputAtomDelete(editor, event as InputEvent)) {
            return true
          }

          if (handleBeforeInputGraphemeDelete(editor, event as InputEvent)) {
            return true
          }

          const inputEvent = event as InputEvent
          if (handleBeforeInputLinkPaste(editor, inputEvent)) {
            return true
          }
          if (
            inputEvent.inputType === "insertText" &&
            !editor.view.composing &&
            typeof inputEvent.data === "string" &&
            insertLinkChip(editor, inputEvent.data)
          ) {
            event.preventDefault()
            return true
          }

          if (
            handleBeforeInputKeyboardPaste(
              editor,
              event as InputEvent,
              enableMentions ? getMentionTypeRef.current : undefined,
              enableEmoji ? toEmojiRef.current : undefined,
              markdownParseOptionsRef.current
            )
          ) {
            return true
          }

          return false
        },
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false

        const files = event.dataTransfer?.files
        if (files && files.length > 0) {
          if (onFileUploadRef.current && editorRef.current) {
            event.preventDefault()
            focusDropPoint(editorRef.current, event)
            handleFilesInsert(droppedFilesWithHandles(event.dataTransfer), editorRef.current)
            return true
          }
          if (!["text/plain", "text/uri-list", "text/html"].some((type) => event.dataTransfer?.getData(type))) {
            event.preventDefault()
            return true
          }
        }

        const droppedUrl = readDroppedUrl(event.dataTransfer)
        if (droppedUrl && editorRef.current) {
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })
          if (at && !view.state.doc.resolve(at.pos).parent.type.spec.code) {
            if (insertLinkChip(editorRef.current, droppedUrl, at.pos)) {
              event.preventDefault()
              return true
            }
          }
        }
        return false
      },
      handleKeyDown: (_view, event) => {
        const currentEditor = editorRef.current

        if (argPickerKeyDownRef.current(event)) {
          return true
        }

        if (attachmentPickerKeyDownRef.current(event)) {
          return true
        }

        if (event.key === "Escape" && blurOnEscape && !event.defaultPrevented) {
          if (currentEditor && (isSuggestionActive(currentEditor) || currentEditor.can().commitEmoticon())) {
            return false
          }
          event.preventDefault()
          ;(_view.dom as HTMLElement).blur()
          onEscapeBlurRef.current?.()
          return true
        }
        if (
          event.key === "ArrowUp" &&
          isEditorCompletelyEmpty(currentEditor) &&
          !(currentEditor && isSuggestionActive(currentEditor)) &&
          onEditLastMessageRef.current
        ) {
          event.preventDefault()
          onEditLastMessageRef.current()
          return true
        }
        if (
          (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
          event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.shiftKey &&
          !event.repeat &&
          !attachmentPickerOpenRef.current &&
          onHistoryStepRef.current &&
          hasNoTypedText(currentEditor)
        ) {
          event.preventDefault()
          onHistoryStepRef.current(event.key === "ArrowLeft" ? -1 : 1)
          return true
        }
        if (event.key === "Enter" && !event.shiftKey && currentEditor && isDocCreatePending(currentEditor)) {
          event.preventDefault()
          return true
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.shiftKey) {
          event.preventDefault()
          submitFromKeyboard(currentEditor, onSubmitRef)
          return true
        }
        const paneFocusBinding = paneFocusBindingRef.current
        if (paneFocusBinding && matchesKeyBinding(event, paneFocusBinding)) return true
        if (event.key === "Enter" && !event.shiftKey && messageSendModeRef.current === "enter") {
          if (currentEditor && isSuggestionActive(currentEditor)) {
            return false
          }
          if (currentEditor && openSelectedMath(currentEditor)) {
            event.preventDefault()
            return true
          }
          event.preventDefault()
          submitFromKeyboard(currentEditor, onSubmitRef)
          return true
        }
        if (event.key === "v" && event.shiftKey && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          navigator.clipboard
            .readText()
            .then((text) => {
              editorRef.current?.commands.insertContent(text)
            })
            .catch(() => {})
          return true
        }
        return false
      },
    },
  })

  editorRef.current = editor
  onFocusRef.current = onFocusProp
  autoFocusRef.current = autoFocus

  useEffect(() => {
    if (!editor) return
    const updateSelection = () => {
      setHasSelection(!editor.state.selection.empty)
      setIsInTable(editor.isActive("table"))
    }
    editor.on("selectionUpdate", updateSelection)
    editor.on("update", updateSelection)
    return () => {
      editor.off("selectionUpdate", updateSelection)
      editor.off("update", updateSelection)
    }
  }, [editor])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    if (value === lastEmittedValueRef.current) return
    lastEmittedValueRef.current = null

    const stopExternalSync = getPerfCapture().time("editor.externalSync")

    const currentJson = JSON.stringify(editor.getJSON())
    const newJson = JSON.stringify(editableValue)
    if (newJson === currentJson) {
      externalSyncFailuresRef.current = 0
      stopExternalSync()
      return
    }

    const applied = applyExternalEditorContent(editor, editableValue, isInternalUpdate)
    stopExternalSync()
    if (applied) {
      externalSyncFailuresRef.current = 0
      return
    }

    if (externalSyncFailuresRef.current < 3) {
      externalSyncFailuresRef.current += 1
      const raf = requestAnimationFrame(() => setExternalSyncNonce((n) => n + 1))
      return () => cancelAnimationFrame(raf)
    }
  }, [editableValue, editor, externalSyncNonce, value])

  useEffect(() => {
    const editorInstance = editorRef.current
    if (!editorInstance || editorInstance.isDestroyed || !trayAttachments?.length) return
    const referenced = countAttachmentReferences(editorInstance.getJSON() as JSONContent)
    const tempIds = [...referenced.keys()].filter((id) => id.startsWith("temp_"))
    if (tempIds.length === 0) return
    const imageIndexes = buildImageIndexByAttachment(trayAttachments)
    for (const tempId of tempIds) {
      const attachmentId = findUploadJob(tempId)?.attachmentId
      if (!attachmentId) continue
      const attachment = trayAttachments.find((a) => a.id === attachmentId)
      editorInstance.commands.updateAttachmentReference(tempId, {
        id: attachmentId,
        imageIndex: attachment ? (imageIndexes.get(attachment) ?? null) : null,
      })
    }
  }, [trayAttachments])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    const hasCurrentUser = mentionables.some((m) => m.isCurrentUser)
    const current = { count: mentionables.length, hasCurrentUser }

    const shouldReparseForStructuredTokens = enableMentions || enableChannels || enableCommands || enableEmoji

    const shouldReparse =
      shouldReparseForStructuredTokens &&
      (pendingMentionReparse.current ||
        current.count > lastParsedState.current.count ||
        (current.hasCurrentUser && !lastParsedState.current.hasCurrentUser))

    if (shouldReparse) {
      lastParsedState.current = current
      if (isFocused || editor.isFocused) {
        pendingMentionReparse.current = true
        return
      }
      pendingMentionReparse.current = false
      const markdown = serializeToMarkdown(editor.getJSON())
      if (markdown) {
        isInternalUpdate.current = true
        try {
          editor.commands.setContent(
            parseMarkdown(
              markdown,
              enableMentions ? getMentionType : undefined,
              enableEmoji ? toEmoji : undefined,
              markdownParseOptions
            )
          )
        } catch (err) {
          console.error("Editor failed to reparse content for mention types", err)
        } finally {
          isInternalUpdate.current = false
        }
      }
    }
  }, [
    editor,
    mentionables,
    getMentionType,
    toEmoji,
    isFocused,
    enableMentions,
    enableChannels,
    enableCommands,
    enableEmoji,
    markdownParseOptions,
  ])

  const focus = useCallback(() => {
    if (editor && !editor.isDestroyed) {
      editor.commands.focus("end")
    }
  }, [editor])

  const focusAfterQuoteReply = useCallback(() => {
    if (!editor || editor.isDestroyed) {
      return
    }

    const pos = editor.state.doc.content.size
    const $pos = editor.state.doc.resolve(pos)

    if (isValidGapCursorPosition($pos)) {
      editor.view.focus()
      editor.view.dispatch(editor.state.tr.setSelection(new GapCursor($pos)).scrollIntoView())
      return
    }

    editor.commands.focus("end")
  }, [editor])

  const prevScopeRef = useRef(scopeId)
  useEffect(() => {
    const prev = prevScopeRef.current
    prevScopeRef.current = scopeId
    if (autoFocus && prev !== undefined && prev !== scopeId) {
      const timer = setTimeout(() => focus(), 0)
      return () => clearTimeout(timer)
    }
  }, [scopeId, autoFocus, focus])

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.view.dispatch(editor.state.tr.setMeta(EmojiGlyphPluginKey, jumboEmojiMax))
  }, [editor, jumboEmojiMax])

  const prevDisabledRef = useRef(disabled)
  useEffect(() => {
    const wasDisabled = prevDisabledRef.current
    prevDisabledRef.current = disabled
    if (wasDisabled && !disabled && editor && !editor.isDestroyed) {
      const timer = setTimeout(() => focus(), 0)
      return () => clearTimeout(timer)
    }
  }, [disabled, editor, focus])

  const handleTriggerClick = useCallback(
    (trigger: string, pluginKey: PluginKey) => {
      if (!editor) return

      const { selection } = editor.state
      const suggestionState = pluginKey.getState(editor.state) as SuggestionPluginState | null

      if (
        shouldRemoveTriggerOnToggle(trigger, suggestionState, {
          from: selection.from,
          to: selection.to,
          empty: selection.empty,
        })
      ) {
        editor
          .chain()
          .focus()
          .deleteRange({ from: selection.from - trigger.length, to: selection.from })
          .run()
        return
      }

      const { from } = selection
      const charBefore = from > 0 ? editor.state.doc.textBetween(from - 1, from) : ""
      const prefix = charBefore && !/\s/.test(charBefore) ? " " : ""
      editor.chain().focus().insertContent(`${prefix}${trigger}`).run()
    },
    [editor]
  )

  const handleMentionClick = useCallback(() => {
    handleTriggerClick("@", MentionPluginKey)
  }, [handleTriggerClick])

  const handleSlashClick = useCallback(() => {
    handleTriggerClick("/", CommandPluginKey)
  }, [handleTriggerClick])

  const handleEmojiClick = useCallback(() => {
    handleTriggerClick(":", EmojiPluginKey)
  }, [handleTriggerClick])

  const insertTranscribedText = useCallback(
    (text: string, options?: { joinPrevious?: boolean }) => {
      if (!editor || editor.isDestroyed || !text) return
      const { from } = editor.state.selection
      const charBefore = from > 0 ? editor.state.doc.textBetween(from - 1, from) : ""
      const prefix = !options?.joinPrevious && charBefore && !/\s/.test(charBefore) ? " " : ""
      editor.chain().focus().insertContent(`${prefix}${text}`).run()
    },
    [editor]
  )

  const setDictationInterim = useCallback(
    (text: string) => {
      if (!editor || editor.isDestroyed) return
      editor.commands.setDictationPreview(text)
    },
    [editor]
  )

  const insertDictationChunk = useCallback(
    (args: { chunkId: string; contentJson: JSONContent; afterChunkId?: string; joinPrevious?: boolean }) => {
      if (!editor || editor.isDestroyed) return false
      return editor.chain().focus().insertDictationChunk(args).run()
    },
    [editor]
  )

  const replaceDictationChunk = useCallback(
    ({ chunkId, contentJson }: { chunkId: string; contentJson: JSONContent }) => {
      if (!editor || editor.isDestroyed) return false
      return editor.chain().replaceDictationChunk({ chunkId, contentJson }).run()
    },
    [editor]
  )

  const replaceDictationChunks = useCallback(
    (args: {
      sources: VoiceTranscriptReplacementSourceV4[]
      resultChunkId: string
      contentJson: JSONContent
    }): VoiceReplacementAckStatus => {
      if (!editor || editor.isDestroyed) return "missing"
      let status: VoiceReplacementAckStatus = "invalid"
      editor.commands.replaceDictationChunks({ ...args, onResult: (result) => (status = result) })
      return status
    },
    [editor]
  )

  const lockDictationChunk = useCallback(
    ({ chunkId }: { chunkId: string }) => {
      if (!editor || editor.isDestroyed) return
      editor.chain().lockDictationChunk({ chunkId }).run()
    },
    [editor]
  )

  const lockAllDictationChunks = useCallback(() => {
    if (!editor || editor.isDestroyed) return
    editor.chain().lockAllDictationChunks().run()
  }, [editor])

  const getDictationChunkContent = useCallback(
    (chunkId: string): JSONContent | null => {
      if (!editor || editor.isDestroyed) return null
      return getDictationChunkPositions(editor.state).find((c) => c.chunkId === chunkId)?.contentJson ?? null
    },
    [editor]
  )

  useImperativeHandle(
    ref,
    () => ({
      focus,
      focusAfterQuoteReply,
      insertMention: handleMentionClick,
      insertSlash: handleSlashClick,
      insertEmoji: handleEmojiClick,
      openSnippetEditor,
      insertFiles,
      insertDroppedLink,
      cancelPendingInlineUpload,
      removeAttachmentReferences,
      insertTranscribedText,
      setDictationInterim,
      insertDictationChunk,
      replaceDictationChunk,
      replaceDictationChunks,
      lockDictationChunk,
      lockAllDictationChunks,
      getDictationChunkContent,
      getEditor: () => editor,
    }),
    [
      focus,
      focusAfterQuoteReply,
      handleMentionClick,
      handleSlashClick,
      handleEmojiClick,
      openSnippetEditor,
      insertFiles,
      insertDroppedLink,
      cancelPendingInlineUpload,
      removeAttachmentReferences,
      insertTranscribedText,
      setDictationInterim,
      insertDictationChunk,
      replaceDictationChunk,
      replaceDictationChunks,
      lockDictationChunk,
      lockAllDictationChunks,
      getDictationChunkContent,
      editor,
    ]
  )

  return (
    <div ref={containerRef} className={cn("relative flex-1", disabled && "cursor-not-allowed opacity-50", className)}>
      <ComposerPillDndProvider editor={editor}>
        <EditorToolbar
          editor={editor}
          isVisible={staticToolbarOpen || toolbarVisible}
          inline={staticToolbarOpen}
          linkPopoverOpen={linkPopoverOpen}
          onLinkPopoverOpenChange={setLinkPopoverOpen}
          onDropdownOpenChange={setDropdownOpen}
          trailingContent={staticToolbarOpen ? toolbarTrailingContent : undefined}
        />
        {belowToolbarContent}
        <ReferenceAudienceContext.Provider value={audienceByStreamId}>
          <EditorContent editor={editor} className="flex min-h-0 flex-1 flex-col" />
        </ReferenceAudienceContext.Provider>
        <ComposerPillActions editor={editor} />
        {enableMentions ? renderMentionList() : null}
        {enableChannels ? renderChannelList() : null}
        {enableCommands ? renderCommandList() : null}
        {enableCommands ? renderArgPicker() : null}
        {enableCommands ? renderAttachmentPicker() : null}
        {enableEmoji ? renderEmojiGrid() : null}
        {enableMemoEmbed ? renderMemoList() : null}
        {enableDocEmbed ? renderDocList() : null}
        {enableDocEmbed ? renderDocCreateList() : null}
        {giphyEnabled && workspaceId ? (
          <GiphyPickerDialog
            open={giphyOpen}
            onOpenChange={setGiphyOpen}
            workspaceId={workspaceId}
            onSelect={handleGifSelect}
          />
        ) : null}
        {onFileUpload ? (
          <SnippetEditorDialog
            open={snippetDraft !== null}
            onOpenChange={(open) => {
              if (!open) {
                setSnippetDraft(null)
                snippetInsertPosRef.current = null
              }
            }}
            initialText={snippetDraft?.text ?? ""}
            defaultFilename={snippetDraft?.filename ?? SNIPPET_FALLBACK_FILENAME}
            onSave={handleSnippetSave}
          />
        ) : null}
      </ComposerPillDndProvider>
    </div>
  )
})

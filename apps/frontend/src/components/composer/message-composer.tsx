import {
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useMemo,
  useCallback,
  useRef,
  useState,
  useEffect,
  useId,
  useLayoutEffect,
} from "react"
import { flushSync } from "react-dom"
import { ArrowUp, AtSign, Slash, Paperclip } from "lucide-react"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import {
  isEditableFocused,
  KEYBOARD_VIEWPORT_THRESHOLD_PX,
  VIEWPORT_RECONCILE_TOLERANCE_PX,
} from "@/hooks/use-visual-viewport"
import { useInputMode } from "@/hooks/use-input-mode"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useComposerActionSide } from "@/hooks/use-composer-action-side"
import { usePreferencesOptional } from "@/contexts"
import { getEffectiveKeyBinding, matchesKeyBinding } from "@/lib/keyboard-shortcuts"
import { RichEditor, EditorToolbar, EditorActionBar, isDocCreatePending } from "@/components/editor"
import { getDictationMarkdownContext } from "@/components/editor/dictation-markdown"
import { VOICE_DRAFT_CONTEXT_MAX_CHARS, type ReferenceAudience } from "@threahq/types"
import type { RichEditorHandle } from "@/components/editor"
import { handleMobileInlineAttachmentPicker } from "@/components/editor/mobile-inline-attachment-picker"
import { droppedFilesWithHandles, openFilesFor } from "@/lib/uploads/file-handles"
import { Button } from "@/components/ui/button"
import { EmojiText } from "@/components/workspace-emoji"
import { PaneAttachTarget, carriesAttachment } from "@/components/panes"
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip"
import { PendingAttachments } from "@/components/timeline/pending-attachments"
import { countAttachmentReferences } from "@/components/editor/attachment-reference-counts"
import { ComposerPillDndHost } from "@/components/editor/composer-pill-dnd"
import { MicButton, type MicButtonHandle } from "./mic-button"
import { StashedDraftsComposerBridgeContext, type StashedDraftsComposerBridge } from "./stashed-drafts-open-context"
import { ComposerActionBar } from "./composer-action-bar"
import { ComposerSendHint, ComposerSettingsButton } from "./composer-settings-link"
import { StashedDraftsPicker, type StashedDraftsPickerProps } from "./stashed-drafts-picker"
import { ContextRefStrip } from "./context-ref-strip"
import { AskOverlay, SendAskRow, SendWarningBadge } from "./send-ask"
import type { ComposerSendWarning } from "@/lib/reference-audience"
import { useEditorSendAsk } from "./use-editor-send-ask"
import type { DraftContextRef } from "@/lib/context-bag/types"
import { cn } from "@/lib/utils"
import {
  COLLAPSED_COMPOSER_ROW,
  COLLAPSED_COMPOSER_SHADOW,
  COMPOSER_FRAME,
} from "@/components/composer/collapsed-composer-bar"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import { capture } from "@/lib/analytics/posthog"
import {
  clearMobileComposerDragHeight,
  loadMobileComposerDragHeight,
  persistMobileComposerDragHeight,
  MOBILE_COMPOSER_DRAG_MIN_PX,
} from "@/lib/composer-height-storage"
import { collapsedComposerPreview } from "@/lib/drafts/collapsed-composer-preview"
import type { PendingAttachment, UploadResult } from "@/hooks/use-attachments"
import {
  DEFAULT_USER_PREFERENCES,
  type MessageSendMode,
  type JSONContent,
  type VoiceTranscriptReplacementV4,
} from "@threahq/types"
import type { MentionStreamContext } from "@/hooks/use-mentionables"
import type { Editor } from "@tiptap/react"
import { useJumboEmojiMax } from "@/lib/jumbo-emoji"

const MOBILE_COMPOSER_DEFAULT_MAX_PX = 380
const MOBILE_COMPOSER_KEYBOARD_MAX_RATIO = 0.5
const MOBILE_KEYBOARD_SETTLE_MS = 350
const MOBILE_ORIENTATION_SETTLE_MS = 600
const COMPOSER_SETTINGS_BUTTON = <ComposerSettingsButton />

function visibleViewportHeight(): number {
  if (typeof window === "undefined") return MOBILE_COMPOSER_DEFAULT_MAX_PX * 2
  return Math.round(window.visualViewport?.height ?? window.innerHeight)
}

function closedViewportHeightEstimate(): number {
  if (typeof window === "undefined") return MOBILE_COMPOSER_DEFAULT_MAX_PX * 2
  return Math.max(visibleViewportHeight(), window.innerHeight)
}

function visibleViewportWidth(): number {
  if (typeof window === "undefined") return 0
  return Math.round(window.visualViewport?.width ?? window.innerWidth)
}

type OrientationAngle = number | "portrait" | "landscape" | undefined
type CommittedOrientation = { angle: OrientationAngle; width: number }

function orientationAngle(): OrientationAngle {
  if (typeof window === "undefined") return undefined
  const angle = window.screen?.orientation?.angle
  if (typeof angle === "number") return angle
  const legacyAngle = (window as Window & { orientation?: number }).orientation
  if (typeof legacyAngle === "number") return legacyAngle
  if (window.innerWidth <= 0 || window.innerHeight <= 0) return undefined
  return window.innerWidth > window.innerHeight ? "landscape" : "portrait"
}

function stepBrowserHistory(delta: -1 | 1): void {
  window.history.go(delta)
}

function dropBesideText(event: DragEvent<HTMLElement>): "files" | "link" | null {
  if ((event.target as Element).closest('[contenteditable="true"]')) return null
  if (carriesAttachment(event.dataTransfer)) return "files"
  return event.dataTransfer.types.includes("text/uri-list") ? "link" : null
}

const MOD_SYMBOL = navigator.platform?.toLowerCase().includes("mac") ? "⌘" : "Ctrl+"
const MOD_KEY_NAME = navigator.platform?.toLowerCase().includes("mac") ? "Command" : "Control"

const KEYBOARD_RESIZE_WAIT_MS = 300

export interface ComposerControlHandle {
  focus(): void
  focusAfterQuoteReply(): void
  getEditor(): Editor | null
  openSnippetEditor(): void
}

export interface ComposerSubmitOptions {
  confirmedPrivacyWarning?: boolean
}

export interface MessageComposerProps {
  content: JSONContent
  onContentChange: (content: JSONContent) => void

  pendingAttachments: PendingAttachment[]
  onRemoveAttachment: (id: string) => void
  onCancelAttachmentUpload?: (id: string) => void
  contextRefs?: DraftContextRef[]
  streamId?: string
  memoAnchorStreamId?: string
  commandStreamId?: string | null
  includeStreamCommands?: boolean
  workspaceId?: string
  fileInputRef: RefObject<HTMLInputElement | null>
  onFileSelect: (e: ChangeEvent<HTMLInputElement>) => void
  onFileUpload?: (file: File) => Promise<UploadResult>
  imageCount?: number

  onSubmit: (content?: JSONContent, options?: ComposerSubmitOptions) => void
  canSubmit: boolean
  submitLabel?: string
  submittingLabel?: string

  isSubmitting?: boolean
  hasFailed?: boolean

  placeholder?: string
  disabled?: boolean
  className?: string

  messageSendMode?: MessageSendMode

  autoFocus?: boolean

  jumboEmojiPreview?: boolean

  initialMobileChromeOpen?: boolean
  onMobileChromeOpenChange?: (open: boolean) => void
  onMobileTypingChange?: (typing: boolean) => void

  scopeId?: string

  onEditLastMessage?: () => void

  onEscapeBlur?: () => void

  onExpandClick?: () => void
  expandHref?: string
  sideHref?: string

  expanded?: boolean
  onCollapse?: () => void
  streamContext?: MentionStreamContext
  composerRef?: React.MutableRefObject<ComposerControlHandle | null>

  onStashDraft?: () => void

  stashedDrafts?: Omit<StashedDraftsPickerProps, "size">

  scheduledMessagesTrigger?: ReactNode

  scheduledMessagesTriggerFab?: ReactNode

  onOpenAside?: () => void

  sendWarning?: ComposerSendWarning | null
  awaitSendWarning?: (() => Promise<ComposerSendWarning | null>) | null
  audienceByStreamId?: ReadonlyMap<string, ReferenceAudience>
}

export function MessageComposer({
  content,
  onContentChange,
  pendingAttachments,
  onRemoveAttachment,
  onCancelAttachmentUpload,
  contextRefs,
  streamId,
  memoAnchorStreamId = streamId,
  commandStreamId,
  includeStreamCommands,
  workspaceId,
  fileInputRef,
  onFileSelect,
  onFileUpload,
  imageCount = 0,
  onSubmit,
  canSubmit,
  submitLabel = "Send",
  submittingLabel = "Sending...",
  isSubmitting = false,
  hasFailed = false,
  placeholder = "Type a message...",
  disabled = false,
  className,
  messageSendMode = "enter",
  autoFocus = false,
  jumboEmojiPreview = false,
  initialMobileChromeOpen = false,
  onMobileChromeOpenChange,
  onMobileTypingChange,
  scopeId,
  onEditLastMessage,
  onEscapeBlur,
  onExpandClick,
  expandHref,
  sideHref,
  expanded = false,
  onCollapse,
  streamContext,
  composerRef,
  onStashDraft,
  stashedDrafts,
  scheduledMessagesTrigger,
  scheduledMessagesTriggerFab,
  onOpenAside,
  sendWarning = null,
  awaitSendWarning,
  audienceByStreamId,
}: MessageComposerProps) {
  const controlsDisabled = disabled || isSubmitting
  const stashedDraftsTrigger = stashedDrafts ? <StashedDraftsPicker {...stashedDrafts} /> : undefined
  const stashedDraftsTriggerFab = stashedDrafts ? <StashedDraftsPicker {...stashedDrafts} size="fab" /> : undefined

  const richEditorRef = useRef<RichEditorHandle>(null)
  const userJumboEmojiMax = useJumboEmojiMax()
  const jumboEmojiMax = jumboEmojiPreview ? userJumboEmojiMax : null

  const hasCapturedComposerOpenRef = useRef(false)
  const handleComposerFocus = useCallback(() => {
    if (!hasCapturedComposerOpenRef.current) {
      hasCapturedComposerOpenRef.current = true
      capture("composer_opened")
    }
  }, [])

  const mobileRootRef = useRef<HTMLDivElement>(null)
  const mobileEditorScrollRef = useRef<HTMLDivElement>(null)
  const mobileEditorBottomOffsetRef = useRef(0)
  const resizeScrollBottomRef = useRef<number | null>(null)
  const closedViewportHeightRef = useRef(closedViewportHeightEstimate())
  const committedOrientationRef = useRef<CommittedOrientation>({
    angle: orientationAngle(),
    width: visibleViewportWidth(),
  })
  const [mobileViewportHeight, setMobileViewportHeight] = useState(visibleViewportHeight)
  const [mobileFullscreenHeight, setMobileFullscreenHeight] = useState(visibleViewportHeight)
  const mobileFullscreenHeightRef = useRef(mobileFullscreenHeight)
  const [, refreshMobileGeometry] = useState(0)
  const [mobileKeyboardOpen, setMobileKeyboardOpen] = useState(false)
  const mobileKeyboardOpenRef = useRef(false)
  const expandedShellRef = useRef<HTMLDivElement>(null)
  const actionBarWrapperRef = useRef<HTMLDivElement>(null)
  const [mobileToolbarEditor, setMobileToolbarEditor] = useState<Editor | null>(null)
  const [isInTable, setIsInTable] = useState(false)
  const [mobileExpanded, setMobileExpanded] = useState(false)
  const mobileSizeScope = scopeId ?? streamId
  const [mobileDragHeight, setMobileDragHeightState] = useState<number | null>(() => loadMobileComposerDragHeight())
  const mobileDragHeightRef = useRef(mobileDragHeight)
  const resizeDragRef = useRef<{
    pointerId: number
    startY: number
    startHeight: number
    minPx: number
    scrollBottomPx: number
    startPreferredHeight: number
    ended: boolean
  } | null>(null)
  const handleResizePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const root = mobileRootRef.current
    if (!root) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const rootHeight = root.getBoundingClientRect().height
    const cardHeight = root.querySelector<HTMLElement>("[data-composer-card]")?.getBoundingClientRect().height
    const editorScroll = mobileEditorScrollRef.current
    const scrollBottomPx = editorScroll
      ? Math.max(0, editorScroll.scrollHeight - editorScroll.clientHeight - editorScroll.scrollTop)
      : 0
    mobileEditorBottomOffsetRef.current = scrollBottomPx
    resizeScrollBottomRef.current = scrollBottomPx
    resizeDragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startHeight: rootHeight,
      minPx: MOBILE_COMPOSER_DRAG_MIN_PX + Math.max(0, rootHeight - (cardHeight ?? rootHeight)),
      scrollBottomPx,
      startPreferredHeight: mobileDragHeightRef.current ?? rootHeight,
      ended: false,
    }
  }, [])
  const handleResizePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current
    if (!drag || drag.ended || e.pointerId !== drag.pointerId) return
    const maxPx = Math.max(mobileFullscreenHeightRef.current, drag.minPx)
    const delta = drag.startY - e.clientY
    const growing = delta >= 0
    const baseHeight = growing ? Math.max(drag.startHeight, drag.startPreferredHeight) : drag.startHeight
    const preferenceCeiling = growing ? Math.max(maxPx, drag.startPreferredHeight) : maxPx
    const next = Math.round(Math.min(Math.max(baseHeight + delta, drag.minPx), preferenceCeiling))
    if (next === maxPx) {
      setMobileExpanded(true)
      return
    }
    setMobileExpanded(false)
    const nextPreference = Math.max(drag.minPx, next)
    mobileDragHeightRef.current = nextPreference
    setMobileDragHeightState(nextPreference)
  }, [])
  const handleResizePointerEnd = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    drag.ended = true
    if (mobileDragHeightRef.current !== null) persistMobileComposerDragHeight(mobileDragHeightRef.current)
    const settledAnchor = resizeScrollBottomRef.current
    const restoreAnchor = () => {
      const editorScroll = mobileEditorScrollRef.current
      if (!editorScroll || settledAnchor === null) return
      editorScroll.scrollTop = Math.max(0, editorScroll.scrollHeight - editorScroll.clientHeight - settledAnchor)
      mobileEditorBottomOffsetRef.current = settledAnchor
    }
    requestAnimationFrame(() => {
      restoreAnchor()
      requestAnimationFrame(() => {
        restoreAnchor()
        if (resizeDragRef.current === drag) resizeDragRef.current = null
        if (resizeScrollBottomRef.current === settledAnchor) resizeScrollBottomRef.current = null
      })
    })
  }, [])
  const resetMobileComposerSize = useCallback(() => {
    resizeDragRef.current = null
    resizeScrollBottomRef.current = null
    setMobileExpanded(false)
    mobileDragHeightRef.current = null
    setMobileDragHeightState(null)
    clearMobileComposerDragHeight()
  }, [])
  const handleMobileExpandedChange = useCallback(
    (next: boolean) => {
      if (next) setMobileExpanded(true)
      else resetMobileComposerSize()
    },
    [resetMobileComposerSize]
  )
  const previousMobileSizeScopeRef = useRef(mobileSizeScope)
  useLayoutEffect(() => {
    if (previousMobileSizeScopeRef.current === mobileSizeScope) return
    previousMobileSizeScopeRef.current = mobileSizeScope
    resetMobileComposerSize()
  }, [mobileSizeScope, resetMobileComposerSize])
  const [mobileFocused, setMobileFocused] = useState(initialMobileChromeOpen)
  const [mobileLinkPopoverOpen, setMobileLinkPopoverOpen] = useState(false)
  const [voiceActive, setVoiceActive] = useState(false)
  const isMobile = useIsMobileOrCoarse()
  const [formatOpen, setFormatOpen] = useState(expanded && !isMobile)

  const [mobileExtrasHeight, setMobileExtrasHeight] = useState(0)

  useLayoutEffect(() => {
    const root = mobileRootRef.current
    if (!isMobile || !root) return
    const card = root.querySelector<HTMLElement>("[data-composer-card]")
    if (!card) return
    const measure = () =>
      setMobileExtrasHeight(
        Math.max(0, Math.round(root.getBoundingClientRect().height - card.getBoundingClientRect().height))
      )
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    observer.observe(card)
    return () => observer.disconnect()
  }, [isMobile])

  useLayoutEffect(() => {
    if (!isMobile) return
    const root = mobileRootRef.current
    const visualViewport = window.visualViewport
    let keyboardSettleId = 0
    let geometrySettleId = 0
    const applyKeyboardState = (open: boolean) => {
      mobileKeyboardOpenRef.current = open
      setMobileKeyboardOpen((current) => (current === open ? current : open))
    }
    const settleClosedViewport = () => {
      clearTimeout(keyboardSettleId)
      keyboardSettleId = window.setTimeout(() => {
        if (isEditableFocused()) return
        const height = visibleViewportHeight()
        closedViewportHeightRef.current = closedViewportHeightEstimate()
        applyViewportGeometry(height)
        applyKeyboardState(false)
      }, MOBILE_KEYBOARD_SETTLE_MS)
    }
    const applyViewportGeometry = (height: number) => {
      const phantomShrink =
        !!visualViewport && !isEditableFocused() && height < window.innerHeight - KEYBOARD_VIEWPORT_THRESHOLD_PX
      const effectiveHeight = phantomShrink ? window.innerHeight : height
      setMobileViewportHeight((current) => (current === effectiveHeight ? current : effectiveHeight))
      const viewportTop = visualViewport?.offsetTop ?? 0
      const viewportBottom = viewportTop + effectiveHeight
      const zoneTop = root?.closest<HTMLElement>("[data-editor-zone]")?.getBoundingClientRect().top
      const measuredRootBottom = root?.getBoundingClientRect().bottom ?? 0
      const top = Math.max(zoneTop ?? viewportTop, viewportTop)
      const bottom = Math.min(measuredRootBottom, viewportBottom)
      const parentPaddingBottom = root?.parentElement
        ? Number.parseFloat(getComputedStyle(root.parentElement).paddingBottom)
        : 0
      const fullscreenInset = Number.isFinite(parentPaddingBottom) ? parentPaddingBottom : 0
      const available = Math.max(0, (bottom > top ? Math.round(bottom - top) : effectiveHeight) - fullscreenInset)
      mobileFullscreenHeightRef.current = available
      setMobileFullscreenHeight((current) => (current === available ? current : available))
    }
    const measureKeyboardState = () => {
      const height = visibleViewportHeight()
      const focusedInside = !!root?.contains(document.activeElement)
      applyViewportGeometry(height)
      if (!focusedInside) {
        if (mobileKeyboardOpenRef.current) settleClosedViewport()
        else applyKeyboardState(false)
        return
      }
      clearTimeout(keyboardSettleId)
      const threshold = mobileKeyboardOpenRef.current ? VIEWPORT_RECONCILE_TOLERANCE_PX : KEYBOARD_VIEWPORT_THRESHOLD_PX
      const keyboardOpen = height < closedViewportHeightRef.current - threshold
      if (!keyboardOpen) closedViewportHeightRef.current = closedViewportHeightEstimate()
      applyKeyboardState(keyboardOpen)
    }
    const settleGeometry = () => {
      clearTimeout(geometrySettleId)
      geometrySettleId = window.setTimeout(() => {
        const previous = committedOrientationRef.current
        const width = visibleViewportWidth()
        const height = visibleViewportHeight()
        const focusedInside = !!root?.contains(document.activeElement)
        const expectedClosedHeight =
          previous.width > 0 && width > 0
            ? Math.round(closedViewportHeightRef.current * (previous.width / width))
            : closedViewportHeightRef.current
        const hasPrimaryKeyboardGap = !!visualViewport && height < window.innerHeight - KEYBOARD_VIEWPORT_THRESHOLD_PX
        const keyboardOpen =
          focusedInside && (hasPrimaryKeyboardGap || height < expectedClosedHeight - KEYBOARD_VIEWPORT_THRESHOLD_PX)
        const anotherEditorOwnsFocus = !focusedInside && isEditableFocused()

        closedViewportHeightRef.current =
          keyboardOpen || anotherEditorOwnsFocus ? expectedClosedHeight : closedViewportHeightEstimate()
        committedOrientationRef.current = { angle: orientationAngle(), width }
        applyViewportGeometry(height)
        refreshMobileGeometry((version) => version + 1)
        applyKeyboardState(keyboardOpen)
      }, MOBILE_ORIENTATION_SETTLE_MS)
    }
    const measure = () => {
      const committed = committedOrientationRef.current
      const geometryChanged =
        committed.angle !== orientationAngle() ||
        (committed.width > 0 && visibleViewportWidth() > 0 && committed.width !== visibleViewportWidth())
      if (geometryChanged) {
        applyViewportGeometry(visibleViewportHeight())
        settleGeometry()
        return
      }
      clearTimeout(geometrySettleId)
      measureKeyboardState()
    }
    measure()
    const editorZone = root?.closest<HTMLElement>("[data-editor-zone]")
    const zoneObserver = editorZone ? new ResizeObserver(measure) : null
    if (editorZone && zoneObserver) zoneObserver.observe(editorZone)
    visualViewport?.addEventListener("resize", measure)
    visualViewport?.addEventListener("scroll", measure)
    window.addEventListener("resize", measure)
    window.addEventListener("orientationchange", measure)
    document.addEventListener("focusin", measure)
    document.addEventListener("focusout", measure)
    return () => {
      clearTimeout(keyboardSettleId)
      clearTimeout(geometrySettleId)
      zoneObserver?.disconnect()
      visualViewport?.removeEventListener("resize", measure)
      visualViewport?.removeEventListener("scroll", measure)
      window.removeEventListener("resize", measure)
      window.removeEventListener("orientationchange", measure)
      document.removeEventListener("focusin", measure)
      document.removeEventListener("focusout", measure)
    }
  }, [isMobile])

  const actionSide = useComposerActionSide()
  const preferencesCtx = usePreferencesOptional()
  const mirrored = actionSide === "left"
  const disableSelectionToolbar = useInputMode() === "touch"
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const instructionsId = useId()
  const chromeId = useId()

  const mobileChromeOpen = mobileFocused || voiceActive
  const mobileChromeOpenRef = useRef(mobileChromeOpen)
  mobileChromeOpenRef.current = mobileChromeOpen
  const mobileTyping = isMobile && mobileFocused && !isEmptyContent(content)
  useEffect(() => {
    if (isMobile) onMobileChromeOpenChange?.(mobileChromeOpen)
  }, [isMobile, mobileChromeOpen, onMobileChromeOpenChange])
  useEffect(() => {
    onMobileTypingChange?.(mobileTyping)
  }, [mobileTyping, onMobileTypingChange])
  useEffect(() => () => onMobileTypingChange?.(false), [onMobileTypingChange])

  useLayoutEffect(() => {
    const drag = resizeDragRef.current
    const editorScroll = mobileEditorScrollRef.current
    if (!drag || !editorScroll) return
    editorScroll.scrollTop = Math.max(0, editorScroll.scrollHeight - editorScroll.clientHeight - drag.scrollBottomPx)
    mobileEditorBottomOffsetRef.current = drag.scrollBottomPx
  }, [mobileDragHeight])

  useLayoutEffect(() => {
    const editorScroll = mobileEditorScrollRef.current
    if (!isMobile || !mobileChromeOpen || !editorScroll) return
    let previousHeight = editorScroll.clientHeight
    let restoring = false
    const readBottomOffset = () =>
      Math.max(0, editorScroll.scrollHeight - editorScroll.clientHeight - editorScroll.scrollTop)
    mobileEditorBottomOffsetRef.current = readBottomOffset()
    const handleScroll = () => {
      if (!restoring && resizeScrollBottomRef.current === null) {
        mobileEditorBottomOffsetRef.current = readBottomOffset()
      }
    }
    const observer = new ResizeObserver(() => {
      const nextHeight = editorScroll.clientHeight
      if (nextHeight === previousHeight) return
      const bottomOffset = resizeScrollBottomRef.current ?? mobileEditorBottomOffsetRef.current
      restoring = true
      editorScroll.scrollTop = Math.max(0, editorScroll.scrollHeight - nextHeight - bottomOffset)
      previousHeight = nextHeight
      restoring = false
    })
    editorScroll.addEventListener("scroll", handleScroll, { passive: true })
    observer.observe(editorScroll)
    return () => {
      observer.disconnect()
      editorScroll.removeEventListener("scroll", handleScroll)
    }
  }, [isMobile, mobileChromeOpen])

  const pendingChromeOpenRef = useRef<(() => void) | null>(null)
  const cancelPendingChromeOpen = useCallback(() => {
    pendingChromeOpenRef.current?.()
    pendingChromeOpenRef.current = null
  }, [])
  const openMobileChromeWithKeyboard = useCallback(() => {
    if (mobileChromeOpenRef.current) {
      setMobileFocused(true)
      return
    }
    if (pendingChromeOpenRef.current) return
    const vv = window.visualViewport
    if (!vv) {
      setMobileFocused(true)
      return
    }
    const open = () => {
      cancel()
      const root = mobileRootRef.current
      if (root && !root.contains(document.activeElement)) return
      flushSync(() => setMobileFocused(true))
      richEditorRef.current?.focus()
    }
    const timeoutId = window.setTimeout(open, KEYBOARD_RESIZE_WAIT_MS)
    vv.addEventListener("resize", open)
    window.addEventListener("resize", open)
    const cancel = () => {
      pendingChromeOpenRef.current = null
      clearTimeout(timeoutId)
      vv.removeEventListener("resize", open)
      window.removeEventListener("resize", open)
    }
    pendingChromeOpenRef.current = cancel
  }, [])

  const micRef = useRef<MicButtonHandle | null>(null)
  useLayoutEffect(() => {
    return () => micRef.current?.prepareSendAsIs()
  }, [scopeId])
  const wasEmptyRef = useRef(isEmptyContent(content))
  useEffect(() => {
    const empty = isEmptyContent(content)
    const wasEmpty = wasEmptyRef.current
    wasEmptyRef.current = empty
    if (empty && !wasEmpty) micRef.current?.abort()
  }, [content])

  const didMountScopeResetRef = useRef(false)
  useEffect(() => {
    if (!didMountScopeResetRef.current) {
      didMountScopeResetRef.current = true
      return
    }
    if (blurTimeoutRef.current) {
      clearTimeout(blurTimeoutRef.current)
      blurTimeoutRef.current = null
    }
    cancelPendingChromeOpen()
    setFormatOpen(expanded && !isMobile)
    setMobileExpanded(false)
    setMobileFocused(false)
    setMobileLinkPopoverOpen(false)
    setVoiceActive(false)
  }, [scopeId, expanded, isMobile, cancelPendingChromeOpen])

  useEffect(() => {
    if (!isMobile) {
      cancelPendingChromeOpen()
      setMobileExpanded(false)
      setMobileFocused(false)
      setMobileLinkPopoverOpen(false)
    }
  }, [isMobile, cancelPendingChromeOpen])

  useEffect(() => {
    if (!isMobile || mobileChromeOpen || expanded) return
    const root = mobileRootRef.current
    if (!root) return
    const reveal = () => {
      cancelPendingChromeOpen()
      flushSync(() => setMobileFocused(true))
    }
    root.addEventListener("beforeinput", reveal, true)
    root.addEventListener("compositionstart", reveal, true)
    return () => {
      root.removeEventListener("beforeinput", reveal, true)
      root.removeEventListener("compositionstart", reveal, true)
    }
  }, [isMobile, mobileChromeOpen, expanded, cancelPendingChromeOpen])

  const handleFocusCapture = useCallback(
    (e: React.FocusEvent<HTMLElement>) => {
      if (blurTimeoutRef.current) {
        clearTimeout(blurTimeoutRef.current)
        blurTimeoutRef.current = null
      }
      if (e.target instanceof HTMLElement && e.target.isContentEditable) {
        openMobileChromeWithKeyboard()
      } else {
        setMobileFocused(true)
      }
    },
    [openMobileChromeWithKeyboard]
  )

  const handleBlurCapture = useCallback(
    (e: React.FocusEvent<HTMLElement>) => {
      if (blurTimeoutRef.current) {
        clearTimeout(blurTimeoutRef.current)
        blurTimeoutRef.current = null
      }
      const root = e.currentTarget
      const within = (node: Node | null) =>
        !!node &&
        (root.contains(node) ||
          node.parentElement?.closest("[data-composer-chrome]")?.getAttribute("data-composer-chrome") === chromeId)
      const related = e.relatedTarget as Node | null
      if (within(related)) return

      const collapse = () => {
        blurTimeoutRef.current = null
        if (within(document.activeElement)) return
        cancelPendingChromeOpen()
        setMobileFocused(false)
        setMobileExpanded(false)
        setFormatOpen(false)
        setMobileLinkPopoverOpen(false)
      }
      blurTimeoutRef.current = setTimeout(collapse, 0)
    },
    [cancelPendingChromeOpen, chromeId]
  )

  useEffect(
    () => () => {
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current)
      cancelPendingChromeOpen()
    },
    [cancelPendingChromeOpen]
  )

  useEffect(() => {
    if (!mobileToolbarEditor) {
      setIsInTable(false)
      return
    }
    const update = () => setIsInTable(mobileToolbarEditor.isActive("table"))
    update()
    mobileToolbarEditor.on("selectionUpdate", update)
    mobileToolbarEditor.on("update", update)
    return () => {
      mobileToolbarEditor.off("selectionUpdate", update)
      mobileToolbarEditor.off("update", update)
    }
  }, [mobileToolbarEditor])

  const effectiveSendMode = expanded || isMobile ? "cmdEnter" : messageSendMode
  const sendHint = useMemo(() => {
    if (effectiveSendMode === "enter") {
      return `Enter to send · Shift+Enter for new line`
    }
    return `${MOD_SYMBOL}Enter to send`
  }, [effectiveSendMode])

  const screenReaderInstructions = useMemo(() => {
    const sendInstructions =
      effectiveSendMode === "enter"
        ? "Press Enter to send and Shift+Enter for a new line."
        : `Press ${MOD_KEY_NAME}+Enter to send.`

    if (expanded && onCollapse) {
      return `${sendInstructions} Tab and Shift+Tab indent content. Press Escape to leave the editor. Press Escape again to close the expanded editor.`
    }

    return `${sendInstructions} Tab and Shift+Tab indent content. Press Escape to leave the editor.`
  }, [effectiveSendMode, expanded, onCollapse])

  const previewText = useMemo(() => collapsedComposerPreview(content), [content])

  const inlineUploadRequestRef = useRef(false)

  const disarmInlineUpload = useCallback(() => {
    inlineUploadRequestRef.current = false
    richEditorRef.current?.cancelPendingInlineUpload()
  }, [])

  const bindFileInput = useCallback(
    (node: HTMLInputElement | null) => {
      fileInputRef.current = node
      if (!node) return
      node.addEventListener("cancel", disarmInlineUpload)
      return () => {
        node.removeEventListener("cancel", disarmInlineUpload)
        if (fileInputRef.current === node) fileInputRef.current = null
      }
    },
    [disarmInlineUpload, fileInputRef]
  )

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const forceInline = inlineUploadRequestRef.current
      inlineUploadRequestRef.current = false
      handleMobileInlineAttachmentPicker({
        event,
        isMobile,
        forceInline,
        inlineEnabled:
          preferencesCtx?.preferences?.mobileInlineAttachments ?? DEFAULT_USER_PREFERENCES.mobileInlineAttachments,
        insertFiles: (files) => richEditorRef.current?.insertFiles(files) ?? false,
        fallback: onFileSelect,
      })
    },
    [isMobile, onFileSelect, preferencesCtx?.preferences?.mobileInlineAttachments]
  )

  const attachDroppedFiles = useMemo(() => {
    if (disabled || !onFileUpload) return null
    return (files: File[]) => {
      const root = expanded ? expandedShellRef.current : mobileRootRef.current
      if (!root?.contains(document.activeElement)) richEditorRef.current?.focus()
      richEditorRef.current?.insertFiles(files)
    }
  }, [disabled, onFileUpload, expanded])

  const onDragOverBesideText = (e: DragEvent<HTMLElement>) => {
    const drop = disabled ? null : dropBesideText(e)
    if (!drop || (drop === "files" && !attachDroppedFiles)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = drop === "files" ? "copy" : "link"
  }
  const onDropBesideText = (e: DragEvent<HTMLElement>) => {
    const drop = disabled ? null : dropBesideText(e)
    if (drop === "link") {
      e.preventDefault()
      richEditorRef.current?.insertDroppedLink(e.dataTransfer)
    } else if (drop === "files" && attachDroppedFiles) {
      e.preventDefault()
      attachDroppedFiles(droppedFilesWithHandles(e.dataTransfer))
    }
  }

  const openFiles = useCallback(() => {
    openFilesFor(fileInputRef.current, {
      onChange: handleFileInputChange,
      onCancel: disarmInlineUpload,
      preferInput: isMobile,
    })
  }, [disarmInlineUpload, fileInputRef, handleFileInputChange, isMobile])

  const handleAttachClick = useCallback(() => {
    disarmInlineUpload()
    openFiles()
  }, [disarmInlineUpload, openFiles])

  const handleRequestInlineUpload = useCallback(() => {
    inlineUploadRequestRef.current = true
    openFiles()
  }, [openFiles])

  const insertEmoji = useCallback(() => richEditorRef.current?.insertEmoji(), [])
  const insertMention = useCallback(() => richEditorRef.current?.insertMention(), [])
  const insertSlash = useCallback(() => richEditorRef.current?.insertSlash(), [])

  const {
    question,
    submit: submitAsking,
    dismiss: dismissQuestion,
    answerQuestion,
    escapeQuestion,
    takeAlternative,
    labelWithWarning,
  } = useEditorSendAsk({
    sendWarning,
    awaitSendWarning,
    content,
    editorRef: richEditorRef,
    workspaceId,
    compact: isMobile,
  })

  const send = useStableCallback((options?: ComposerSubmitOptions) => {
    setFormatOpen(false)
    resetMobileComposerSize()
    setMobileLinkPopoverOpen(false)
    micRef.current?.prepareSendAsIs()
    const editor = richEditorRef.current?.getEditor()
    editor?.commands.commitEmoticon()
    onSubmit(editor?.getJSON() as JSONContent | undefined, options)
  })

  const handleSubmit = useCallback(() => {
    if (!canSubmit) return
    const editor = richEditorRef.current?.getEditor()
    if (editor && isDocCreatePending(editor)) return
    if (question) {
      answerQuestion()
      return
    }
    void submitAsking(send)
  }, [canSubmit, question, answerQuestion, submitAsking, send])

  const handleEditorFocus = useCallback(() => {
    dismissQuestion()
    handleComposerFocus()
  }, [dismissQuestion, handleComposerFocus])

  const onContentChangeRef = useRef(onContentChange)
  onContentChangeRef.current = onContentChange

  const handleContentChange = useCallback((newContent: JSONContent) => {
    onContentChangeRef.current(newContent)
  }, [])

  const setRichEditorHandle = useCallback((handle: RichEditorHandle | null) => {
    richEditorRef.current = handle
    const nextEditor = handle?.getEditor() ?? null
    setMobileToolbarEditor((currentEditor) => (currentEditor === nextEditor ? currentEditor : nextEditor))
  }, [])

  useEffect(() => {
    if (!composerRef) return
    composerRef.current = {
      focus: () => {
        setMobileFocused(true)
        requestAnimationFrame(() => richEditorRef.current?.focus())
      },
      focusAfterQuoteReply: () => {
        setMobileFocused(true)
        requestAnimationFrame(() => richEditorRef.current?.focusAfterQuoteReply())
      },
      getEditor: () => richEditorRef.current?.getEditor() ?? null,
      openSnippetEditor: () => {
        setMobileFocused(true)
        requestAnimationFrame(() => richEditorRef.current?.openSnippetEditor())
      },
    }
    return () => {
      composerRef.current = null
    }
  }, [composerRef])

  const focusExpandedShell = useCallback(() => {
    expandedShellRef.current?.focus()
  }, [])

  const handleExpandedShellKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Escape") return
      if (event.target !== event.currentTarget) return
      if (!onCollapse) return

      event.preventDefault()
      onCollapse()
    },
    [onCollapse]
  )

  const stashBinding = getEffectiveKeyBinding("draftStash", preferencesCtx?.preferences?.keyboardShortcuts ?? {})

  const stashedDraftsOpenRef = useRef<(() => void) | null>(null)
  const scheduledMessagesOpenRef = useRef<(() => void) | null>(null)
  const [scheduledCount, setScheduledCount] = useState(0)
  const askBeforeSend = useStableCallback(submitAsking)
  const stashedDraftsBridge = useMemo<StashedDraftsComposerBridge>(
    () => ({
      openRef: stashedDraftsOpenRef,
      openScheduledRef: scheduledMessagesOpenRef,
      reportScheduledCount: setScheduledCount,
      focusComposer: () => richEditorRef.current?.focus(),
      askBeforeSend: (schedule, verb) => void askBeforeSend(schedule, verb),
    }),
    [askBeforeSend]
  )
  const composerEmpty = isEmptyContent(content) && pendingAttachments.length === 0

  const handleComposerKeyDownCapture = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape" && escapeQuestion(event)) {
        event.stopPropagation()
        return
      }
      if (!stashBinding) return
      if (!matchesKeyBinding(event.nativeEvent, stashBinding)) return

      event.preventDefault()
      event.stopPropagation()
      if (composerEmpty) {
        stashedDraftsOpenRef.current?.()
        return
      }
      onStashDraft?.()
    },
    [onStashDraft, stashBinding, composerEmpty, escapeQuestion]
  )

  const attachmentReferenceCounts = useMemo(() => countAttachmentReferences(content), [content])
  const handleRemoveAttachment = useCallback(
    (id: string) => {
      richEditorRef.current?.removeAttachmentReferences(id)
      onRemoveAttachment(id)
    },
    [onRemoveAttachment]
  )

  const attachmentTray = (resting: boolean) => (
    <PendingAttachments
      attachments={pendingAttachments}
      onRemove={handleRemoveAttachment}
      onCancelUpload={onCancelAttachmentUpload}
      workspaceId={workspaceId}
      referenceCounts={attachmentReferenceCounts}
      resting={resting}
      beforePills={
        contextRefs && contextRefs.length > 0 && streamId && workspaceId ? (
          <ContextRefStrip workspaceId={workspaceId} streamId={streamId} draftRefs={contextRefs} />
        ) : null
      }
    />
  )

  const sharedEditor = (
    <RichEditor
      ref={setRichEditorHandle}
      value={content}
      onChange={handleContentChange}
      onSubmit={handleSubmit}
      onFileUpload={onFileUpload}
      imageCount={imageCount}
      placeholder={placeholder}
      disabled={disabled}
      messageSendMode={effectiveSendMode}
      autoFocus={autoFocus}
      scopeId={scopeId}
      jumboEmojiMax={jumboEmojiMax}
      staticToolbarOpen={!isMobile && formatOpen}
      toolbarTrailingContent={COMPOSER_SETTINGS_BUTTON}
      className={isMobile ? undefined : "flex min-h-0 flex-col"}
      disableSelectionToolbar={disableSelectionToolbar}
      onEditLastMessage={onEditLastMessage}
      onHistoryStep={stepBrowserHistory}
      onEscapeBlur={onEscapeBlur}
      onFocus={handleEditorFocus}
      ariaLabel="Message input"
      ariaDescribedBy={instructionsId}
      blurOnEscape
      streamContext={streamContext}
      memoAnchorStreamId={memoAnchorStreamId}
      audienceByStreamId={audienceByStreamId}
      commandStreamId={commandStreamId}
      includeStreamCommands={includeStreamCommands}
      trayAttachments={pendingAttachments}
      onRequestFileUpload={handleRequestInlineUpload}
    />
  )

  const sendAriaLabel = labelWithWarning(isSubmitting && !canSubmit ? submittingLabel : submitLabel)
  const sendBadge = sendWarning ? <SendWarningBadge tone={sendWarning.warning.tone} /> : null
  const askRow = question ? (
    <SendAskRow
      tone={question.tone}
      copy={question.copy}
      compact={isMobile}
      onPrimary={handleSubmit}
      onAlternative={workspaceId ? takeAlternative : undefined}
      detail={workspaceId ? { workspaceId, lead: question.lead } : undefined}
      mirrored={mirrored}
      className="w-full"
    />
  ) : null

  const sendButton = hasFailed ? (
    <Tooltip>
      <TooltipTrigger asChild>
        <span>
          <Button
            disabled
            className="h-[30px] w-[30px] shrink-0 p-0 pointer-events-none rounded-md"
            aria-label={submitLabel}
          >
            <ArrowUp className="h-4 w-4" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">
        <p>Remove failed uploads before sending</p>
      </TooltipContent>
    </Tooltip>
  ) : (
    <Button
      type="button"
      onClick={handleSubmit}
      disabled={!canSubmit}
      aria-label={sendAriaLabel}
      className="relative h-[30px] w-[30px] shrink-0 p-0 rounded-md"
    >
      <ArrowUp className="h-4 w-4" />
      {sendBadge}
    </Button>
  )

  const insertTranscribedText = useCallback(
    (text: string, options?: { joinPrevious?: boolean }) => richEditorRef.current?.insertTranscribedText(text, options),
    []
  )
  const setDictationInterim = useCallback((text: string) => richEditorRef.current?.setDictationInterim(text), [])
  const insertPolishedDictationChunk = useCallback(
    (args: { chunkId: string; contentJson: JSONContent; afterChunkId?: string; joinPrevious?: boolean }) =>
      richEditorRef.current?.insertDictationChunk(args) ?? false,
    []
  )
  const swapDictationChunk = useCallback(
    (args: { chunkId: string; contentJson: JSONContent }) =>
      richEditorRef.current?.replaceDictationChunk?.(args) ?? false,
    []
  )
  const replaceDictationChunks = useCallback(
    (args: { sources: VoiceTranscriptReplacementV4["sources"]; resultChunkId: string; contentJson: JSONContent }) =>
      richEditorRef.current?.replaceDictationChunks?.(args) ?? "missing",
    []
  )
  const lockDictationChunk = useCallback(
    (args: { chunkId: string }) => richEditorRef.current?.lockDictationChunk(args),
    []
  )
  const lockAllDictationChunks = useCallback(() => richEditorRef.current?.lockAllDictationChunks(), [])
  const getDictationChunkContent = useCallback(
    (chunkId: string) => richEditorRef.current?.getDictationChunkContent?.(chunkId) ?? null,
    []
  )
  const getDictationDraftContext = useCallback(() => {
    const editor = richEditorRef.current?.getEditor()
    if (!editor) return null
    const { doc, selection } = editor.state
    return getDictationMarkdownContext(doc, selection, VOICE_DRAFT_CONTEXT_MAX_CHARS)
  }, [])
  const micButton = workspaceId ? (
    <MicButton
      key={`mic-${scopeId ?? ""}`}
      ref={micRef}
      workspaceId={workspaceId}
      onInsertText={insertTranscribedText}
      onInterimText={setDictationInterim}
      onActiveChange={setVoiceActive}
      onInsertPolishedChunk={insertPolishedDictationChunk}
      onChunkSwap={swapDictationChunk}
      onChunksReplace={replaceDictationChunks}
      onLockChunk={lockDictationChunk}
      onLockAllChunks={lockAllDictationChunks}
      onGetChunkContent={getDictationChunkContent}
      onGetDraftContext={getDictationDraftContext}
      disabled={controlsDisabled}
    />
  ) : null
  const micButtonFab = workspaceId ? (
    <MicButton
      key={`mic-fab-${scopeId ?? ""}`}
      ref={micRef}
      workspaceId={workspaceId}
      onInsertText={insertTranscribedText}
      onInterimText={setDictationInterim}
      onActiveChange={setVoiceActive}
      onInsertPolishedChunk={insertPolishedDictationChunk}
      onChunkSwap={swapDictationChunk}
      onChunksReplace={replaceDictationChunks}
      onLockChunk={lockDictationChunk}
      onLockAllChunks={lockAllDictationChunks}
      onGetChunkContent={getDictationChunkContent}
      onGetDraftContext={getDictationDraftContext}
      disabled={controlsDisabled}
      className="h-[30px] w-[30px] rounded-md border bg-background shadow-md"
    />
  ) : null

  if (expanded) {
    return (
      <TooltipProvider delayDuration={300}>
        <StashedDraftsComposerBridgeContext.Provider value={stashedDraftsBridge}>
          <div
            ref={expandedShellRef}
            className={cn("relative flex flex-col h-full bg-background", className)}
            tabIndex={-1}
            onDragOver={onDragOverBesideText}
            onDrop={onDropBesideText}
            onKeyDown={handleExpandedShellKeyDown}
            onKeyDownCapture={handleComposerKeyDownCapture}
          >
            <p id={instructionsId} className="sr-only">
              {screenReaderInstructions}
            </p>
            <PaneAttachTarget root={expandedShellRef} attach={attachDroppedFiles} />
            <input
              ref={bindFileInput}
              type="file"
              multiple
              className="hidden"
              onChange={handleFileInputChange}
              disabled={controlsDisabled}
            />

            <div
              className={cn(
                "flex-1 min-h-0 overflow-y-auto px-4 [&_.tiptap]:max-h-none",
                !isMobile && "[&_.tiptap]:min-h-[200px]"
              )}
              onPointerDownCapture={dismissQuestion}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest("button,a,input,textarea,[contenteditable],[role='button']"))
                  return
                richEditorRef.current?.focus()
              }}
            >
              <RichEditor
                ref={setRichEditorHandle}
                value={content}
                onChange={handleContentChange}
                onSubmit={handleSubmit}
                onFileUpload={onFileUpload}
                imageCount={imageCount}
                placeholder={placeholder}
                disabled={disabled}
                messageSendMode="cmdEnter"
                autoFocus
                scopeId={scopeId}
                jumboEmojiMax={jumboEmojiMax}
                staticToolbarOpen={!isMobile}
                toolbarTrailingContent={COMPOSER_SETTINGS_BUTTON}
                disableSelectionToolbar
                onEditLastMessage={onEditLastMessage}
                onHistoryStep={stepBrowserHistory}
                onFocus={handleEditorFocus}
                ariaLabel="Expanded message editor"
                ariaDescribedBy={instructionsId}
                blurOnEscape
                onEscapeBlur={focusExpandedShell}
                streamContext={streamContext}
                memoAnchorStreamId={memoAnchorStreamId}
                audienceByStreamId={audienceByStreamId}
                commandStreamId={commandStreamId}
                includeStreamCommands={includeStreamCommands}
                trayAttachments={pendingAttachments}
                onRequestFileUpload={handleRequestInlineUpload}
                belowToolbarContent={
                  pendingAttachments.length > 0 || (contextRefs && contextRefs.length > 0) ? (
                    <div className="pt-1 pb-2 border-b border-border/50 [&>div]:mb-0">{attachmentTray(false)}</div>
                  ) : undefined
                }
              />
              {!isMobile && <div className="h-[50vh]" />}
            </div>

            {isMobile ? (
              <div className="shrink-0 px-2 pb-[max(0.25rem,env(safe-area-inset-bottom))] pt-1">
                <div
                  ref={actionBarWrapperRef}
                  className="relative"
                  onMouseDown={(e) => {
                    if (!actionBarWrapperRef.current?.contains(e.target as Node)) return
                    e.preventDefault()
                  }}
                >
                  <AskOverlay askRow={askRow}>
                    <EditorActionBar
                      editorHandle={richEditorRef.current}
                      disabled={controlsDisabled}
                      formatOpen={formatOpen}
                      onFormatOpenChange={setFormatOpen}
                      showExpand={false}
                      showAttach
                      onAttachClick={handleAttachClick}
                      side={actionSide}
                      trailingContent={
                        <div className={cn("flex items-center gap-1", mirrored && "flex-row-reverse")}>
                          {micButton}
                          {stashedDraftsTrigger}
                          {scheduledMessagesTrigger}
                          {sendButton}
                        </div>
                      }
                    />
                  </AskOverlay>
                </div>
                {formatOpen && (
                  <div data-testid="composer-format-toolbar">
                    <EditorToolbar
                      editor={mobileToolbarEditor}
                      isVisible
                      inline
                      inlinePosition="below"
                      linkPopoverOpen={mobileLinkPopoverOpen}
                      onLinkPopoverOpenChange={setMobileLinkPopoverOpen}
                      showSpecialInputControls
                    />
                  </div>
                )}
              </div>
            ) : (
              <div
                aria-hidden={askRow ? true : undefined}
                className={cn(
                  "absolute bottom-[max(1rem,env(safe-area-inset-bottom))] z-10 flex items-center gap-1.5",
                  mirrored ? "left-4 flex-row-reverse" : "right-4",
                  askRow && "invisible"
                )}
              >
                <div className={cn("flex items-center gap-1", mirrored && "flex-row-reverse")}>
                  {stashedDraftsTriggerFab}
                  {scheduledMessagesTriggerFab}
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label="Insert emoji"
                        className="h-[30px] w-[30px] shrink-0 p-0 rounded-md bg-background shadow-md"
                        onPointerDown={(e) => {
                          e.preventDefault()
                          richEditorRef.current?.insertEmoji()
                        }}
                        disabled={controlsDisabled}
                      >
                        <span className="text-sm leading-none">
                          <EmojiText>😊</EmojiText>
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-xs">
                      Emoji
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label="Insert mention"
                        className="h-[30px] w-[30px] shrink-0 p-0 rounded-md bg-background shadow-md"
                        onPointerDown={(e) => {
                          e.preventDefault()
                          richEditorRef.current?.insertMention()
                        }}
                        disabled={controlsDisabled}
                      >
                        <AtSign className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-xs">
                      Mention
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label="Insert command"
                        className="h-[30px] w-[30px] shrink-0 p-0 rounded-md bg-background shadow-md"
                        onPointerDown={(e) => {
                          e.preventDefault()
                          richEditorRef.current?.insertSlash()
                        }}
                        disabled={controlsDisabled}
                      >
                        <Slash className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-xs">
                      Command
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label="Attach files"
                        className="h-[30px] w-[30px] shrink-0 p-0 rounded-md bg-background shadow-md"
                        onClick={handleAttachClick}
                        disabled={controlsDisabled}
                      >
                        <Paperclip className="h-4 w-4" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-xs">
                      Attach files
                    </TooltipContent>
                  </Tooltip>
                </div>
                {micButtonFab}
                {hasFailed ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span>
                        <Button
                          disabled
                          className="h-[30px] w-[30px] shrink-0 p-0 pointer-events-none rounded-md shadow-md"
                          aria-label={submitLabel}
                        >
                          <ArrowUp className="h-4 w-4" />
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      <p>Remove failed uploads before sending</p>
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={handleSubmit}
                        disabled={!canSubmit}
                        aria-label={sendAriaLabel}
                        className="relative h-[30px] w-[30px] shrink-0 p-0 rounded-md shadow-md"
                      >
                        <ArrowUp className="h-4 w-4" />
                        {sendBadge}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side={mirrored ? "right" : "left"} className="text-xs">
                      {sendHint}
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
            )}
            {!isMobile && askRow && (
              <div
                className={cn(
                  "absolute inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-10 rounded-[10px] border bg-background p-1 pl-2.5 shadow-md -mb-1",
                  mirrored ? "-ml-1" : "-mr-1"
                )}
              >
                {askRow}
              </div>
            )}
          </div>
        </StashedDraftsComposerBridgeContext.Provider>
      </TooltipProvider>
    )
  }

  const mobileComposerBaseFloor = MOBILE_COMPOSER_DRAG_MIN_PX + mobileExtrasHeight
  const mobileComposerFloor = mobileComposerBaseFloor
  const mobileNaturalCap = Math.max(
    mobileComposerBaseFloor,
    mobileKeyboardOpen
      ? Math.round(mobileViewportHeight * MOBILE_COMPOSER_KEYBOARD_MAX_RATIO)
      : MOBILE_COMPOSER_DEFAULT_MAX_PX
  )
  const mobileFullscreenCap = Math.max(mobileComposerFloor, mobileFullscreenHeight)
  mobileFullscreenHeightRef.current = mobileFullscreenCap
  const mobileRootStyle = (() => {
    if (!isMobile || !mobileChromeOpen) return undefined
    if (mobileExpanded) return { minHeight: mobileFullscreenCap, maxHeight: mobileFullscreenCap }
    if (mobileDragHeight !== null) {
      const requestedHeight = Math.max(mobileDragHeight, mobileComposerBaseFloor)
      const explicitHeight = Math.min(requestedHeight, mobileFullscreenCap)
      return { minHeight: explicitHeight, maxHeight: explicitHeight }
    }
    if (mobileKeyboardOpen) {
      const naturalCap = Math.min(Math.max(mobileComposerFloor, mobileNaturalCap), mobileFullscreenCap)
      return { maxHeight: naturalCap }
    }
    return undefined
  })()

  return (
    <TooltipProvider delayDuration={300}>
      <StashedDraftsComposerBridgeContext.Provider value={stashedDraftsBridge}>
        <div
          ref={mobileRootRef}
          data-composer-expanded={mobileExpanded ? true : undefined}
          className={cn("flex flex-col", "max-h-[380px] min-h-0", className)}
          style={mobileRootStyle}
          onFocusCapture={isMobile ? handleFocusCapture : undefined}
          onBlurCapture={isMobile ? handleBlurCapture : undefined}
          onKeyDownCapture={handleComposerKeyDownCapture}
        >
          <p id={instructionsId} className="sr-only">
            {screenReaderInstructions}
          </p>
          <ComposerPillDndHost>
            {attachmentTray(isMobile && !mobileChromeOpen)}

            <input
              ref={bindFileInput}
              type="file"
              multiple
              className="hidden"
              onChange={handleFileInputChange}
              disabled={controlsDisabled}
            />

            <div className="flex-1 flex flex-col min-h-0">
              <div
                data-composer-card
                className={cn(
                  COMPOSER_FRAME,
                  "relative flex flex-col flex-1 min-h-0 transition-colors focus-within:border-primary/60",
                  !mobileExpanded && COLLAPSED_COMPOSER_SHADOW,
                  !mobileExpanded && !isMobile ? "bg-card/75 backdrop-blur-md" : "bg-card",
                  isMobile && !mobileChromeOpen ? "px-3 py-2" : "p-3 gap-2",
                  isMobile && mobileChromeOpen && "[&_.tiptap]:max-h-none"
                )}
                onDragOver={onDragOverBesideText}
                onDrop={onDropBesideText}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("button,a,input,textarea,[contenteditable],[role='button']"))
                    return
                  if (isMobile && !mobileChromeOpen) {
                    openMobileChromeWithKeyboard()
                    richEditorRef.current?.focus()
                    return
                  }
                  richEditorRef.current?.focus()
                }}
              >
                <PaneAttachTarget root={mobileRootRef} attach={attachDroppedFiles} />
                {isMobile && mobileChromeOpen && (
                  <div
                    data-testid="composer-resize-handle"
                    data-suppress-pull-refresh
                    aria-hidden
                    onPointerDown={handleResizePointerDown}
                    onPointerMove={handleResizePointerMove}
                    onPointerUp={handleResizePointerEnd}
                    onPointerCancel={handleResizePointerEnd}
                    onLostPointerCapture={handleResizePointerEnd}
                    className="absolute -top-2 left-1/2 z-10 flex h-7 w-16 -translate-x-1/2 touch-none cursor-ns-resize items-center justify-center"
                  >
                    <div className="rounded-full bg-card px-1.5 py-1">
                      <div className="h-1 w-8 rounded-full bg-muted-foreground/30" />
                    </div>
                  </div>
                )}
                {isMobile && !mobileChromeOpen && (
                  <div
                    className={cn(
                      COLLAPSED_COMPOSER_ROW,
                      "text-sm select-none pointer-events-none",
                      mirrored && "flex-row-reverse"
                    )}
                  >
                    {askRow ? (
                      <div className="pointer-events-auto min-w-0 flex-1">{askRow}</div>
                    ) : (
                      <>
                        <span className="flex-1 min-w-0 truncate text-muted-foreground">
                          {previewText ? <EmojiText>{previewText}</EmojiText> : placeholder}
                        </span>
                        <div className="pointer-events-auto" onMouseDown={(e) => e.preventDefault()}>
                          {sendButton}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {isMobile && mobileChromeOpen && isInTable && !formatOpen && (
                  <button
                    type="button"
                    onClick={() => setFormatOpen(true)}
                    onMouseDown={(e) => e.preventDefault()}
                    className="flex items-center gap-2 self-start rounded-md bg-muted/60 px-2 py-1 text-xs text-muted-foreground hover:bg-muted"
                  >
                    Editing table — tap{" "}
                    <span className="rounded bg-background px-1 py-0.5 text-[11px] font-bold leading-none">Aa</span> to
                    add or delete rows and columns
                  </button>
                )}

                <div
                  ref={mobileEditorScrollRef}
                  data-testid="composer-editor-scroll"
                  onPointerDownCapture={dismissQuestion}
                  className={cn(
                    isMobile && !mobileChromeOpen ? "h-0 overflow-hidden" : "flex-1 min-h-0",
                    !isMobile && "flex flex-col",
                    isMobile && mobileChromeOpen && "overflow-y-auto",
                    isMobile && mobileChromeOpen && !mobileExpanded && mobileDragHeight === null && "max-h-[200px]"
                  )}
                >
                  <div className={isMobile ? "h-full" : "flex min-h-0 flex-1 flex-col"}>{sharedEditor}</div>
                </div>

                {(!isMobile || mobileChromeOpen) && (
                  <div
                    ref={actionBarWrapperRef}
                    className="relative"
                    onMouseDown={(e) => {
                      if (!actionBarWrapperRef.current?.contains(e.target as Node)) return
                      if (!isMobile && e.target instanceof Element && e.target.closest("a[href]")) return
                      e.preventDefault()
                    }}
                  >
                    <AskOverlay askRow={askRow}>
                      {isMobile ? (
                        <EditorActionBar
                          editorHandle={richEditorRef.current}
                          disabled={controlsDisabled}
                          formatOpen={formatOpen}
                          onFormatOpenChange={setFormatOpen}
                          mobileExpanded={mobileExpanded}
                          onMobileExpandedChange={handleMobileExpandedChange}
                          formatFoot={{
                            chromeId,
                            editor: mobileToolbarEditor,
                            linkPopoverOpen: mobileLinkPopoverOpen,
                            onLinkPopoverOpenChange: setMobileLinkPopoverOpen,
                            sendButton,
                          }}
                          footMenu={{
                            onAttach: handleAttachClick,
                            onOpenAside,
                            onSchedule: scheduledMessagesTrigger
                              ? () => scheduledMessagesOpenRef.current?.()
                              : undefined,
                            scheduledCount,
                            onOpenDrafts: stashedDraftsTrigger ? () => stashedDraftsOpenRef.current?.() : undefined,
                            draftCount: stashedDrafts?.drafts.length ?? 0,
                          }}
                          side={actionSide}
                          trailingContent={
                            <>
                              {micButton}
                              {stashedDraftsTrigger && <div hidden>{stashedDraftsTrigger}</div>}
                              {scheduledMessagesTrigger && <div hidden>{scheduledMessagesTrigger}</div>}
                            </>
                          }
                        />
                      ) : (
                        <ComposerActionBar
                          side={actionSide}
                          disabled={controlsDisabled}
                          formatOpen={formatOpen}
                          onToggleFormat={() => setFormatOpen((v) => !v)}
                          onInsertEmoji={insertEmoji}
                          onInsertMention={insertMention}
                          onInsertCommand={insertSlash}
                          onAttachClick={handleAttachClick}
                          onExpandClick={onExpandClick}
                          expandHref={expandHref}
                          sideHref={sideHref}
                          micButton={micButton}
                          stashedDraftsTrigger={stashedDraftsTrigger}
                          scheduledMessagesTrigger={scheduledMessagesTrigger}
                          sendButton={sendButton}
                        />
                      )}
                    </AskOverlay>
                  </div>
                )}
              </div>
            </div>

            {!isMobile && (
              <div className={cn("flex px-1 pt-1", mirrored ? "justify-start" : "justify-end")}>
                <ComposerSendHint hint={sendHint} />
              </div>
            )}
          </ComposerPillDndHost>
        </div>
      </StashedDraftsComposerBridgeContext.Provider>
    </TooltipProvider>
  )
}

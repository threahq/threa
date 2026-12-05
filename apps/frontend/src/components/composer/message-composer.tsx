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
import { Button } from "@/components/ui/button"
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
import { COLLAPSED_COMPOSER_ROW, COLLAPSED_COMPOSER_SHADOW } from "@/components/composer/collapsed-composer-bar"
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
import type { Node as ProseMirrorNode } from "@tiptap/pm/model"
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

/** What a drag over the card's padding or toolbar brings; the text itself takes its own drops at the pointer. */
function dropBesideText(event: DragEvent<HTMLElement>): "files" | "link" | null {
  if ((event.target as Element).closest('[contenteditable="true"]')) return null
  if (carriesAttachment(event.dataTransfer)) return "files"
  return event.dataTransfer.types.includes("text/uri-list") ? "link" : null
}

/** Platform-appropriate modifier key symbol (⌘ on Mac, Ctrl+ elsewhere) */
const MOD_SYMBOL = navigator.platform?.toLowerCase().includes("mac") ? "⌘" : "Ctrl+"
const MOD_KEY_NAME = navigator.platform?.toLowerCase().includes("mac") ? "Command" : "Control"

/**
 * How long to wait for the keyboard's viewport resize after an editor focus
 * before expanding the mobile chrome anyway. Covers hardware keyboards and
 * browsers that never resize the viewport; the soft-keyboard resize lands
 * well inside this on both Chrome and Firefox Android.
 */
const KEYBOARD_RESIZE_WAIT_MS = 300

export interface ComposerControlHandle {
  focus(): void
  focusAfterQuoteReply(): void
  getEditor(): Editor | null
  /** Open the snippet editor in this composer (e.g. from the command palette). */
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
  /** Abort an in-flight upload and drop its chip (the × during upload). */
  onCancelAttachmentUpload?: (id: string) => void
  /**
   * Context refs attached to the current draft (sidecar). Rendered inline
   * with `pendingAttachments` as one unified attachment row using the same
   * `<AttachmentPill>` primitive — matches the user mental model that both
   * are "things attached to this message" and preps for an eventual
   * unified bag where attachments live as another ref kind.
   */
  contextRefs?: DraftContextRef[]
  /** Stream id; required only when `contextRefs` is non-empty so the strip can build deep-links. */
  streamId?: string
  /**
   * Access anchor for the `/memos` picker. Defaults to `streamId`; pass it
   * explicitly when the composer has no real `streamId` yet (e.g. a draft thread
   * anchors to its parent stream). May be a thread or root — the backend resolves
   * the root.
   */
  memoAnchorStreamId?: string
  /**
   * Scopes the `/` command palette to this composer's stream instead of the
   * route's. Conversation surfaces (board card / panel) pass their own stream —
   * `null` when it isn't resolved yet, which is still a scoping claim: the route
   * must not stand in for it.
   */
  commandStreamId?: string | null
  /** False keeps workspace/stream/runtime commands out of the `/` menu; the editor's own items stay. */
  includeStreamCommands?: boolean
  /** Workspace id; without it the `/` command hand-off, mic, link and image previews, and context-ref strip stay off. */
  workspaceId?: string
  fileInputRef: RefObject<HTMLInputElement | null>
  onFileSelect: (e: ChangeEvent<HTMLInputElement>) => void
  /** Called when files are pasted or dropped into the editor */
  onFileUpload?: (file: File) => Promise<UploadResult>
  /** Current count of images for sequential naming of pasted images */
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

  /** How Enter key behaves: "enter" = Enter sends, "cmdEnter" = Cmd+Enter sends */
  messageSendMode?: MessageSendMode

  /** Auto-focus the editor when mounted */
  autoFocus?: boolean

  /** Show an emoji-only draft at the large size the timeline sends it at; off where sent messages never show large. */
  jumboEmojiPreview?: boolean

  /**
   * Mount with the mobile chrome (action bar + full editor) already open rather
   * than the compacted single-line resting state. For tap-to-open inline
   * composers (e.g. the board reply) the user has explicitly revealed the
   * composer, so it shouldn't step through the compacted phase before the
   * toolbar appears. Desktop always shows the chrome, so this is a no-op there.
   * Default false (the timeline/thread composers rest compacted on mobile).
   */
  initialMobileChromeOpen?: boolean
  /** Reports mobile focus/chrome changes so hosts can retire temporary layout slots after the keyboard closes. */
  onMobileChromeOpenChange?: (open: boolean) => void
  /** Reports focused mobile composition with text so timeline chrome can yield to the draft. */
  onMobileTypingChange?: (typing: boolean) => void

  /** Scope identifier — when it changes, re-focus the editor (if autoFocus) */
  scopeId?: string

  /** Called when ArrowUp is pressed in an empty editor — triggers edit-last-message */
  onEditLastMessage?: () => void

  /**
   * Called when Escape blurs the editor (only fires when no suggestion popup is
   * active — the popup consumes Escape first). Lets a host collapse a tap-to-open
   * inline composer on Escape without fighting the @/emoji/slash popovers.
   */
  onEscapeBlur?: () => void

  /** Called when the desktop expand button is clicked — opens fullscreen document editor */
  onExpandClick?: () => void
  /** Where the expand button navigates instead, when the expanded editor lives at a URL. */
  expandHref?: string
  /** Where opening the expanded editor beside the page navigates, offered beside expand. */
  sideHref?: string

  /** When true, the composer fills its container with full-height editor and always-visible toolbar */
  expanded?: boolean
  /** Called to collapse the expanded editor back to inline mode */
  onCollapse?: () => void
  /** Stream context for filtering which broadcast mentions (@channel, @here) are available */
  streamContext?: MentionStreamContext
  /** Imperative handle ref for programmatic focus from parent */
  composerRef?: React.MutableRefObject<ComposerControlHandle | null>

  /**
   * Triggered when the user presses Cmd/Ctrl+S with focus inside the composer,
   * or when they click "Save current" in the stashed-drafts picker. The host
   * is responsible for snapshotting the current content/attachments, adding a
   * row to the stash, and clearing the active draft. An
   * empty composer should no-op; the picker disables its own button when
   * `canStashCurrent` is false.
   */
  onStashDraft?: () => void

  /** Draft-pile behavior; the composer owns compact versus FAB presentation. */
  stashedDrafts?: Omit<StashedDraftsPickerProps, "size">

  /**
   * Slot for the unified scheduled-messages picker — both the "schedule this
   * draft" entry point and the "what's queued for this stream?" peek live
   * behind a single trigger. Omit to hide the affordance entirely (used by
   * edit forms and any composer that isn't sending a fresh message).
   */
  scheduledMessagesTrigger?: ReactNode

  /** Separate scheduled-messages slot sized for the expanded FAB drawer. */
  scheduledMessagesTriggerFab?: ReactNode

  /** Phone foot only: the aside button beside Attach (the `/aside` command by another handle). */
  onOpenAside?: () => void

  /** Readers the draft's references would expose; Send asks once per exposing source before sending. */
  sendWarning?: ComposerSendWarning | null
  /** Present while the warning for the current refs is still loading; Send waits on it briefly. */
  awaitSendWarning?: (() => Promise<ComposerSendWarning | null>) | null
  /** Exposing source streams by id; tints the editor's references to them. */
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
  // Controls (buttons, file input) are disabled during both external disable and sending.
  // The editor itself stays editable during sending so mobile keyboards don't close/reopen.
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
  // User-chosen composer height from the drag handle (mobile, chrome open).
  // Once chosen it is an explicit height, so even an empty draft follows the
  // handle. A never-resized composer remains content-driven under its natural
  // cap. Persisted per device on release.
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
    // Keep focus in the editor (and the keyboard up) through the drag.
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const rootHeight = root.getBoundingClientRect().height
    // The max-height caps the whole root — attachment tray and link previews
    // included — while the floor is defined against the editor card alone, so
    // the extras' height rides on top of the floor. Without this a tray plus
    // a preview at the card floor crushed the editor card toward zero.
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
    // The last pointermove and pointerup can batch before React commits; keep
    // the anchor record through that commit so the layout effect can restore it.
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
  // True while a dictation take is in flight. Keeps the mobile chrome (and the
  // mic button it lives in) mounted across a tap-outside blur so the session
  // isn't torn down mid-take.
  const [voiceActive, setVoiceActive] = useState(false)
  const isMobile = useIsMobileOrCoarse()
  // The expanded shell opens its format toolbar from the start on a pointer
  // device: it is a writing surface, and there is no selection bubble to reach
  // formatting from. On touch it starts closed like every other composer in the
  // app — `Aa` opens it — so a phone's writing surface doesn't hand two rows of
  // chrome to a keyboard that is about to take half the screen.
  const [formatOpen, setFormatOpen] = useState(expanded && !isMobile)

  // Height of everything above the editor card (attachment tray, link previews)
  // — the same "extras" the drag floor reserves, measured live because a
  // persisted cap outlives the state it was chosen in: shrink the composer with
  // nothing attached, attach a file later, and the cap no longer fits the tray
  // plus a usable card. The extras hold their height (shrinking clips their own
  // chips), so without this the card takes the whole deficit and its action bar
  // spills below the viewport.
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
  // Selection toolbar is a hover/mouse affordance, so it keys off the active
  // input mode (a finger suppresses it) rather than viewport width — a mouse on
  // a touchscreen laptop still gets it.
  const disableSelectionToolbar = useInputMode() === "touch"
  const blurTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const instructionsId = useId()
  // Marks portaled chrome (the + menu) as this composer's own, so a blur into it
  // doesn't collapse the mobile chrome while another composer's menu does.
  const chromeId = useId()

  // Mobile chrome (action bar + full editor) stays open while focused OR while
  // a dictation take is in flight (see mobileChromeOpen below). Mirrored in a
  // ref so the stable focus handlers can read the current value.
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

  // Defer the mobile chrome expansion until the keyboard's viewport resize
  // lands. Expanding on focus alone ran ~100ms ahead of the keyboard, so the
  // open read as two snaps: content nudged up for the taller composer, then
  // the keyboard jump. Waiting for the first visualViewport resize after the
  // focus — and rendering synchronously inside that event, in the same frame
  // useVisualViewport writes --viewport-height — fuses both into ONE snap
  // (the timeline ResizeObserver sees one combined layout change and pins
  // once). The timeout is the fallback for keyboards that never resize the
  // viewport (hardware keyboard); an already-open chrome skips the wait.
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
      // The viewport resize that arrives when focus has already LEFT the
      // composer is the keyboard closing, not opening — never expand on it.
      const root = mobileRootRef.current
      if (root && !root.contains(document.activeElement)) return
      flushSync(() => setMobileFocused(true))
      // Re-assert focus for the tap-to-reveal path, where the editor was
      // focused while still zero-height.
      richEditorRef.current?.focus()
    }
    const timeoutId = window.setTimeout(open, KEYBOARD_RESIZE_WAIT_MS)
    // Both browsers dispatch `window` resize BEFORE visualViewport resize
    // (separate events) — useVisualViewport writes --viewport-height on
    // whichever lands first, so the chrome must open on the first of the two
    // or it trails the keyboard snap by a dispatch and reads as a second
    // phase. The handlers run after useVisualViewport's (attached earlier),
    // so the flushSync render shares the height write's frame.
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

  // Imperative handle to the live mic button so the composer can end the
  // dictation take when it sends or clears the draft (drops the polish toggle
  // and any warning chrome rather than letting them ride out a timer).
  const micRef = useRef<MicButtonHandle | null>(null)
  // Preserve a live ghost while both the mic and editor refs are still mounted.
  // Hook-level passive cleanup is too late when the whole composer unmounts:
  // React has already detached the RichEditor imperative ref by then.
  useLayoutEffect(() => {
    return () => micRef.current?.prepareSendAsIs()
  }, [scopeId])
  // Edge-detect the composer emptying (send-clear, manual delete, stash) so we
  // tear down the dictation session exactly once on the non-empty → empty transition.
  const wasEmptyRef = useRef(isEmptyContent(content))
  useEffect(() => {
    const empty = isEmptyContent(content)
    const wasEmpty = wasEmptyRef.current
    wasEmptyRef.current = empty
    if (empty && !wasEmpty) micRef.current?.abort()
  }, [content])

  // Close inline format toolbar and collapse expansion when navigating to a different stream/scope.
  // Clearing voiceActive collapses the mobile chrome; combined with the scopeId-keyed mic below,
  // an in-flight dictation take ends on navigation rather than carrying over into the next stream.
  // The first run (mount) is skipped so an opt-in initialMobileChromeOpen isn't cleared before it
  // shows; the reset only matters on a later scope CHANGE. For every existing caller the mount-time
  // state is already all-closed, so skipping that run is a no-op for them.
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

  // Reset mobile-only state when viewport crosses the mobile/desktop threshold
  useEffect(() => {
    if (!isMobile) {
      cancelPendingChromeOpen()
      setMobileExpanded(false)
      setMobileFocused(false)
      setMobileLinkPopoverOpen(false)
    }
  }, [isMobile, cancelPendingChromeOpen])

  // The collapsed mobile bar still hosts the live editor at zero height, and a
  // race can leave DOM focus inside it — e.g. a stream switch collapses the
  // chrome without blurring (link taps don't blur contentEditable on iOS), and
  // the draft-swap setContent then re-asserts focus (apply-external-content).
  // Keystrokes into that hidden editor land with the caret clamped to the doc
  // start, so text comes out reversed. Typing is proof the user has focus:
  // reveal the chrome instead of swallowing input. flushSync so the editor is
  // visible before the browser applies this very input event; the selection is
  // untouched (the editor never unmounts and nothing calls focus()).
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

  // Track focus state for mobile progressive disclosure.
  // Uses a small delay on blur to avoid flicker when focus moves between editor and action bar buttons.
  const handleFocusCapture = useCallback(
    (e: React.FocusEvent<HTMLElement>) => {
      if (blurTimeoutRef.current) {
        clearTimeout(blurTimeoutRef.current)
        blurTimeoutRef.current = null
      }
      // An editor focus raises the keyboard — open the chrome together with
      // its resize (one snap). Focus landing on other controls (the preview
      // send button) raises no keyboard, so there is nothing to wait for.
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
      // Focus hopping to another control *inside* the composer (a toolbar button,
      // the link popover) must keep the mobile chrome open — never collapse.
      // The + menu is portaled to <body>, so it is outside the root in the DOM
      // while being this composer's own chrome; `data-composer-chrome` carrying
      // this composer's id marks it as inside (another composer's menu is not).
      const within = (node: Node | null) =>
        !!node &&
        (root.contains(node) ||
          node.parentElement?.closest("[data-composer-chrome]")?.getAttribute("data-composer-chrome") === chromeId)
      const related = e.relatedTarget as Node | null
      if (within(related)) return

      const collapse = () => {
        blurTimeoutRef.current = null
        // A within-composer refocus that landed a tick later (mobile toolbar taps
        // where relatedTarget is null) cancels the collapse.
        if (within(document.activeElement)) return
        cancelPendingChromeOpen()
        setMobileFocused(false)
        setMobileExpanded(false)
        setFormatOpen(false)
        setMobileLinkPopoverOpen(false)
      }
      // Focus is leaving the composer (tap outside → keyboard closing). Collapse on
      // the next tick instead of after 150ms, so the chrome shrink runs *together*
      // with the keyboard-close viewport change rather than landing afterward as a
      // separate, jarring second step. The one-tick defer (not synchronous) still
      // lets a refocus into the composer cancel it via the activeElement guard.
      blurTimeoutRef.current = setTimeout(collapse, 0)
    },
    [cancelPendingChromeOpen, chromeId]
  )

  // Cleanup timeouts/listeners on unmount
  useEffect(
    () => () => {
      if (blurTimeoutRef.current) clearTimeout(blurTimeoutRef.current)
      cancelPendingChromeOpen()
    },
    [cancelPendingChromeOpen]
  )

  // Track whether the caret is inside a table so we can surface a discoverability
  // hint on mobile — the floating selection toolbar is suppressed on mobile, so
  // without this hint there's no visible cue that the format toolbar holds row
  // and column controls.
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

  // Build the send mode hint text (reactive to preference changes).
  // Expanded (fullscreen) and mobile always use cmdEnter — on mobile the send button
  // is the only way to send, so Enter just inserts a newline.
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

  // Plain-text first line for the mobile collapsed preview bar
  const previewText = useMemo(() => collapsedComposerPreview(content), [content])

  // Set for the one pick started from `/attachment` → "Upload a file…", so the
  // result inserts inline at the caret instead of only joining the tray.
  const inlineUploadRequestRef = useRef(false)

  // An armed inline request that never produced a pick (dialog dismissed) must
  // not survive into the next, unrelated one.
  const disarmInlineUpload = useCallback(() => {
    inlineUploadRequestRef.current = false
    richEditorRef.current?.cancelPendingInlineUpload()
  }, [])

  // The OS dialog's dismissal fires `cancel` on the input (no `change`), which
  // React has no prop for — bind it on the ref so an abandoned pick disarms.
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

  const handleAttachClick = useCallback(() => {
    disarmInlineUpload()
    fileInputRef.current?.click()
  }, [disarmInlineUpload, fileInputRef])

  const handleRequestInlineUpload = useCallback(() => {
    inlineUploadRequestRef.current = true
    fileInputRef.current?.click()
  }, [fileInputRef])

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

  // Files dropped beside the text land at the caret if the composer is being typed in, else at the end.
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
      attachDroppedFiles(Array.from(e.dataTransfer.files))
    }
  }

  // Stable wrappers that read the editor handle at call time (not render time),
  // so they stay fresh whether invoked from an inline toolbar button or a
  // folded "+" overflow menu item.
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

  // Stable, so an answer given after a rerender still sends through the current `onSubmit`.
  const send = useStableCallback((options?: ComposerSubmitOptions) => {
    setFormatOpen(false)
    resetMobileComposerSize()
    setMobileLinkPopoverOpen(false)
    // End any in-flight take first: this flushes the live hypothesis into the
    // editor (so the tail lands in the message) and drops the polish toggle +
    // warnings before we snapshot the content below.
    micRef.current?.prepareSendAsIs()
    const editor = richEditorRef.current?.getEditor()
    // The send button never reaches the editor's Enter path, where an emoticon at the caret converts.
    editor?.commands.commitEmoticon()
    onSubmit(editor?.getJSON() as JSONContent | undefined, options)
  })

  // A host that clears the editor as its send starts lets the next message be
  // typed before that send finishes; submitting it then queues it. Content the
  // send left in place is that send's own, so pressing again stays a no-op.
  const [submittedContent, setSubmittedContent] = useState<JSONContent | null>(null)
  const canQueueSubmit = isSubmitting && content !== submittedContent && !isEmptyContent(content)
  const queuedSubmitDocRef = useRef<ProseMirrorNode | null>(null)
  const handleSubmit = useCallback(() => {
    const editor = richEditorRef.current?.getEditor()
    if (!canSubmit) {
      if (canQueueSubmit && editor) queuedSubmitDocRef.current = editor.state.doc
      return
    }
    if (editor && isDocCreatePending(editor)) return
    setSubmittedContent(content)
    if (question) {
      answerQuestion()
      return
    }
    void submitAsking(send)
  }, [canSubmit, canQueueSubmit, content, question, answerQuestion, submitAsking, send])

  // A failed send restores its content into the editor and further typing edits
  // it; either way the queued doc no longer matches and the text stays put.
  useEffect(() => {
    const queued = queuedSubmitDocRef.current
    if (isSubmitting || !queued) return
    queuedSubmitDocRef.current = null
    if (richEditorRef.current?.getEditor()?.state.doc.eq(queued)) handleSubmit()
  }, [isSubmitting, handleSubmit])

  const handleEditorFocus = useCallback(() => {
    dismissQuestion()
    handleComposerFocus()
  }, [dismissQuestion, handleComposerFocus])

  // Stable ref so TipTap's captured closure always invokes the current handler
  // without needing to re-register on every render.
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

  // Expose focus() to parent via composerRef so external triggers (e.g. quote reply)
  // can open the mobile editor and focus it programmatically.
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
      // Mirror focus(): on mobile the editor only mounts once focused, so reveal
      // it first, then open the snippet editor on the next frame.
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

  // `draftStash` stashes the current draft. Attached in the capture phase on
  // the composer root so it runs before TipTap's contentEditable sees the
  // event, and before the browser's default "save page" behavior. Capture
  // scopes the shortcut to whichever composer actually received focus — if
  // main + thread are both mounted, only the focused one fires. Registered
  // via `SHORTCUT_ACTIONS`, so the user can remap it in settings.
  const stashBinding = getEffectiveKeyBinding("draftStash", preferencesCtx?.preferences?.keyboardShortcuts ?? {})

  // Cmd/Ctrl+S with nothing to stash flips to "show me my drafts": open the
  // hosted picker (registered via context — the picker is a slot node).
  const stashedDraftsOpenRef = useRef<(() => void) | null>(null)
  const scheduledMessagesOpenRef = useRef<(() => void) | null>(null)
  // The picker owns the pending list; the phone foot hides its trigger, so it
  // publishes the count here for the "+" to wear.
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
      // Capture phase, ahead of the editor's own Escape (blur) and the expanded
      // shell's (collapse): the first Escape only takes the question away.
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

  // Chip state is a view of the document: how many references each attachment
  // has, and — on delete — the references that go with it (INV-15: the cascade
  // is a command the composer issues, never persistence reaching into a doc).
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

  const sendDisabled = !canSubmit && !canQueueSubmit
  const sendAriaLabel = labelWithWarning(isSubmitting ? submittingLabel : submitLabel)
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
      disabled={sendDisabled}
      aria-label={sendAriaLabel}
      className="relative h-[30px] w-[30px] shrink-0 p-0 rounded-md"
    >
      <ArrowUp className="h-4 w-4" />
      {sendBadge}
    </Button>
  )

  // Always available on workspace surfaces so dictation can be resumed after the
  // composer already has text — appended at the caret like committed speech.
  const insertTranscribedText = useCallback(
    (text: string, options?: { joinPrevious?: boolean }) => richEditorRef.current?.insertTranscribedText(text, options),
    []
  )
  const setDictationInterim = useCallback((text: string) => richEditorRef.current?.setDictationInterim(text), [])
  // Polished-chunk wiring: the editor tracks each polished chunk by id so a
  // session-wide toggle can swap them in-place between polished and raw.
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
  // Draft text around the caret, captured when a take starts and sent as
  // read-only context for the polish model — so dictated corrections can match
  // the spelling of names/terms already in the message and the polished text
  // flows with the sentence it lands in. Plain text is intentional here: this
  // is model context, not message content (the INV-58 contentJson rule governs
  // what we store/send as content, not what we show a model).
  const getDictationDraftContext = useCallback(() => {
    const editor = richEditorRef.current?.getEditor()
    if (!editor) return null
    const { doc, selection } = editor.state
    return getDictationMarkdownContext(doc, selection, VOICE_DRAFT_CONTEXT_MAX_CHARS)
  }, [])
  // Keyed by scopeId so navigation ends the old take after its layout cleanup
  // has preserved any visible interim in the composer.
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

            {/* Editor — fills remaining space. Desktop: toolbar + actions in one bar via
              toolbarTrailingContent. Touch: no toolbar here — Chrome scrolls the focused
              editor to the top of this scroller once the keyboard shortens it, which would
              push a top toolbar out of view; the chrome lives at the foot instead. */}
            <div
              className={cn(
                "flex-1 min-h-0 overflow-y-auto px-4 [&_.tiptap]:max-h-none",
                // Desktop gives the editor a floor and extra room below so the
                // writing position can sit mid-screen; on touch the pane is
                // short and the keyboard eats half of it, so the scroller only
                // scrolls when the text itself needs it.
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
                {/* Focus guard wraps only the action row — the format toolbar below
                    hosts the link editor's URL input, which needs native focus. */}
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
                        <span className="text-sm leading-none">😊</span>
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
                        disabled={sendDisabled}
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
        {/* Message input wrapper — dvh units respect the virtual keyboard on mobile */}
        <div
          ref={mobileRootRef}
          data-composer-expanded={mobileExpanded ? true : undefined}
          className={cn(
            // No transition on max/min-height: animating the shell's layout box
            // re-runs layout every frame, and the timeline scroller above resizes
            // with it — each frame fires its ResizeObserver, re-pins to bottom,
            // and forces a virtua re-measure (~10fps on low-end Android).
            // Snap instead, same
            // as the keyboard choreography.
            "flex flex-col",
            "max-h-[380px] min-h-0",
            className
          )}
          style={mobileRootStyle}
          onFocusCapture={isMobile ? handleFocusCapture : undefined}
          onBlurCapture={isMobile ? handleBlurCapture : undefined}
          onKeyDownCapture={handleComposerKeyDownCapture}
        >
          <p id={instructionsId} className="sr-only">
            {screenReaderInstructions}
          </p>
          {/* One drag context around the tray and the editor: the tray keeps its
            own position above the card and its chips still drag into the text.
            Wrapping it renders no DOM node, so the layout is unchanged. */}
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

            <div className="input-glow-wrapper flex-1 flex flex-col min-h-0">
              <div
                data-composer-card
                className={cn(
                  "relative rounded-[16px] border border-input flex flex-col flex-1 min-h-0",
                  // Floating-composer shadow on the inline (non-expanded) card; the
                  // expanded fullscreen sheet stays flat.
                  !mobileExpanded && COLLAPSED_COMPOSER_SHADOW,
                  // Glass (translucent + backdrop-blur) lets the timeline show through
                  // the floating composer, but backdrop-filter re-rasterizes the blurred
                  // backdrop on every repaint — cheap on desktop, a frame-killer on
                  // mobile over a long, image-heavy timeline while typing. Opaque on
                  // mobile; keep the glass on desktop where the GPU absorbs it.
                  !mobileExpanded && !isMobile ? "bg-card/75 backdrop-blur-md" : "bg-card",
                  // Compact padding when mobile-unfocused (single line), normal otherwise
                  isMobile && !mobileChromeOpen ? "px-3 py-2" : "p-3 gap-2",
                  // The outer editor viewport stays the sole scroll owner on
                  // mobile, including before the first drag.
                  isMobile && mobileChromeOpen && "[&_.tiptap]:max-h-none"
                )}
                onDragOver={onDragOverBesideText}
                onDrop={onDropBesideText}
                onClick={(e) => {
                  if ((e.target as HTMLElement).closest("button,a,input,textarea,[contenteditable],[role='button']"))
                    return
                  // On mobile unfocused, focus the (still zero-height) editor now —
                  // raising the keyboard — and expand the chrome together with the
                  // keyboard's viewport resize, so the open is a single snap.
                  if (isMobile && !mobileChromeOpen) {
                    openMobileChromeWithKeyboard()
                    richEditorRef.current?.focus()
                    return
                  }
                  richEditorRef.current?.focus()
                }}
              >
                <PaneAttachTarget root={mobileRootRef} attach={attachDroppedFiles} />
                {/* Drag handle: resize the open composer by its top edge. A
                    pointer control only (no keyboard path) — the expand toggle
                    in the action bar remains the accessible size control. */}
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
                          {previewText || placeholder}
                        </span>
                        {/* Focusing Send would open the chrome and unmount this row's
                            button before mouseup, so the tap's click never fires. */}
                        <div className="pointer-events-auto" onMouseDown={(e) => e.preventDefault()}>
                          {sendButton}
                        </div>
                      </>
                    )}
                  </div>
                )}

                {/* Mobile-only table hint — the floating selection toolbar is
               suppressed on mobile (it conflicts with the OS selection popup),
               so without this banner there's no visible cue that the row /
               column / delete controls live behind the Aa button. */}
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

                {/* Editor — always mounted to preserve state; hidden in preview mode */}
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
                  {/* Desktop: the editor element keeps its own scroll cap, so the
                      toolbars above it and the selection bubble stay outside any
                      scroller. The flex chain slot → this wrapper → RichEditor's
                      container → EditorContent → .tiptap lets that cap shrink
                      with the card when a tall attachment tray squeezes it. */}
                  <div className={isMobile ? "h-full" : "flex min-h-0 flex-1 flex-col"}>{sharedEditor}</div>
                </div>

                {/* Bottom action bar — visible on desktop always, on mobile when focused or dictating.
               onMouseDown preventDefault keeps editor focus on mobile so the virtual keyboard
               stays open when tapping any button in this bar.

               Subtlety: React synthetic events bubble through the *React component
               tree*, not the DOM tree. Slots like `scheduledMessagesTrigger` host
               Radix Popover/Dialog whose content is portaled into <body>, but
               their synthetic events still bubble back here through the React
               tree. A blanket `preventDefault` therefore cancels native focus on
               inputs (date/time pickers, search inputs) inside those portals. The
               DOM-subtree guard below limits the suppression to elements actually
               living under this wrapper — buttons in our own action bar — and
               leaves portaled content untouched. */}
                {(!isMobile || mobileChromeOpen) && (
                  <div
                    ref={actionBarWrapperRef}
                    className="relative"
                    onMouseDown={(e) => {
                      if (!actionBarWrapperRef.current?.contains(e.target as Node)) return
                      // Cancelling mousedown also cancels a drag, and a link here drags out as a pane.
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
                              {/* Drafts and Schedule are rows in the + menu on a phone; the
                                pickers stay mounted (hidden) so their popovers and open
                                bridges survive, the same way the desktop overflow keeps them. */}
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

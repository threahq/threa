import { memo, type ComponentProps, type ReactNode, useRef, useEffect, useState, useMemo, useCallback } from "react"
import {
  isAsideHostType,
  StreamTypes,
  isSentViaApi,
  LabelableResourceTypes,
  type StreamEvent,
  type AttachmentSummary,
  type ContentRange,
  type JSONContent,
  type LinkPreviewSummary,
  type MemoEmbedSummary,
  type ThreadSummary,
  type MovedFromProvenance,
} from "@threahq/types"
import { toast } from "sonner"
import { LazyTooltip } from "@/components/ui/lazy-overlay"
import { TooltipContent } from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import { MarkdownContent, AttachmentProvider } from "@/components/ui/markdown-content"
import { MessageContextBadge } from "@/components/composer"
import { RelativeTime } from "@/components/relative-time"
import { ActorAvatar } from "@/components/actor-avatar"
import { actorRowTheme } from "@/components/message/actor-row-theme"
import { ModelBadge } from "@/components/message/model-badge"
import {
  MESSAGE_ROW_CONTINUATION_PADDING,
  MESSAGE_ROW_HEAD_PADDING,
  messageRowToolbarClassName,
} from "@/components/message/message-row-layout"
import {
  usePendingMessages,
  usePendingMessageStatus,
  usePanel,
  usePanelId,
  useLatestPanel,
  useLatestRoute,
  createConversationPanelId,
  useLatestTrace,
} from "@/contexts"
import { useUserProfile } from "@/components/user-profile"
import { useDeleteMessage } from "@/hooks/use-delete-message"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { useRerenderAt } from "@/hooks/use-rerender-at"
import { formatStatusClearLabel } from "@/lib/status"
import { getStreamName } from "@/lib/streams"
import { useMessageMarkdownCopy } from "@/hooks/use-message-markdown-copy"
import { useDecryptedMessageContent, type DecryptedMessageContent } from "@/hooks/use-decrypted-message-content"
import { useEditLastMessage } from "./edit-last-message-context"
import {
  useActors,
  useMovedTombstone,
  useWorkspaceUserId,
  useMessageReactions,
  reactionShortcodes,
  focusAtEnd,
  findVisibleZoneEditor,
  useThreadDraft,
} from "@/hooks"
import { Quote, MessageSquareReply, Check, Layers } from "lucide-react"
import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"
import { EmojiText, WorkspaceEmoji } from "@/components/workspace-emoji"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useInputMode } from "@/hooks/use-input-mode"
import { useConversationTitle } from "@/hooks/use-conversation-title"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { useLongPress } from "@/hooks/use-long-press"
import { AttachmentGalleryHost, AttachmentList, useAttachmentGalleryHost } from "./attachment-list"
import { E2eAttachmentList } from "./e2e-attachment-list"
import type { AttachmentRef } from "@/lib/crypto/attachment-crypto"
import type { SealedSourceItem } from "@threahq/crypto"
import { MessageSourceList } from "./message-sources"
import { LinkPreviewList } from "./link-preview-list"
import { MemoPreviewList } from "./memo-preview-list"
import { GiphyPreviewList } from "./giphy-preview-list"
import { LinkPreviewProvider, useLinkPreviewContext } from "@/lib/markdown/link-preview-context"
import { CollapsibleBody, useCollapsibleProbe, useMessageCollapseSettings } from "@/lib/markdown/collapsible-body"
import { useJumboEmoji } from "@/lib/jumbo-emoji"
import { useRunFoldBody } from "./run-fold-context"
import { MarkdownBlockProvider } from "@/lib/markdown/markdown-block-context"
import { MessageContextMenu } from "./message-context-menu"
import { SaveMessageButton } from "./save-message-button"
import { ReminderPickerSheet } from "./reminder-picker-sheet"
import { useSavedForMessage, useSaveMessage, useDeleteSaved } from "@/hooks/use-saved"
import { useOpenAside } from "@/hooks/use-open-aside"
import { useAgentBlock } from "./agent-block-context"
import { parseMarkdown } from "@threahq/prosemirror"
import { MessageActionDrawer } from "./message-action-drawer"
import { containsCodeBlock, isAgentTraceActor } from "./message-actions"
import { ThreadSlot } from "./thread-slot"
import { useHostArchived } from "./host-archived-context"
import { useThreadAnchor } from "./use-thread-anchor"
import { DeleteMessageDialog } from "./delete-message-dialog"
import { MessageEditForm } from "./message-edit-form"
import { UnsentMessageEditForm } from "./unsent-message-edit-form"
import { UnsentMessageActionDrawer } from "./unsent-message-action-drawer"
import { EditedIndicator } from "./edited-indicator"
import { MovedFromIndicator } from "./moved-from-indicator"
import { MovedMessagesDrawer } from "./moved-messages-drawer"
import { SavedIndicator } from "@/components/saved/saved-indicator"
import { LabelStack } from "@/components/labels/label-stack"
import { LabelPicker } from "@/components/labels/label-picker"
import { MessageHistoryDialog } from "./message-history-dialog"
import { MessageReactions } from "./message-reactions"
import { ReactionEmojiPicker } from "./reaction-emoji-picker"
import { resolveQuoteSelection, resolveShareSelection, type QuoteSelection } from "@/lib/quote-selection"
import { registerReferenceSource } from "@/stores/reference-source-store"
import { useQuoteReply } from "./quote-reply-context"
import { useConversationReply } from "./conversation-reply-context"
import { useSwipeAction, type SwipeArm } from "@/hooks/use-swipe-action"
import { SwipeReveal } from "@/components/message/swipe-reveal"
import { useStreamFromStore } from "@/stores/stream-store"
import type { CachedStream } from "@/stores/workspace-store"
import { queueShareHandoff } from "@/stores/composer-handoff-store"
import { navigateAfterShareHandoff } from "@/lib/share-navigation"
import { ShareMessageModal } from "@/components/share/share-message-modal"
import { useIsOnline } from "@/components/layout/connection-status"
import type { BatchTimelineState } from "./event-list"
import { dispatchStartBatchSelect } from "@/lib/batch-selection-events"
import { dispatchMarkReadUpToHere, dispatchMarkUnread } from "@/lib/mark-read-events"
import { useRowReadState } from "./read-frontier-context"
import { ConversationPickerDrawer } from "./conversation-overlay/conversation-overlay"
import { useConversationOverlayRow } from "./conversation-overlay/row-context"
import { useMessageConversationId } from "./conversation-overlay/message-conversation-context"
import type { ConversationRevival } from "./conversation-overlay/model"
import { stripShortcodeColons } from "@/lib/emoji-picker"

const SLOW_SEND_THRESHOLD_MS = 5000
const NO_REACTIONS: Record<string, string[]> = {}
const NO_ATTACHMENTS: NonNullable<MessagePayload["attachments"]> = []

interface MessagePayload {
  messageId: string
  contentMarkdown: string
  contentJson?: JSONContent
  /** Optional: events cached in IDB before the field shipped carry no revision. */
  revision?: number
  attachments?: AttachmentSummary[]
  linkPreviews?: LinkPreviewSummary[]
  memoEmbeds?: MemoEmbedSummary[]
  replyCount?: number
  threadId?: string
  /**
   * Aggregated latest-reply preview + participants. Populated by bootstrap
   * enrichment for messages with ≥1 non-deleted reply. Consumed by ThreadCard.
   */
  threadSummary?: ThreadSummary
  sessionId?: string
  editedAt?: string
  sentVia?: string
  reactions?: Record<string, string[]>
  /**
   * Stamped onto the relocated `message_created` payload by the move flow.
   * Surfaces a small "moved from #X" indicator alongside the timestamp so
   * scrollers-by can see this message wasn't authored in this stream. We
   * keep only the most recent move — re-moves overwrite earlier provenance.
   */
  movedFrom?: MovedFromProvenance
}

interface MessageEventProps {
  event: StreamEvent
  workspaceId: string
  streamId: string
  /** This message is the thread parent shown at the top of the thread panel */
  isThreadParent?: boolean
  /** Whether to highlight this message (scroll into view and flash) */
  isHighlighted?: boolean
  /** Whether this message just arrived via socket (brief subtle indicator) */
  isNew?: boolean
  /** Views that suppress session cards (channels): a session running in this
   *  stream has no card, so the thread slot carries its indicator instead. */
  hideSessionCards?: boolean
  /** Defer non-critical per-message hydration until coordinated reveal completes */
  deferSecondaryHydration?: boolean
  /**
   * When true, render as a same-author continuation: drop the header row,
   * show only the gutter micro-time and body. `MessageLayout` ignores this
   * in pending/failed/editing states so those always render with a full
   * header.
   */
  groupContinuation?: boolean
  /**
   * True when this is the first message in the stream. Anchors the
   * `<MessageContextBadge>` for bag-attached scratchpads — same UX pattern
   * as a file-attachment chip that lived on the composer pre-send and now
   * lives on the message that "carried" it.
   */
  isFirstMessage?: boolean
  /**
   * Topic-revival annotation for the on-message provenance chip, when this
   * message reopens a scattered conversation (channel/DM timelines only).
   */
  revival?: ConversationRevival
  /**
   * The model this message was authored on, when it differs from the persona's
   * own — a subagent turn. Renders the header chip; absent on every ordinary
   * message. The window test lives in `EventItem`, which holds the run's card.
   */
  modelBadgeId?: string
  batch?: BatchTimelineState
}

interface MessageLayoutProps {
  event: StreamEvent
  payload: MessagePayload
  workspaceId: string
  streamId: string
  actorName: string
  /** True when this is the first message in the stream — renders `<MessageContextBadge>` for bag-attached scratchpads. */
  isFirstMessage?: boolean
  /**
   * The model this message was authored on, when it differs from the persona's
   * own — a subagent turn. Renders the header chip; absent on every ordinary
   * message. The window test lives in `EventItem`, which holds the run's card.
   */
  modelBadgeId?: string
  /** Persona slug for SVG icon support (e.g., "ariadne") */
  /** User avatar image URL */
  statusIndicator: ReactNode
  /**
   * Inline action buttons rendered in the header row (pending/failed/editing
   * states). Suppressed on continuations, where the header row is collapsed.
   * Desktop hover actions for sent messages live in `hoverActions` instead.
   */
  actions?: ReactNode
  /**
   * Absolute-positioned hover toolbar for sent messages. Floated above the
   * message row so it works identically on heads and continuations without
   * competing with inline layout. Renderer hides on touch devices.
   */
  hoverActions?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  /**
   * Decrypted E2E attachment refs (key/iv/filename/mime), surfaced from the
   * SSK-sealed payload. When present, the body renders `<E2eAttachmentList>`
   * (fetch + decrypt on view) instead of the plaintext `<AttachmentList>` —
   * the server-side attachment rows are opaque placeholders for E2E messages.
   */
  attachmentRefs?: AttachmentRef[]
  /**
   * Decrypted E2E citation sources, surfaced from the SSK-sealed payload of an
   * agent reply (E2EE-9 — sources only ever exist inside the ciphertext).
   * When present and non-empty, the body renders `<MessageSourceList>`.
   */
  sources?: SealedSourceItem[]
  containerClassName?: string
  isHighlighted?: boolean
  isNew?: boolean
  isEditing?: boolean
  /**
   * Render as a same-author continuation: no header row, 32px gutter column
   * holding a compact HH:mm stamp instead of the avatar. Ignored when the
   * layout is already in edit mode (the edit form needs its full column).
   */
  isGroupContinuation?: boolean
  containerRef?: React.RefObject<HTMLDivElement | null>
  deferSecondaryHydration?: boolean
  /** Touch event handlers for mobile long-press */
  touchHandlers?: {
    onTouchStart: (e: React.TouchEvent) => void
    onTouchEnd: () => void
    onTouchMove: (e: React.TouchEvent) => void
    onTouchCancel: () => void
    onContextMenu: (e: React.MouseEvent) => void
  }
  /** Whether the row is off its resting position, following `--swipe-x` (mobile swipe-to-quote). */
  swipeActive?: boolean
  /** Whether swipe has passed the threshold */
  swipeLocked?: boolean
  /** Which action the locked swipe releases into: quote, or (after the L's downward leg) an aside. */
  swipeArm?: SwipeArm
  /** Whether the row is pulled down the L's leg, following `--swipe-y`. */
  swipePulled?: boolean
  /** Whether the L can pay off on this row (the reveal shows the pull hint). */
  swipeCanPullDown?: boolean
  batch?: BatchTimelineState
  /** Told whether the body is tall enough to fold behind Show more. */
  onCollapsibleChange?: (collapsible: boolean) => void
}

function focusVisibleZoneEditor(zone: HTMLElement | null, attempt = 0) {
  if (!zone) return

  const editor = findVisibleZoneEditor(zone)
  if (editor) {
    focusAtEnd(editor)
    return
  }

  if (attempt >= 4) return
  requestAnimationFrame(() => focusVisibleZoneEditor(zone, attempt + 1))
}

/** Reads hovered link URL from context and passes to LinkPreviewList */
const MessageLinkPreviews = memo(function MessageLinkPreviews({
  messageId,
  workspaceId,
  previews,
  hydrateFromApi,
  renderBeforePreviews,
}: {
  messageId: string
  workspaceId: string
  previews?: LinkPreviewSummary[]
  hydrateFromApi?: boolean
  renderBeforePreviews?: React.ComponentProps<typeof LinkPreviewList>["renderBeforePreviews"]
}) {
  const linkPreviewContext = useLinkPreviewContext()
  return (
    <LinkPreviewList
      messageId={messageId}
      workspaceId={workspaceId}
      previews={previews}
      hoveredUrl={linkPreviewContext?.hoveredLinkUrl}
      hydrateFromApi={hydrateFromApi}
      renderBeforePreviews={renderBeforePreviews}
    />
  )
})

/**
 * On-message topic-provenance chip (mechanism A). Rendered in the message
 * footer — under the body, mirroring `ThreadSlot` — on a message that revives a
 * scattered conversation (its previous member row is not the one directly
 * above), so a late "Pizza" reads as "continues Pizza · 3h ago" instead of a
 * non-sequitur. Tapping opens the conversation's side panel (`conv:<id>`); a
 * `<Link>` keeps it URL-driven (INV-40, INV-59).
 *
 * On its own full-width line (not squeezed into the header meta row), so a long
 * topic truncates cleanly instead of overflowing a phone's non-wrapping header.
 * Conversation membership resolves from a query that lands after the timeline
 * paints, so the chip mounts at its final size like `ThreadSlot`'s card,
 * `LabelStack`, and link previews already do on this row — no grow-in height
 * animation, which on a late-hydrating row jitters virtua's scroll compensation
 * on mobile.
 *
 * `min-h` matches the footer's tap-target floor (`MessageReactions` pills are
 * `min-h-[26px]`) so this navigation target isn't smaller than its neighbors on
 * touch. The "· <terse time>" is the topic's last activity, the same shape as
 * `ThreadSlot`'s "<n> replies · <last reply>" — a footer affordance's own time,
 * read as such, not the message's send time.
 *
 * Uses the `Layers` glyph (the conversation identity across the overlay) rather
 * than the move indicator's `CornerDownRight`, and stays neutral/muted rather
 * than the thread affordance's gold — a conversation is a quiet "soft thread",
 * not Ariadne's structural gold line. The topic label mirrors the overlay's
 * `topicSummary || fallback` rendering.
 */
function ConversationProvenanceChip({ revival, workspaceId }: { revival: ConversationRevival; workspaceId: string }) {
  const { getPanelUrl } = usePanel()
  const href = getPanelUrl(createConversationPanelId(revival.conversationId))
  const topic = useConversationTitle(workspaceId, revival) || "an earlier conversation"
  return (
    <Link
      to={href}
      aria-label={`Continues ${topic} — open conversation`}
      className={cn(
        "group/prov mt-0.5 flex min-h-[26px] min-w-0 items-center gap-1.5 text-xs",
        "text-muted-foreground transition-colors hover:text-foreground"
      )}
    >
      <Layers className="h-3 w-3 shrink-0 text-muted-foreground/60 transition-colors group-hover/prov:text-foreground/70" />
      <span className="min-w-0 truncate">
        continues <span className="font-medium text-foreground/80 group-hover/prov:underline">{topic}</span>
      </span>
      {/* Omitted, not "just now": absent means this conversation's earlier
          member isn't loaded into the current render, not that it's recent —
          the chip still fires (a topic switch needs the same grounding either
          way), it just can't claim a time it doesn't know. */}
      {revival.previousActivityAt && (
        <>
          <span aria-hidden className="text-muted-foreground/40">
            ·
          </span>
          <RelativeTime date={revival.previousActivityAt} terse className="shrink-0 text-muted-foreground/70" />
        </>
      )}
    </Link>
  )
}

/**
 * Avatar-as-toggle for batch-selection mode (Gmail Android pattern).
 *
 * The avatar is the leading slot for non-continuation rows; in batch mode it
 * doubles as the per-message selection control. To avoid a "cheap" stacked
 * look, we never blend layers via transparency — the avatar and the check
 * circle each toggle their own `display`, so only one is in the DOM flow at
 * any given (row-state, hover-state) combination. Three states:
 *
 * - rest (unselected, no group-hover) → avatar visible
 * - group-hover (unselected) → outline-only check circle (primary border on
 *   transparent fill — reads as "preview before you click")
 * - checked → solid primary fill with white check
 *
 * The hover→checked transition is a `bg/text-color` change on the same
 * element so it animates smoothly; the rest↔hover swap is instant (display
 * none/grid) which reads as snappy rather than draggy. The whole row still
 * toggles on click via `MessageLayout`'s `onClick`; this component is a
 * visual affordance, not its own button.
 */
function BatchSelectionAvatar({
  selected,
  actorId,
  actorType,
  workspaceId,
  alt,
}: {
  selected: boolean
  actorId: string | null | undefined
  actorType?: StreamEvent["actorType"]
  workspaceId: string
  alt: string
}) {
  // Wrapper has to match ActorAvatar size="md" exactly (h-8 w-8) — anything
  // bigger leaves a gap around the inner avatar and clips its corners. We
  // also intentionally don't add `rounded-full overflow-hidden` here: that
  // would force image avatars into circles, hiding the rounded-square shape
  // ActorAvatar actually uses for "md". The check overlay matches that
  // `rounded-[8px]` so rest↔selected is a clean color swap, not a shape
  // morph. Shadcn's AvatarFallback is `rounded-full` which makes initials
  // read as a circle inside the outer rounded square; we accept the small
  // visual difference between fallback (circle) and image (rounded square)
  // because that's the existing app-wide behavior, not something this
  // component should paper over.
  return (
    <div
      data-batch-control
      data-state={selected ? "checked" : "unchecked"}
      className="message-avatar relative h-8 w-8 shrink-0 select-none"
    >
      <div aria-hidden={selected} className={cn("absolute inset-0", selected ? "hidden" : "block group-hover:hidden")}>
        <ActorAvatar
          actorId={actorId ?? null}
          actorType={actorType ?? null}
          workspaceId={workspaceId}
          size="md"
          alt={alt}
          showStatus={false}
        />
      </div>
      <div
        aria-hidden={!selected}
        className={cn(
          "absolute inset-0 place-content-center rounded-[8px] transition-colors duration-150",
          selected
            ? "grid bg-primary text-primary-foreground shadow-sm"
            : "hidden group-hover:grid border-2 border-primary bg-primary/5 text-primary"
        )}
      >
        <Check className="h-4 w-4" strokeWidth={3} />
      </div>
    </div>
  )
}

/** Render the batch-mode replacement for the leading slot, or the slot itself. */
function renderBatchLeading(
  batchEnabled: boolean,
  isContinuation: boolean,
  args: {
    selected: boolean
    actorId: string | null | undefined
    actorType?: StreamEvent["actorType"]
    workspaceId: string
    alt: string
    fallback: ReactNode
  }
): ReactNode {
  if (!batchEnabled) return args.fallback
  if (isContinuation) return <BatchSelectionDot selected={args.selected} />
  return (
    <BatchSelectionAvatar
      selected={args.selected}
      actorId={args.actorId}
      actorType={args.actorType}
      workspaceId={args.workspaceId}
      alt={args.alt}
    />
  )
}

/**
 * Selection dot for continuations — the "twist" on Gmail's avatar-as-toggle.
 *
 * Author-grouped continuations don't render an avatar (the head row carries
 * it), so there's nothing to morph into a checkmark. We instead render a
 * compact 14px outline circle inside the same `h-5 w-8` gutter that normally
 * holds the on-hover HH:MM micro-time. Same column width, same vertical
 * alignment, no row height change. Outline → primary on group-hover, filled
 * on selection. Sits flush right inside the gutter so it lines up vertically
 * with the head row's avatar above it, giving the column a consistent
 * "selection rail" while batch mode is active.
 */
function BatchSelectionDot({ selected }: { selected: boolean }) {
  return (
    <div
      data-batch-control
      data-state={selected ? "checked" : "unchecked"}
      className="message-avatar-spacer flex h-5 w-8 shrink-0 select-none items-center justify-end pr-1.5"
    >
      <span
        aria-hidden={!selected}
        className={cn(
          "grid h-3.5 w-3.5 place-content-center rounded-full border transition-all duration-150",
          selected
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/30 bg-transparent group-hover:border-primary/60 group-hover:bg-primary/10"
        )}
      >
        {selected && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
      </span>
    </div>
  )
}

/**
 * The author's current status emoji, shown in the message header beside the
 * timestamp with a tooltip carrying the status text and (when finite) when it
 * clears. Only users have statuses; renders nothing otherwise. Lives in the
 * header rather than as an avatar badge so it reads at the name/time altitude
 * and never crowds the avatar. Only mounts on head rows (continuations drop the
 * header), so it doesn't add a lookup to every grouped row.
 */
const MessageAuthorStatus = memo(function MessageAuthorStatus({
  actorId,
  actorType,
  workspaceId,
}: {
  actorId: string | null
  actorType: StreamEvent["actorType"]
  workspaceId: string
}) {
  const { getActorAvatar } = useActors(workspaceId)
  // Match the rest of this component, which treats a null/undefined actorType as
  // a user (`event.actorType ?? "user"`), so legacy rows still show status.
  const resolvedActorType = actorType ?? "user"
  const status = resolvedActorType === "user" && actorId ? getActorAvatar(actorId, resolvedActorType).status : undefined
  useRerenderAt(status?.expiresAt)
  if (!status?.emoji) return null
  const clears = formatStatusClearLabel(status.expiresAt)
  const glyph = (
    <span
      className="text-sm leading-none cursor-default"
      aria-label={status.text ? `Status: ${status.text}` : "Status"}
    >
      <WorkspaceEmoji workspaceId={workspaceId} emoji={status.emoji} />
    </span>
  )
  if (!status.text && !clears) return glyph
  return (
    <LazyTooltip trigger={glyph}>
      <TooltipContent>
        {status.text && <div>{status.text}</div>}
        {clears && <div className="text-muted-foreground">{clears}</div>}
      </TooltipContent>
    </LazyTooltip>
  )
})

const pickEncryption = (row: CachedStream) => ({ e2eEnabled: row.e2eEnabled === true })

function MessageLayout({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  statusIndicator,
  actions,
  hoverActions,
  footer,
  children,
  attachmentRefs,
  sources,
  containerClassName,
  isHighlighted,
  isNew,
  isEditing,
  isGroupContinuation,
  isFirstMessage,
  modelBadgeId,
  containerRef,
  deferSecondaryHydration,
  touchHandlers,
  swipeActive,
  swipeLocked,
  swipeArm,
  swipePulled,
  swipeCanPullDown,
  batch,
  onCollapsibleChange,
}: MessageLayoutProps) {
  const theme = actorRowTheme(event.actorType)
  const hasInteractiveName = (event.actorType === "user" || event.actorType === "bot") && event.actorId != null
  const { openUserProfile, openBotProfile } = useUserProfile()
  const { formatTime, formatFull } = useFormattedDate()

  // Edit mode needs the full content column (author row + status indicator) so the
  // edit form's buttons have somewhere coherent to sit. Force head layout even
  // when the grouping pass marked this row as a continuation.
  const renderAsContinuation = isGroupContinuation && !isEditing

  // Make a whole-message native copy lossless: scope the listener to the
  // rendered markdown body only. A `select-all + Ctrl+C` over the markdown
  // text writes `contentMarkdown` instead of the rendered text (which has
  // stripped the structural quote:/shared-message:/attachment: URLs the
  // composer needs to reconstruct nodes on paste). Selections that escape
  // the markdown (into the attachment list, link previews, or another
  // message) fall through to the browser default — partial copies still
  // behave normally and the AttachmentList isn't part of `contentMarkdown`
  // anyway.
  const copyRef = useMessageMarkdownCopy(payload.contentMarkdown)
  const contentJson = useMemo(
    () => payload.contentJson ?? parseMarkdown(payload.contentMarkdown),
    [payload.contentJson, payload.contentMarkdown]
  )
  const encryption = useStreamFromStore(workspaceId, streamId, pickEncryption)
  const messageCollapse = useMessageCollapseSettings()
  const jumboEmoji = useJumboEmoji(payload.contentMarkdown)
  const runFold = useRunFoldBody(payload.messageId)
  const galleryHost = useAttachmentGalleryHost()
  const messageBody = children ?? (
    <LinkPreviewProvider siteIcons={encryption !== undefined && !encryption.e2eEnabled}>
      <AttachmentProvider
        workspaceId={workspaceId}
        attachments={payload.attachments ?? NO_ATTACHMENTS}
        contentMarkdown={payload.contentMarkdown}
      >
        <MarkdownBlockProvider messageId={payload.messageId}>
          <CollapsibleBody
            kind="message"
            content={payload.contentMarkdown}
            collapseAtHeight={messageCollapse.collapseAtHeight}
            collapseToHeight={messageCollapse.collapseToHeight}
            defaultCollapsed={messageCollapse.enabled}
            group={runFold.group}
            onHeight={runFold.onHeight}
            onCollapsibleChange={onCollapsibleChange}
            trailing={
              <>
                <MessageLinkPreviews
                  messageId={payload.messageId}
                  workspaceId={workspaceId}
                  previews={payload.linkPreviews}
                  hydrateFromApi={!deferSecondaryHydration}
                  renderBeforePreviews={(imageItems) => (
                    <>
                      {attachmentRefs && attachmentRefs.length > 0 ? (
                        // E2E attachments: the server rows are opaque placeholders (no
                        // thumbnails/metadata), so render from the decrypted refs — fetch the
                        // ciphertext and decrypt on view — instead of the normal list.
                        <E2eAttachmentList
                          workspaceId={workspaceId}
                          refs={attachmentRefs}
                          attachments={payload.attachments}
                        />
                      ) : (
                        ((payload.attachments?.length ?? 0) > 0 || imageItems.length > 0) && (
                          <AttachmentList
                            attachments={payload.attachments ?? NO_ATTACHMENTS}
                            workspaceId={workspaceId}
                            additionalGalleryItems={imageItems}
                            deferHydration={deferSecondaryHydration}
                            galleryHost={galleryHost}
                          />
                        )
                      )}
                      {sources && sources.length > 0 && <MessageSourceList sources={sources} />}
                      {isFirstMessage && <MessageContextBadge workspaceId={workspaceId} streamId={streamId} />}
                    </>
                  )}
                />
                <MemoPreviewList contentJson={contentJson} memoEmbeds={payload.memoEmbeds} />
                <GiphyPreviewList contentJson={contentJson} />
              </>
            }
          >
            <div ref={copyRef}>
              <MarkdownContent
                content={payload.contentMarkdown}
                className={jumboEmoji ? "text-[2rem] leading-tight" : "text-sm leading-relaxed"}
              />
            </div>
          </CollapsibleBody>
        </MarkdownBlockProvider>
      </AttachmentProvider>
    </LinkPreviewProvider>
  )

  const sentAt = new Date(event.createdAt)
  const gutterLabel = formatTime(sentAt)
  const gutterTitle = formatFull(sentAt)

  // Everything that differs between head and continuation layouts is derived
  // upfront in a single place: the leading column (avatar vs gutter time),
  // the header row (full author/status/actions row vs nothing), the vertical
  // padding, and the row-level a11y attributes. The JSX body below consumes
  // these named locals so there's no scattered `renderAsContinuation ? : `
  // checks to keep in sync when either shape changes.
  const leadingSlot: ReactNode = renderAsContinuation ? (
    <div
      className={cn(
        "message-avatar-spacer flex h-5 w-8 shrink-0 items-start justify-end pr-1",
        "font-mono text-[10px] tabular-nums leading-5 text-muted-foreground/0 group-hover:text-muted-foreground/60 transition-colors"
      )}
      aria-label={`sent at ${gutterLabel}`}
      title={gutterTitle}
    >
      {gutterLabel}
    </div>
  ) : (
    <ActorAvatar
      actorId={event.actorId}
      actorType={event.actorType}
      workspaceId={workspaceId}
      size="md"
      alt={actorName}
      className="message-avatar"
      // Status shows in the header next to the timestamp, not as an avatar badge.
      showStatus={false}
    />
  )

  const headerRow: ReactNode = renderAsContinuation ? null : (
    <div className="flex items-baseline gap-2 mb-0.5">
      {hasInteractiveName ? (
        <button
          type="button"
          onClick={() => (event.actorType === "bot" ? openBotProfile(event.actorId!) : openUserProfile(event.actorId!))}
          className={cn("font-semibold text-sm hover:underline text-left", theme.nameClassName)}
        >
          <EmojiText>{actorName}</EmojiText>
        </button>
      ) : (
        <span className={cn("font-semibold text-sm", theme.nameClassName)}>
          <EmojiText>{actorName}</EmojiText>
        </span>
      )}
      {theme.badge}
      {modelBadgeId && <ModelBadge modelId={modelBadgeId} />}
      {event.actorType !== "bot" && payload.sentVia && isSentViaApi(payload.sentVia) && (
        <LazyTooltip
          trigger={<span className="text-[10px] text-muted-foreground/70 font-medium cursor-default">via API</span>}
        >
          <TooltipContent>Sent on behalf of this user by an API key</TooltipContent>
        </LazyTooltip>
      )}
      {statusIndicator}
      <MessageAuthorStatus actorId={event.actorId} actorType={event.actorType} workspaceId={workspaceId} />
      {actions}
    </div>
  )

  // Row-level a11y + data attributes. Continuations collapse the visible
  // author row, so surface the author for screen readers via the row's
  // accessible name; heads already have a visible author label.
  const rowAriaLabel = renderAsContinuation ? `Message from ${actorName}` : undefined
  const rowDataGroupContinuation = renderAsContinuation ? "true" : undefined
  const rowVerticalPadding = renderAsContinuation ? MESSAGE_ROW_CONTINUATION_PADDING : MESSAGE_ROW_HEAD_PADDING
  const isSelected = batch?.selectedMessageIds.has(payload.messageId) ?? false
  const isInvalidTarget = batch?.invalidTargetIds.has(payload.messageId) ?? false
  const isHoveredTarget = batch?.hoveredTargetId === payload.messageId
  const batchEnabled = batch?.enabled ?? false

  const handleBatchToggle = useCallback(
    (event: React.MouseEvent | React.KeyboardEvent) => {
      if (!batchEnabled) return
      event.preventDefault()
      event.stopPropagation()
      batch?.onToggleMessage(payload.messageId)
    },
    [batch, batchEnabled, payload.messageId]
  )

  const handleBatchKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!batchEnabled) return
      if (event.key === "Enter" || event.key === " ") {
        handleBatchToggle(event)
      }
    },
    [batchEnabled, handleBatchToggle]
  )

  return (
    <div
      ref={containerRef}
      data-author-name={actorName}
      data-message-id={payload.messageId}
      data-batch-invalid-target={isInvalidTarget ? "true" : undefined}
      data-author-id={event.actorId ?? ""}
      data-actor-type={event.actorType ?? "user"}
      data-group-continuation={rowDataGroupContinuation}
      // `overflow-hidden` contains the mobile swipe-to-quote translate so the
      // message doesn't bleed out of its bounds. On desktop swipe is disabled
      // and the hover toolbar floats above the row's content, mostly outside
      // the row's own box — clipping there would hide it. `sm:overflow-visible`
      // releases the clip at the desktop breakpoint.
      className={cn("relative overflow-hidden sm:overflow-visible", swipePulled && "z-10", containerClassName)}
      // The L's downward leg moves the whole row (clip box included) so the
      // pulled message rides over the next one rather than out of its own clip.
      data-swipe-follow
      style={swipePulled ? { transform: "translateY(var(--swipe-y))" } : undefined}
      aria-label={rowAriaLabel}
      // Batch mode turns the whole row into a toggle. Keyboard users get
      // role="button" + tabIndex so they can Tab to messages, and Enter/Space
      // fire the same handler the click path uses. aria-pressed mirrors the
      // selection state so SR users hear "pressed" / "not pressed".
      role={batchEnabled ? "button" : undefined}
      tabIndex={batchEnabled ? 0 : undefined}
      aria-pressed={batchEnabled ? isSelected : undefined}
      onKeyDown={batchEnabled ? handleBatchKeyDown : undefined}
      {...touchHandlers}
      onClick={batchEnabled ? handleBatchToggle : undefined}
    >
      {/* Swipe reveal (behind the message): quote, or the aside once the L's
          downward leg arms it. */}
      {swipeActive && (
        <SwipeReveal locked={!!swipeLocked} arm={swipeArm ?? "primary"} canPullDown={!!swipeCanPullDown} />
      )}
      <div
        className={cn(
          // Opaque background so swipe-to-quote icon shows behind the message.
          // `transition-[background-color]` (NOT transform — the swipe drives
          // transform via inline style and a transition would lag the drag).
          "message-item group reveal-host relative flex gap-3 px-timeline-gutter bg-background transition-[background-color]",
          rowVerticalPadding,
          // Per-actor accent (gradient + inset stripe) — see ACTOR_ROW_THEME.
          theme.rowAccent,
          // Slack-style per-message hover wash — `.message-hover-wash` is gated
          // to mouse input in index.css (no sticky hover on touch); a
          // background-COLOR change, so it composes UNDER the actor accent's
          // gradient + inset stripe (persona/bot accent survives the hover).
          // Suppressed in batch mode, where the selection tint owns the bg.
          !batchEnabled && "message-hover-wash",
          // Edit mode: pseudo-element background so no layout shift — applied
          // only when the row doesn't already have an actor-accent gradient to
          // avoid stacking two backgrounds.
          isEditing &&
            !theme.rowAccent &&
            "before:content-[''] before:absolute before:-top-4 before:-bottom-4 before:left-0 before:right-0 before:bg-primary/[0.04] before:-z-10",
          isHighlighted && "animate-highlight-flash",
          isNew && !isHighlighted && "animate-new-message-fade",
          batchEnabled && "cursor-pointer select-none",
          // `touch-none` only for the drag-to-target gesture (move-to-thread);
          // split mode is tap-only and must leave native touch scrolling intact.
          batchEnabled && batch?.dragSelect && "touch-none",
          batchEnabled && isSelected && "bg-primary/[0.07] ring-1 ring-primary/45 ring-inset",
          batchEnabled && isInvalidTarget && "opacity-40 grayscale",
          batchEnabled && isHoveredTarget && "ring-2 ring-primary/60 ring-inset"
        )}
        data-swipe-follow
        style={swipeActive ? { transform: "translateX(var(--swipe-x))" } : undefined}
      >
        {renderBatchLeading(batchEnabled, !!renderAsContinuation, {
          selected: isSelected,
          actorId: event.actorId,
          actorType: event.actorType,
          workspaceId,
          alt: actorName,
          fallback: leadingSlot,
        })}
        <div
          // `inert` removes descendants from the tab order and from
          // pointer/click handling — `pointer-events-none` alone leaves
          // nested links/buttons keyboard-focusable, so a Tab in batch mode
          // would land inside the row instead of treating it as a single
          // selection target. Reactions and thread cards still render at
          // full size so row height stays stable.
          inert={batchEnabled || undefined}
          className={cn("message-content flex-1 min-w-0", batchEnabled && "pointer-events-none")}
        >
          {headerRow}
          {messageBody}
          {footer}
        </div>
        {hoverActions && (
          <div
            className={cn(
              messageRowToolbarClassName(renderAsContinuation),
              isEditing && "!opacity-0 !pointer-events-none"
            )}
          >
            <div className="flex items-center gap-0.5 rounded-md border border-border/60 bg-popover/95 px-1 py-1 shadow-md backdrop-blur-sm">
              {hoverActions}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

interface MessageEventInnerProps {
  event: StreamEvent
  payload: MessagePayload
  workspaceId: string
  streamId: string
  actorName: string
  isThreadParent?: boolean
  isHighlighted?: boolean
  isNew?: boolean
  hideSessionCards?: boolean
  deferSecondaryHydration?: boolean
  /**
   * See MessageEventProps.groupContinuation. Honored by SentMessageEvent and
   * PendingMessageEvent so the optimistic → confirmed transition on send
   * doesn't flip a mid-run message from head to continuation. Ignored by
   * FailedMessageEvent (keeps the "Failed to send" status + Retry/Edit/Delete
   * inline actions visible) and EditingMessageEvent (the edit form needs the
   * full content column).
   */
  groupContinuation?: boolean
  /** True when this is the first message in the stream — drives the context-bag attachment badge. */
  isFirstMessage?: boolean
  /** Topic-revival annotation for the on-message provenance chip (channel/DM only). */
  revival?: ConversationRevival
  /**
   * The model this message was authored on, when it differs from the persona's
   * own — a subagent turn. Renders the header chip; absent on every ordinary
   * message. The window test lives in `EventItem`, which holds the run's card.
   */
  modelBadgeId?: string
  /** Decrypted E2E attachment refs, threaded to the body's `<E2eAttachmentList>`. */
  attachmentRefs?: AttachmentRef[]
  /** Decrypted E2E citation sources, threaded to the body's `<MessageSourceList>` (E2EE-9). */
  sources?: SealedSourceItem[]
  /** True when the message lives in an E2E stream — hides the Edit affordance (E2EE-1). */
  e2eEnabled?: boolean
  /**
   * Decrypted markdown for an unlocked E2E message — set only when actually
   * decrypted (not locked). Powers "share decrypts to public": the share modal
   * uses it to post the plaintext instead of a sealed pointer recipients can't open.
   */
  e2eDecryptedMarkdown?: string
  batch?: BatchTimelineState
}

const QuoteReplyButton = memo(function QuoteReplyButton({ onQuoteReply }: { onQuoteReply: () => void }) {
  return (
    <LazyTooltip
      trigger={
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground shrink-0 hover:text-foreground"
          aria-label="Quote reply"
          onClick={onQuoteReply}
        >
          <Quote className="h-3.5 w-3.5" />
        </Button>
      }
    >
      <TooltipContent>Quote reply</TooltipContent>
    </LazyTooltip>
  )
})

/**
 * The link alone reads the panel value, which changes with every layout change:
 * the tooltip and button around it keep their props, so a pane drop re-renders
 * one link per row, not the row's whole affordance.
 */
const ReplyInThreadLink = memo(function ReplyInThreadLink({
  panelId,
  ...props
}: { panelId: string } & Omit<ComponentProps<typeof Link>, "to">) {
  const { getPanelUrl } = usePanel()
  return <Link to={getPanelUrl(panelId)} {...props} />
})

const ReplyInThreadButton = memo(function ReplyInThreadButton({
  panelId,
  disabled,
}: {
  panelId: string
  disabled: boolean
}) {
  return (
    <LazyTooltip
      trigger={
        disabled ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground shrink-0"
            aria-label="Reply in thread"
            disabled
          >
            <MessageSquareReply className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground shrink-0 hover:text-foreground"
          >
            <ReplyInThreadLink panelId={panelId} aria-label="Reply in thread">
              <MessageSquareReply className="h-3.5 w-3.5" />
            </ReplyInThreadLink>
          </Button>
        )
      }
    >
      <TooltipContent>Reply in thread</TooltipContent>
    </LazyTooltip>
  )
})

function pickRowStreamFields(row: CachedStream) {
  return {
    type: row.type,
    parentStreamId: row.parentStreamId,
    rootStreamId: row.rootStreamId,
    archivedAt: row.archivedAt,
    originWorkspaceId: row.originWorkspaceId,
  }
}

function pickShareTarget(row: CachedStream) {
  return { id: row.id, type: row.type, displayName: row.displayName, slug: row.slug }
}

/**
 * Produce a user-facing label for the share-to-parent / share-to-root menu
 * entry based on the target stream's type. Channels read naturally as
 * "#slug"; DMs and scratchpads get a generic label to avoid awkward
 * display-name phrasing ("Share to Untitled scratchpad" etc.) in slice 1.
 * Thread parents (only reachable from a nested thread) include the display
 * name so the user can tell the root + parent entries apart in the menu.
 */
function buildShareToStreamLabel(target: { type: string; displayName: string | null; slug: string | null }): string {
  if (target.type === "channel") {
    const tag = getStreamName(target) ?? "channel"
    return `Share to ${tag}`
  }
  if (target.type === "dm") return "Share to DM"
  if (target.type === "scratchpad") return "Share to scratchpad"
  // Thread parent — only reachable from a nested thread. Use the display name
  // when available so the user can tell the two entries apart in the menu.
  if (target.type === "thread") {
    const name = getStreamName(target) ?? "thread"
    return `Share to thread (${name})`
  }
  return "Share to parent"
}

function SentMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  isThreadParent: isThreadParentProp,
  isHighlighted,
  isNew,
  hideSessionCards,
  deferSecondaryHydration,
  groupContinuation,
  isFirstMessage,
  revival,
  modelBadgeId,
  attachmentRefs,
  sources,
  e2eEnabled,
  e2eDecryptedMarkdown,
  batch,
}: MessageEventInnerProps) {
  const panelId = usePanelId()
  const latestPanel = useLatestPanel()
  const latestRoute = useLatestRoute()
  const currentUserId = useWorkspaceUserId(workspaceId)
  const latestTrace = useLatestTrace()
  const quoteReplyCtx = useQuoteReply()
  const currentStream = useStreamFromStore(workspaceId, streamId, pickRowStreamFields)
  // A shared channel's copy takes reactions, edits and deletes through the host, but no threads, moves or conversations.
  const sharedCopy = !!currentStream?.originWorkspaceId
  const parentStream = useStreamFromStore(workspaceId, currentStream?.parentStreamId ?? undefined, pickShareTarget)
  const rootStream = useStreamFromStore(workspaceId, currentStream?.rootStreamId ?? undefined, pickShareTarget)
  // Gate the read-state actions by where this row sits relative to the read
  // pointer: "Mark as read" only on unread rows, "Mark as unread" only on read
  // rows. Ungated (no resolved frontier) shows both.
  const rowRead = useRowReadState(event.sequence, payload.messageId)
  // For one-level threads, parent === root, so we only show the root entry to
  // avoid two identical menu items. For nested threads (parent is itself a
  // thread), we show both: root for the most useful target (the channel/dm/
  // scratchpad), parent for the intermediate thread when that's what the
  // user actually wants.
  const showParentEntry = parentStream && rootStream && parentStream.id !== rootStream.id
  const replyCount = payload.replyCount ?? 0
  const threadId = payload.threadId
  const containerRef = useRef<HTMLDivElement>(null)

  const [isEditing, setIsEditing] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  // What the share picker is about to hand off: the pin, plus the body the
  // picker previews so a selection that couldn't be mapped shows the whole
  // message it actually falls back to.
  const [shareRequest, setShareRequest] = useState<{
    version: number | null
    range: ContentRange | null
    previewMarkdown: string
  } | null>(null)
  const [moveDetailsOpen, setMoveDetailsOpen] = useState(false)
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  // Hydrate the destination tombstone on demand for the per-message
  // "Show move details" action. Reactive — populates as soon as the row
  // lands in IDB (live socket apply or bootstrap).
  const movedTombstoneEvent = useMovedTombstone(workspaceId, payload.movedFrom?.moveTombstoneId)

  const isMobile = useIsMobileOrCoarse()
  // Gestures (long-press → action drawer, swipe → quote) are enabled whenever
  // touch is AVAILABLE, not just when it's the primary pointer — a mouse never
  // fires touch events, so this strands no one and covers hybrid devices.
  const touchCapable = useTouchCapable()
  // Inline-vs-drawer edit and post-edit focus follow the input in active use.
  const isTouchInput = useInputMode() === "touch"
  const [drawerOpen, setDrawerOpen] = useState(false)
  // Latch the edit surface (inline vs drawer) at edit start: input mode is live,
  // so reading it during an edit would unmount/remount the form and drop unsaved
  // text if the user switched input mid-edit.
  const [editingSurfaceTouch, setEditingSurfaceTouch] = useState(false)
  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const longPress = useLongPress({
    onLongPress: openDrawer,
    enabled: touchCapable && !isEditing && !batch?.enabled,
    deferToNativeLinks: true,
  })

  // Publish this row's body for the floating selection toolbar, which resolves a
  // quote's range against it (see `reference-source-store`).
  const referenceSource = useMemo(
    () =>
      payload.contentJson
        ? {
            contentJson: payload.contentJson,
            revision: payload.revision ?? null,
            contentMarkdown: payload.contentMarkdown,
          }
        : null,
    [payload.contentJson, payload.revision, payload.contentMarkdown]
  )
  useEffect(() => {
    if (!referenceSource) return
    return registerReferenceSource(payload.messageId, referenceSource)
  }, [payload.messageId, referenceSource])

  // Touch: swipe left to quote reply
  const handleSwipeQuote = useCallback(() => {
    const snippet = payload.contentMarkdown.trim()
    if (!snippet) return
    quoteReplyCtx?.triggerQuoteReply({
      messageId: payload.messageId,
      streamId,
      authorName: actorName,
      authorId: event.actorId ?? "",
      actorType: event.actorType ?? "user",
      snippet,
      version: payload.revision ?? null,
      range: null,
    })
  }, [
    quoteReplyCtx,
    payload.messageId,
    payload.contentMarkdown,
    payload.revision,
    streamId,
    actorName,
    event.actorId,
    event.actorType,
  ])

  const startEditing = useCallback(() => {
    setEditingSurfaceTouch(isTouchInput)
    setIsEditing(true)
  }, [isTouchInput])

  // Restore focus to the zone's editor after exiting inline edit mode.
  // On touch the body-level inline-edit presence attribute hides the stream
  // composer, so there is no extra flag to reset here.
  const stopEditing = useCallback(() => {
    const zone = containerRef.current?.closest<HTMLElement>("[data-editor-zone]") ?? null
    const wasTouchSurface = editingSurfaceTouch
    setIsEditing(false)
    setEditingSurfaceTouch(false)
    if (wasTouchSurface) return
    requestAnimationFrame(() => focusVisibleZoneEditor(zone))
  }, [editingSurfaceTouch])

  // Register this message's edit handler with the context so the composer's ArrowUp trigger
  // can imperatively open edit mode and scroll into view. Unregistered on unmount.
  const { registerMessage } = useEditLastMessage() ?? {}
  useEffect(() => {
    if (!registerMessage) return
    return registerMessage(payload.messageId, () => {
      containerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      startEditing()
    })
  }, [payload.messageId, registerMessage, startEditing])

  // Shared thread affordance wiring, keyed on this message's canonical id.
  const { effectiveThreadId, draftPanelId, replyPanelId } = useThreadAnchor(workspaceId, streamId, payload.messageId, {
    threadId,
  })
  // The viewer's unsent reply in this thread — indicated on the slot whether or
  // not the thread stream exists yet (the draft is keyed on the anchor until
  // promotion re-scopes it onto the thread).
  const threadDraft = useThreadDraft(workspaceId, payload.messageId, effectiveThreadId)

  // Thread card shown below the message body when a thread exists with replies.
  // Users without a thread start one via the hover toolbar or context menu —
  // the old always-visible "Reply in thread" footer link has been removed.
  // Unified thread-slot: owns the gold left-line across pill → card so the
  // transition reads as a single thread extending downward, with a CSS
  // grow-in on first appearance and a grid-rows extension when the card
  // takes over. Suppressed when this message IS the thread parent (avoids
  // recursion on the thread panel's top-pinned parent).
  const hostArchived = useHostArchived()
  const threadSlot = !isThreadParentProp ? (
    <ThreadSlot
      anchorId={payload.messageId}
      streamId={streamId}
      hideSessionCards={hideSessionCards}
      replyCount={replyCount}
      threadId={effectiveThreadId}
      summary={payload.threadSummary}
      workspaceId={workspaceId}
      draft={threadDraft}
      draftPanelId={draftPanelId}
      hostArchived={hostArchived}
    />
  ) : null

  const { toggleByEmoji } = useMessageReactions(workspaceId, payload.messageId)
  const handleAddReaction = useCallback(
    (emoji: string) => toggleByEmoji(emoji, payload.reactions ?? {}, currentUserId),
    [toggleByEmoji, payload.reactions, currentUserId]
  )

  const activeReactionShortcodes = useMemo(() => {
    if (!currentUserId || !payload.reactions) return new Set<string>()
    const active = new Set<string>()
    for (const [shortcode, userIds] of Object.entries(payload.reactions)) {
      if (userIds.includes(currentUserId)) {
        active.add(stripShortcodeColons(shortcode))
      }
    }
    return active
  }, [currentUserId, payload.reactions])

  const allReactionShortcodes = useMemo(() => reactionShortcodes(payload.reactions), [payload.reactions])

  const { deleteMessage, isDeleting } = useDeleteMessage(workspaceId)
  const handleDelete = async () => {
    await deleteMessage(payload.messageId)
    setDeleteDialogOpen(false)
  }

  const savedForMessage = useSavedForMessage(workspaceId, payload.messageId)
  const { mutate: saveMessage, isPending: isSavePending } = useSaveMessage(workspaceId)
  const { mutate: unsaveMessage, isPending: isUnsavePending } = useDeleteSaved(workspaceId)
  const isSaved = !!savedForMessage && savedForMessage.status === "saved"
  const [reminderSheetOpen, setReminderSheetOpen] = useState(false)

  const handleToggleSave = useCallback(() => {
    // Mirror the desktop hover-button: swallow double-taps while a mutation is
    // in flight and surface a toast on every outcome so the mobile drawer
    // gives the same feedback as the desktop bookmark button.
    if (isSavePending || isUnsavePending) return
    if (!savedForMessage) {
      saveMessage(
        { messageId: payload.messageId },
        {
          onError: () => toast.error("Could not save message"),
        }
      )
      return
    }
    if (savedForMessage.status !== "saved") {
      saveMessage(
        { messageId: payload.messageId },
        {
          onError: () => toast.error("Could not restore saved item"),
        }
      )
      return
    }
    unsaveMessage(savedForMessage.id, {
      onError: () => toast.error("Could not remove saved item"),
    })
  }, [savedForMessage, isSavePending, isUnsavePending, saveMessage, unsaveMessage, payload.messageId])

  const handleRequestReminder = useCallback(() => setReminderSheetOpen(true), [])

  // Conversation-overlay correction via the action menu/drawer. The row
  // context is non-null only while the overlay decorates this row, so the
  // "Move to conversation…" entry tracks overlay visibility exactly.
  const conversationOverlayRow = useConversationOverlayRow()
  const [conversationPickerOpen, setConversationPickerOpen] = useState(false)
  const handleRequestConversationPicker = useCallback(() => setConversationPickerOpen(true), [])

  // The message's primary conversation, when the stream's membership is loaded
  // (channels/DMs). Drives the "Show in conversation" action — the mirror of
  // the board/panel's "View in channel". Null when no conversation is known.
  const messageConversationId = useMessageConversationId(payload.messageId)
  const handleShowInConversation = useCallback(
    () => messageConversationId && latestPanel().openPanel(createConversationPanelId(messageConversationId)),
    [messageConversationId, latestPanel]
  )

  // "Reply in conversation" — arm the stream composer to file its next send
  // into this message's conversation (Mechanism C). Same membership gate as
  // "Show in conversation"; also needs a composer registered via the context.
  const conversationReplyCtx = useConversationReply()
  const handleReplyInConversation = useCallback(() => {
    if (messageConversationId) {
      conversationReplyCtx?.triggerReplyInConversation({ conversationId: messageConversationId })
    }
  }, [messageConversationId, conversationReplyCtx])

  // An aside anchors to this message in its host stream; the host must be a
  // type an aside can sit in (the server enforces the same list), and never
  // an E2E stream — there is no plaintext to snapshot. Fire-and-forget: the
  // hook toasts on failure.
  const openAside = useOpenAside(workspaceId)
  // Archived hosts (directly or through any ancestor) cannot open one — the
  // aside would inherit the archive and the create path refuses it.
  const canOpenAside = isAsideHostType(currentStream?.type ?? "") && !e2eEnabled && !hostArchived
  const handleOpenAside = useCallback(() => {
    void openAside({ kind: "stream", hostStreamId: streamId, anchorId: payload.messageId }).catch(() => {
      /* toast already surfaced inside the hook */
    })
  }, [openAside, streamId, payload.messageId])
  // Touch: swipe left to quote; keep the finger down and drag it down (the L)
  // to open an aside on this message instead.
  const swipe = useSwipeAction({
    onSwipe: handleSwipeQuote,
    onSwipeDown: canOpenAside ? handleOpenAside : undefined,
    enabled: touchCapable && !isEditing && !!quoteReplyCtx && !batch?.enabled,
  })

  // "Insert into draft": carry an agent's message from an aside into the
  // composer as an attributed block. Only agent-authored rows, only inside an
  // aside — this is the one path agent text takes out of a thinking stream,
  // and it always carries its attribution (INV-64 ids, never the slug).
  const agentBlockCtx = useAgentBlock()
  const agentAuthor =
    (event.actorType === "persona" || event.actorType === "bot") && event.actorId ? event.actorId : null
  const canInsertAgentBlock =
    !!agentBlockCtx && !!agentAuthor && currentStream?.type === StreamTypes.ASIDE && !e2eEnabled
  const handleInsertAgentBlock = useCallback(() => {
    if (!agentBlockCtx || !agentAuthor) return
    // The stored doc when the payload carries it (INV-58); markdown is the
    // wire fallback for rows hydrated without one.
    const content = payload.contentJson?.content ?? parseMarkdown(payload.contentMarkdown).content ?? []
    agentBlockCtx.insertAgentBlock({ authorId: agentAuthor, authorName: actorName ?? agentAuthor, content })
  }, [agentBlockCtx, agentAuthor, actorName, payload.contentJson, payload.contentMarkdown])

  // An optimistic row is stored under its client id as both event id and
  // messageId until the server echo swaps the real ids in (the send queue
  // clears its pending status as soon as the POST succeeds, before that swap).
  // A thread drafted against the client id would anchor on an id the server
  // never knows, so the reply action waits for the echo.
  const awaitingServerId = payload.messageId === event.id

  const handleQuoteReply = useMemo(
    () =>
      quoteReplyCtx
        ? () =>
            quoteReplyCtx.triggerQuoteReply({
              messageId: payload.messageId,
              streamId,
              authorName: actorName,
              authorId: event.actorId ?? "",
              actorType: event.actorType ?? "user",
              snippet: payload.contentMarkdown,
              version: payload.revision ?? null,
              range: null,
            })
        : undefined,
    [
      quoteReplyCtx,
      payload.messageId,
      streamId,
      actorName,
      event.actorId,
      event.actorType,
      payload.contentMarkdown,
      payload.revision,
    ]
  )

  const { onCollapsibleChange: handleCollapsibleChange, isCollapsible: isLongMessage } = useCollapsibleProbe()

  // Shared action context for both desktop dropdown and mobile drawer
  const traceSessionId = isAgentTraceActor(event.actorType) ? payload.sessionId : undefined
  const actionContext = useMemo(
    () => ({
      contentMarkdown: payload.contentMarkdown,
      actorType: event.actorType,
      sessionId: payload.sessionId,
      isThreadParent: panelId === threadId || isThreadParentProp,
      awaitingServerId,
      sharedCopy,
      getReplyUrl: () => latestPanel().getPanelUrl(replyPanelId),
      getTraceUrl: traceSessionId ? () => latestTrace().getTraceUrl(traceSessionId, payload.messageId) : undefined,
      messageId: payload.messageId,
      workspaceId,
      streamId,
      authorId: event.actorId ?? undefined,
      currentUserId: currentUserId ?? undefined,
      editedAt: payload.editedAt,
      e2eEnabled,
      onEdit: startEditing,
      onDelete: () => setDeleteDialogOpen(true),
      // Deferred to next tick so the DropdownMenu/ActionDrawer fully unmounts
      // before the Dialog opens — Radix emits synthetic pointer events on menu
      // close that trigger the Dialog's "click outside" handler otherwise.
      onShowHistory: () => setTimeout(() => setHistoryOpen(true), 0),
      onReact: handleAddReaction,
      onOpenFullPicker: () => setMobilePickerOpen(true),
      reactions: payload.reactions,
      isSaved,
      onToggleSave: handleToggleSave,
      onLabelMessage: () => setLabelPickerOpen(true),
      onRequestReminder: handleRequestReminder,
      onOpenAside: canOpenAside ? handleOpenAside : undefined,
      onInsertAgentBlock: canInsertAgentBlock ? handleInsertAgentBlock : undefined,
      onQuoteReply: handleQuoteReply,
      onQuoteReplyWithSelection: quoteReplyCtx
        ? (selection: QuoteSelection) =>
            quoteReplyCtx.triggerQuoteReply({
              messageId: payload.messageId,
              streamId,
              authorName: actorName,
              authorId: event.actorId ?? "",
              actorType: event.actorType ?? "user",
              ...resolveQuoteSelection(
                {
                  contentJson: payload.contentJson,
                  revision: payload.revision,
                  contentMarkdown: payload.contentMarkdown,
                },
                selection
              ),
            })
        : undefined,
      onShareToRoot:
        rootStream && !sharedCopy
          ? () => {
              queueShareHandoff(workspaceId, rootStream.id, {
                messageId: payload.messageId,
                streamId,
                authorName: actorName,
                authorId: event.actorId ?? "",
                actorType: event.actorType ?? "user",
                version: payload.revision ?? null,
                range: null,
              })
              navigateAfterShareHandoff({
                workspaceId,
                targetStreamId: rootStream.id,
                ...latestRoute(),
                panel: latestPanel(),
              })
            }
          : undefined,
      shareToRootLabel: rootStream ? buildShareToStreamLabel(rootStream) : undefined,
      onShareToParent:
        showParentEntry && parentStream && !sharedCopy
          ? () => {
              queueShareHandoff(workspaceId, parentStream.id, {
                messageId: payload.messageId,
                streamId,
                authorName: actorName,
                authorId: event.actorId ?? "",
                actorType: event.actorType ?? "user",
                version: payload.revision ?? null,
                range: null,
              })
              navigateAfterShareHandoff({
                workspaceId,
                targetStreamId: parentStream.id,
                ...latestRoute(),
                panel: latestPanel(),
              })
            }
          : undefined,
      shareToParentLabel: showParentEntry && parentStream ? buildShareToStreamLabel(parentStream) : undefined,
      onShare: () =>
        setShareRequest({
          version: payload.revision ?? null,
          range: null,
          previewMarkdown: payload.contentMarkdown,
        }),
      // Sharing a sealed message decrypts the WHOLE body into the target as
      // plaintext, so a span of it has nothing to pin — the E2E row keeps the
      // full-message share and its confirmation.
      onShareWithSelection: e2eEnabled
        ? undefined
        : (selection: QuoteSelection) => {
            const pin = resolveShareSelection(
              {
                contentJson: payload.contentJson,
                revision: payload.revision,
                contentMarkdown: payload.contentMarkdown,
              },
              selection
            )
            setShareRequest({
              version: pin.version,
              range: pin.range,
              previewMarkdown: pin.previewMarkdown ?? payload.contentMarkdown,
            })
          },
      // Per-message entry into the batch-move flow. Hidden during batch
      // mode itself (the row's own checkbox handles that), on the thread
      // parent (moving the parent into its own thread is nonsensical),
      // and on archived streams to match the stream-header menu's gating.
      onMoveToThread:
        !batch?.enabled && !isThreadParentProp && !currentStream?.archivedAt && !sharedCopy
          ? () => dispatchStartBatchSelect(streamId, "moveToThread", payload.messageId)
          : undefined,
      // Multi-select entry into the conversation-split flow: reassign several
      // messages' conversation membership at once. Only meaningful with the
      // overlay on (it needs the conversation list to pick a target) and hidden
      // during batch mode itself.
      onSplitConversation:
        conversationOverlayRow && !batch?.enabled && !currentStream?.archivedAt && !sharedCopy
          ? () => dispatchStartBatchSelect(streamId, "splitConversation", payload.messageId)
          : undefined,
      // Destination-side discovery for moved messages. The drawer only
      // renders once the tombstone hydrates from IDB, so gate the menu
      // entry on the full lookup rather than just the id — keeps the
      // user from clicking into a no-op while bootstrap is still in
      // flight.
      onShowMoveDetails: movedTombstoneEvent ? () => setTimeout(() => setMoveDetailsOpen(true), 0) : undefined,
      onReassignConversation:
        conversationOverlayRow && !batch?.enabled && !sharedCopy ? handleRequestConversationPicker : undefined,
      onShowInConversation: messageConversationId ? handleShowInConversation : undefined,
      // Gated off E2E streams like Edit: the E2E create wire format carries no
      // conversation directive, so the send would silently drop the filing.
      onReplyInConversation:
        messageConversationId && conversationReplyCtx && !e2eEnabled ? handleReplyInConversation : undefined,
      onMarkReadUpToHere: rowRead !== "read" ? () => dispatchMarkReadUpToHere(streamId, event.id) : undefined,
      onMarkUnread: rowRead !== "unread" ? () => dispatchMarkUnread(streamId, payload.messageId) : undefined,
      isLongMessage,
      hasLinkPreviews: (payload.linkPreviews?.length ?? 0) > 0,
      hasCodeBlocks: () => containsCodeBlock(payload.contentJson),
    }),
    [
      isLongMessage,
      payload.linkPreviews,
      payload.contentMarkdown,
      payload.contentJson,
      payload.revision,
      payload.sessionId,
      payload.messageId,
      payload.editedAt,
      payload.reactions,
      payload.contentJson,
      payload.revision,
      e2eEnabled,
      event.id,
      event.actorType,
      event.actorId,
      rowRead,
      panelId,
      threadId,
      isThreadParentProp,
      awaitingServerId,
      sharedCopy,
      replyPanelId,
      latestPanel,
      traceSessionId,
      latestTrace,
      currentUserId,
      workspaceId,
      streamId,
      startEditing,
      handleAddReaction,
      handleQuoteReply,
      quoteReplyCtx,
      actorName,
      isSaved,
      handleToggleSave,
      handleRequestReminder,
      parentStream,
      rootStream,
      showParentEntry,
      latestRoute,
      isMobile,
      canOpenAside,
      handleOpenAside,
      canInsertAgentBlock,
      handleInsertAgentBlock,
      batch?.enabled,
      currentStream?.archivedAt,
      movedTombstoneEvent,
      conversationOverlayRow,
      handleRequestConversationPicker,
      messageConversationId,
      handleShowInConversation,
      conversationReplyCtx,
      handleReplyInConversation,
    ]
  )

  // Reactions + thread card stay visible in batch mode so entering selection
  // mode doesn't change row height. They're rendered as `pointer-events-none`
  // (handled below) so the row's batch-toggle click handler still wins.
  let footerContent: ReactNode
  if (isEditing && !editingSurfaceTouch) {
    footerContent = undefined
  } else {
    footerContent = (
      <>
        {revival && <ConversationProvenanceChip revival={revival} workspaceId={workspaceId} />}
        <MessageReactions
          reactions={payload.reactions ?? NO_REACTIONS}
          workspaceId={workspaceId}
          messageId={payload.messageId}
          currentUserId={currentUserId}
        />
        {/* Grouped continuations have no header row, so their labels trail the
            footer; standalone rows render them in the header beside the time
            (see statusIndicator). Renders nothing until the message is labeled. */}
        {groupContinuation && (
          <LabelStack
            workspaceId={workspaceId}
            resourceType={LabelableResourceTypes.MESSAGE}
            resourceId={payload.messageId}
          />
        )}
        {threadSlot}
      </>
    )
  }

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        modelBadgeId={modelBadgeId}
        attachmentRefs={attachmentRefs}
        sources={sources}
        onCollapsibleChange={handleCollapsibleChange}
        statusIndicator={
          <>
            <RelativeTime date={event.createdAt} className="text-xs text-muted-foreground" />
            {payload.editedAt && (
              <EditedIndicator editedAt={payload.editedAt} onShowHistory={() => setHistoryOpen(true)} />
            )}
            {payload.movedFrom && (
              <MovedFromIndicator
                workspaceId={workspaceId}
                movedFrom={payload.movedFrom}
                onClick={movedTombstoneEvent ? () => setMoveDetailsOpen(true) : undefined}
              />
            )}
            <SavedIndicator saved={savedForMessage ?? null} />
            {/* Labels beside the time — standalone rows only; this header isn't
                rendered for continuations, which keep them in the footer. */}
            <LabelStack
              workspaceId={workspaceId}
              resourceType={LabelableResourceTypes.MESSAGE}
              resourceId={payload.messageId}
            />
          </>
        }
        isEditing={isEditing && !editingSurfaceTouch}
        isGroupContinuation={groupContinuation}
        hoverActions={
          batch?.enabled ? undefined : (
            // Desktop-only hover toolbar floated above the row. Mobile users reach
            // these actions via the long-press drawer (MessageActionDrawer).
            <>
              <ReactionEmojiPicker
                workspaceId={workspaceId}
                onSelect={handleAddReaction}
                activeShortcodes={activeReactionShortcodes}
                allReactionShortcodes={allReactionShortcodes}
              />
              <SaveMessageButton workspaceId={workspaceId} messageId={payload.messageId} />
              {handleQuoteReply && <QuoteReplyButton onQuoteReply={handleQuoteReply} />}
              {/* Reply-in-thread sits adjacent to the overflow menu so it mirrors
                the top entry of the expanded context menu — the two thread
                actions read as one visual neighborhood. Kept visible even when
                the thread panel is already open (clicking is a harmless re-nav
                to the same panel) so the toolbar never shuffles buttons in and
                out as the user opens/closes the thread. */}
              {!sharedCopy && <ReplyInThreadButton panelId={replyPanelId} disabled={awaitingServerId} />}
              <MessageContextMenu context={actionContext} saved={savedForMessage ?? null} />
            </>
          )
        }
        footer={footerContent}
        containerRef={containerRef}
        isHighlighted={isHighlighted}
        isNew={isNew}
        deferSecondaryHydration={deferSecondaryHydration}
        containerClassName={cn(
          "scroll-mt-12",
          isTouchInput && !isEditing && "select-none",
          longPress.isPressed && "opacity-70 transition-opacity duration-100"
        )}
        swipeActive={touchCapable && swipe.isSwiping}
        swipeLocked={touchCapable ? swipe.isLocked : undefined}
        swipeArm={touchCapable ? swipe.arm : undefined}
        swipePulled={touchCapable && swipe.isPulled}
        swipeCanPullDown={touchCapable && canOpenAside}
        touchHandlers={
          touchCapable && !batch?.enabled
            ? {
                onTouchStart: (e: React.TouchEvent) => {
                  longPress.handlers.onTouchStart(e)
                  swipe.handlers.onTouchStart(e)
                },
                onTouchEnd: () => {
                  longPress.handlers.onTouchEnd()
                  swipe.handlers.onTouchEnd()
                },
                onTouchMove: (e: React.TouchEvent) => {
                  longPress.handlers.onTouchMove(e)
                  swipe.handlers.onTouchMove(e)
                },
                onTouchCancel: () => {
                  longPress.handlers.onTouchCancel()
                  swipe.handlers.onTouchCancel()
                },
                onContextMenu: longPress.handlers.onContextMenu,
              }
            : undefined
        }
        batch={batch}
      >
        {/* Fine pointer: inline edit replaces message content. Touch: drawer handles editing. */}
        {isEditing && !editingSurfaceTouch ? (
          <MessageEditForm
            messageId={payload.messageId}
            workspaceId={workspaceId}
            streamId={streamId}
            initialContentJson={payload.contentJson}
            onSave={stopEditing}
            onCancel={stopEditing}
            onDelete={() => {
              stopEditing()
              setDeleteDialogOpen(true)
            }}
          />
        ) : undefined}
      </MessageLayout>
      {/* Touch: edit in a bottom-sheet drawer (avoids scroll/keyboard issues) */}
      {isEditing && editingSurfaceTouch && (
        <MessageEditForm
          messageId={payload.messageId}
          workspaceId={workspaceId}
          streamId={streamId}
          initialContentJson={payload.contentJson}
          onSave={stopEditing}
          onCancel={stopEditing}
          onDelete={() => {
            stopEditing()
            setDeleteDialogOpen(true)
          }}
          authorName={actorName}
        />
      )}
      {deleteDialogOpen && (
        <DeleteMessageDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          onConfirm={handleDelete}
          isDeleting={isDeleting}
        />
      )}
      {historyOpen && (
        <MessageHistoryDialog
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          messageId={payload.messageId}
          workspaceId={workspaceId}
          messageCreatedAt={event.createdAt}
          currentContent={{
            contentMarkdown: payload.contentMarkdown,
            editedAt: payload.editedAt,
          }}
        />
      )}
      {shareRequest && (
        <ShareMessageModal
          open
          onOpenChange={(next) => {
            if (!next) setShareRequest(null)
          }}
          workspaceId={workspaceId}
          attrs={{
            messageId: payload.messageId,
            streamId,
            authorName: actorName,
            authorId: event.actorId ?? "",
            actorType: event.actorType ?? "user",
            version: shareRequest.version,
            range: shareRequest.range,
          }}
          previewMarkdown={shareRequest.previewMarkdown}
          sourcePlaintext={e2eDecryptedMarkdown}
        />
      )}
      {moveDetailsOpen && movedTombstoneEvent && (
        <MovedMessagesDrawer
          open={moveDetailsOpen}
          onOpenChange={setMoveDetailsOpen}
          event={movedTombstoneEvent}
          workspaceId={workspaceId}
        />
      )}
      {labelPickerOpen && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.MESSAGE}
          resourceId={payload.messageId}
          open={labelPickerOpen}
          onOpenChange={setLabelPickerOpen}
        />
      )}
      {touchCapable && (
        <MessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          context={actionContext}
          authorName={actorName}
          sentAt={event.createdAt}
        />
      )}
      {mobilePickerOpen && (
        <ReactionEmojiPicker
          workspaceId={workspaceId}
          onSelect={handleAddReaction}
          activeShortcodes={activeReactionShortcodes}
          allReactionShortcodes={allReactionShortcodes}
          open={mobilePickerOpen}
          onOpenChange={setMobilePickerOpen}
        />
      )}
      {reminderSheetOpen && (
        <ReminderPickerSheet
          open={reminderSheetOpen}
          onOpenChange={setReminderSheetOpen}
          workspaceId={workspaceId}
          messageId={payload.messageId}
          saved={savedForMessage ?? null}
        />
      )}
      {conversationPickerOpen && conversationOverlayRow && (
        <ConversationPickerDrawer
          open={conversationPickerOpen}
          onOpenChange={setConversationPickerOpen}
          overlay={conversationOverlayRow.overlay}
          annotation={conversationOverlayRow.annotation}
          messageId={payload.messageId}
          messageCreatedAt={event.createdAt}
          workspaceId={workspaceId}
        />
      )}
    </>
  )
}

function PendingMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  deferSecondaryHydration,
  groupContinuation,
  isFirstMessage,
}: MessageEventInnerProps) {
  const { markEditing, deleteMessage } = usePendingMessages()
  const isOnline = useIsOnline()
  const touchCapable = useTouchCapable()
  const isTouchInput = useInputMode() === "touch"
  const [drawerOpen, setDrawerOpen] = useState(false)
  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const longPress = useLongPress({ onLongPress: openDrawer, enabled: touchCapable, deferToNativeLinks: true })

  const [slowEnough, setSlowEnough] = useState(
    () => Date.now() - new Date(event.createdAt).getTime() >= SLOW_SEND_THRESHOLD_MS
  )
  useEffect(() => {
    if (slowEnough) return
    const remaining = SLOW_SEND_THRESHOLD_MS - (Date.now() - new Date(event.createdAt).getTime())
    if (remaining <= 0) {
      setSlowEnough(true)
      return
    }
    const id = window.setTimeout(() => setSlowEnough(true), remaining)
    return () => window.clearTimeout(id)
  }, [slowEnough, event.createdAt])

  const showPendingState = !isOnline || slowEnough

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        deferSecondaryHydration={deferSecondaryHydration}
        isGroupContinuation={groupContinuation}
        containerClassName={cn(
          showPendingState && "opacity-60",
          isTouchInput && "select-none",
          longPress.isPressed && "opacity-40 transition-opacity duration-100"
        )}
        touchHandlers={touchCapable ? longPress.handlers : undefined}
        statusIndicator={
          showPendingState ? (
            <span className="text-xs text-muted-foreground opacity-0 animate-fade-in-delayed">
              {isOnline ? "Sending..." : "Waiting to send"}
            </span>
          ) : null
        }
        // Edit/Delete live in the floating hover toolbar — same slot sent
        // messages use — so the inline header height matches sent rows. Without
        // this, the h-6 buttons inflated the `items-baseline` header row of a
        // pending head, then collapsed when the message confirmed, shifting
        // surrounding rows by a few pixels at the moment of send. The hover
        // toolbar also renders for grouped continuations (where the header row
        // is collapsed), which the inline `actions` slot couldn't.
        hoverActions={
          <>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void markEditing(event.id)}>
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-muted-foreground"
              onClick={() => void deleteMessage(workspaceId, event.id)}
            >
              Delete
            </Button>
          </>
        }
        footer={null}
      />
      {touchCapable && (
        <UnsentMessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          contentMarkdown={payload.contentMarkdown}
          authorName={actorName}
          onEdit={() => void markEditing(event.id)}
          onDelete={() => void deleteMessage(workspaceId, event.id)}
        />
      )}
    </>
  )
}

function FailedMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  deferSecondaryHydration,
  isFirstMessage,
}: MessageEventInnerProps) {
  const { retryMessage, markEditing, deleteMessage } = usePendingMessages()
  const touchCapable = useTouchCapable()
  const isTouchInput = useInputMode() === "touch"
  const [drawerOpen, setDrawerOpen] = useState(false)
  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const longPress = useLongPress({ onLongPress: openDrawer, enabled: touchCapable, deferToNativeLinks: true })

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        deferSecondaryHydration={deferSecondaryHydration}
        containerClassName={cn(
          "border-l-2 border-destructive pl-2",
          isTouchInput && "select-none",
          longPress.isPressed && "opacity-70 transition-opacity duration-100"
        )}
        touchHandlers={touchCapable ? longPress.handlers : undefined}
        statusIndicator={<span className="text-xs text-destructive">Failed to send</span>}
        actions={
          <div className="flex gap-1 mt-1 hidden sm:flex">
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void retryMessage(event.id)}>
              Retry
            </Button>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void markEditing(event.id)}>
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-muted-foreground"
              onClick={() => void deleteMessage(workspaceId, event.id)}
            >
              Delete
            </Button>
          </div>
        }
        footer={null}
      />
      {touchCapable && (
        <UnsentMessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          contentMarkdown={payload.contentMarkdown}
          authorName={actorName}
          onRetry={() => void retryMessage(event.id)}
          onEdit={() => void markEditing(event.id)}
          onDelete={() => void deleteMessage(workspaceId, event.id)}
        />
      )}
    </>
  )
}

function EditingMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  deferSecondaryHydration,
  isFirstMessage,
}: MessageEventInnerProps) {
  const isTouchInput = useInputMode() === "touch"
  // Latch the surface at mount: this row is already in edit mode, so a live
  // input switch must not swap inline<->drawer and drop the in-progress edit.
  const [editingSurfaceTouch] = useState(isTouchInput)
  const containerRef = useRef<HTMLDivElement>(null)

  const stopEditing = useCallback(() => {
    const zone = containerRef.current?.closest<HTMLElement>("[data-editor-zone]") ?? null
    if (editingSurfaceTouch) return
    requestAnimationFrame(() => focusVisibleZoneEditor(zone))
  }, [editingSurfaceTouch])

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        deferSecondaryHydration={deferSecondaryHydration}
        isEditing={!editingSurfaceTouch}
        containerRef={containerRef}
        statusIndicator={<span className="text-xs text-muted-foreground">Editing unsent message</span>}
      >
        {!editingSurfaceTouch ? (
          <UnsentMessageEditForm
            messageId={event.id}
            workspaceId={workspaceId}
            streamId={streamId}
            initialContentJson={payload.contentJson}
            onDone={stopEditing}
          />
        ) : undefined}
      </MessageLayout>
      {editingSurfaceTouch && (
        <UnsentMessageEditForm
          messageId={event.id}
          workspaceId={workspaceId}
          streamId={streamId}
          initialContentJson={payload.contentJson}
          onDone={stopEditing}
          authorName={actorName}
        />
      )}
    </>
  )
}

function makePlaceholderJson(text: string): JSONContent {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }
}

function applyDecryptedContent(payload: MessagePayload, decrypted: DecryptedMessageContent): MessagePayload {
  switch (decrypted.status) {
    case "plaintext":
      return payload
    case "decrypted":
      return { ...payload, contentMarkdown: decrypted.contentMarkdown, contentJson: decrypted.contentJson }
    case "locked": {
      const text = "🔒 Locked — unlock to view"
      return { ...payload, contentMarkdown: text, contentJson: makePlaceholderJson(text) }
    }
    case "pending":
      // The row is withheld while pending (see MessageEvent), so this payload is
      // never rendered — return it untouched rather than a placeholder.
      return payload
    case "failed": {
      const text = "🔒 Decryption failed"
      return { ...payload, contentMarkdown: text, contentJson: makePlaceholderJson(text) }
    }
  }
}

/**
 * Sized, message-aligned skeleton shown for the ~frame an E2E message is
 * decrypting on first paint. Matches the message row's gutter/padding so it
 * doesn't jump on resolve, and crucially has non-zero height so react-virtuoso
 * can measure it (a zero-height item warns and corrupts scroll math).
 */
function DecryptingPlaceholder({ groupContinuation }: { groupContinuation: boolean }) {
  return (
    <div className="flex gap-3 px-timeline-gutter py-1" aria-hidden="true">
      {groupContinuation ? (
        <div className="w-8 shrink-0" />
      ) : (
        <div className="h-8 w-8 shrink-0 rounded-full bg-muted/40" />
      )}
      <div className="flex-1 self-center">
        <div className="h-3 max-w-[14rem] rounded bg-muted/30" />
      </div>
    </div>
  )
}

export function MessageEvent({
  event,
  workspaceId,
  streamId,
  isThreadParent,
  isHighlighted,
  isNew,
  hideSessionCards = false,
  deferSecondaryHydration = false,
  groupContinuation = false,
  isFirstMessage = false,
  revival,
  modelBadgeId,
  batch,
}: MessageEventProps) {
  const rawPayload = event.payload as MessagePayload
  const currentUserId = useWorkspaceUserId(workspaceId)
  const decrypted = useDecryptedMessageContent(event, workspaceId, currentUserId)
  const payload = useMemo(() => applyDecryptedContent(rawPayload, decrypted), [rawPayload, decrypted])
  const status = usePendingMessageStatus(event.id)
  const { getActorName } = useActors(workspaceId)

  const actorName = getActorName(event.actorId, event.actorType)

  // While an E2E message is still decrypting on first paint, withhold the
  // content rather than flashing a "🔒 Decrypting…" placeholder — but render a
  // sized skeleton, never a zero-height row: the timeline is virtualized
  // (react-virtuoso), and a zero-sized item warns and breaks scroll
  // measurement. Decryption is near-instant local crypto and the result is
  // cached, so this shows for ~a frame on first decrypt only (re-scroll hits
  // the cache and renders decrypted directly). Self-sent messages don't hit
  // this branch — the send path seeds the decrypt cache with the plaintext.
  if (decrypted.status === "pending") return <DecryptingPlaceholder groupContinuation={groupContinuation} />

  let row: ReactNode
  switch (status) {
    // Pending/failed/editing rows aren't selectable (they don't have a
    // canonical server-side messageId yet), so the timeline never enters
    // batch-target visuals on them. Don't thread `batch` through — it would
    // only suggest these rows participate in selection when they don't.
    case "pending":
      row = (
        <PendingMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          isThreadParent={isThreadParent}
          deferSecondaryHydration={deferSecondaryHydration}
          groupContinuation={groupContinuation}
          isFirstMessage={isFirstMessage}
        />
      )
      break
    case "failed":
      row = (
        <FailedMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          isThreadParent={isThreadParent}
          deferSecondaryHydration={deferSecondaryHydration}
          isFirstMessage={isFirstMessage}
        />
      )
      break
    case "editing":
      row = (
        <EditingMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          deferSecondaryHydration={deferSecondaryHydration}
          isFirstMessage={isFirstMessage}
        />
      )
      break
    default:
      row = (
        <SentMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          isThreadParent={isThreadParent}
          isHighlighted={isHighlighted}
          isNew={isNew}
          hideSessionCards={hideSessionCards}
          deferSecondaryHydration={deferSecondaryHydration}
          groupContinuation={groupContinuation}
          isFirstMessage={isFirstMessage}
          revival={revival}
          modelBadgeId={modelBadgeId}
          attachmentRefs={decrypted.status === "decrypted" ? decrypted.attachmentRefs : undefined}
          sources={decrypted.status === "decrypted" ? decrypted.sources : undefined}
          e2eEnabled={decrypted.status !== "plaintext"}
          e2eDecryptedMarkdown={decrypted.status === "decrypted" ? decrypted.contentMarkdown : undefined}
          batch={batch}
        />
      )
  }
  return <AttachmentGalleryHost>{row}</AttachmentGalleryHost>
}

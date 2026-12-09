import {
  Sparkles,
  MessageSquareReply,
  Quote,
  Pencil,
  Trash2,
  History,
  Link2,
  Bookmark,
  BookmarkX,
  Bell,
  Share2,
  CornerDownRight,
  Layers,
  ListChecks,
  CheckCheck,
  CircleDot,
  Tag,
  ArrowUpRight,
  PanelRight,
  GitBranch,
  FolderInput,
  Check,
  MessageSquareDashed,
  TextCursorInput,
  Settings2,
} from "lucide-react"
import { toast } from "sonner"
import type { JSONContent } from "@threahq/types"
import type { QuoteSelection } from "@/lib/quote-selection"
import { buildMessageLink, buildConversationLink } from "@/lib/stream-links"
import { settingHref, type GetSettingsUrl } from "@/hooks/use-setting-href"
import {
  type ActionDefinition,
  type GroupedAction,
  copyContentActions,
  copyToClipboard,
  filterVisibleActions,
} from "@/components/actions/action-model"

export { groupVisibleActions, resolveActionLabel } from "@/components/actions/action-model"

/**
 * Actor types whose messages can carry an agent trace. The single source of
 * truth shared with the `getTraceUrl` derivation in message-event.tsx so the two
 * gates cannot drift when a new trace-eligible actor is added.
 */
export function isAgentTraceActor(actorType: string | null | undefined): boolean {
  return actorType === "persona" || actorType === "bot"
}

/**
 * Context available to message actions.
 * Mirrors the Command pattern used in quick-switcher/commands.ts.
 */
export interface MessageActionContext {
  contentMarkdown: string
  actorType: string | null
  sessionId?: string
  /** Whether this message is the parent of the currently open thread panel */
  isThreadParent?: boolean
  /** The row is still the client's optimistic copy: its ids are not yet
   *  server-known, so a thread drafted against it could never be created. */
  awaitingServerId?: boolean
  /** The row sits in a read-only copy of another workspace's shared channel, so no thread can start under it. */
  sharedCopy?: boolean
  /** Resolves the "reply in thread" url on demand (a panel url encodes the
   *  whole layout, so rows never compute it per render). */
  getReplyUrl: () => string
  /** Resolves the "show trace" url on demand (persona or bot messages sent during a session). */
  getTraceUrl?: () => string
  /** Message ID for edit/delete operations */
  messageId?: string
  /** Workspace ID for reaction API calls */
  workspaceId?: string
  /** Stream ID for constructing permalink URLs */
  streamId?: string
  /**
   * Conversation ID — set ONLY by the conversation surfaces (board card,
   * conversation panel) so "Copy link" emits a conversation-panel link
   * (`?panel=conv:<id>&m=<msgId>`) that reopens the message in the panel rather
   * than its home stream. A stream or label surface leaves this unset and the
   * link stays the stream permalink, so copy-link is surface-specific (the same
   * gate-by-a-field-exactly-one-side-sets pattern as `viewInStream`).
   */
  conversationId?: string
  /** Author's user ID */
  authorId?: string
  /** Current user's user ID */
  currentUserId?: string
  /** Whether this message has been edited */
  editedAt?: string
  /**
   * Whether this message lives in an end-to-end-encrypted stream. There is no
   * sealed-edit path (the backend rejects plaintext edits via INV-E1), so the
   * Edit affordance is hidden rather than shown-then-failing (E2EE-1).
   */
  e2eEnabled?: boolean
  /** Callback to enter edit mode */
  onEdit?: () => void
  /** Callback to open delete confirmation */
  onDelete?: () => void
  /** Callback to open edit history */
  onShowHistory?: () => void
  /** Callback to add a reaction (emoji character) */
  onReact?: (emoji: string) => void
  /** Callback to open the full emoji picker (used by mobile drawer to lift picker out) */
  onOpenFullPicker?: () => void
  /** Current reactions on this message (shortcode → userIds) for toggle logic */
  reactions?: Record<string, string[]>
  /** Callback to insert a quote reply into the composer */
  onQuoteReply?: () => void
  /** Callback to insert a partial quote reply from a user's text selection */
  onQuoteReplyWithSelection?: (selection: QuoteSelection) => void
  /**
   * Arm the stream composer to file its next send into this message's
   * conversation (an `existing` directive — Mechanism C). Set on in-stream
   * message rows whose primary conversation is locally known; the reply lands
   * in the flat timeline with an instant provenance chip.
   */
  onReplyInConversation?: () => void
  /**
   * The declared branch gesture: open a real thread under
   * this message and mint a child conversation for it (the first reply carries a
   * `newSubtopic` directive; no reply = nothing created). Set ONLY by the
   * conversation surfaces (board card / conversation panel), and only when no
   * thread yet exists under the message — a populated thread would create mixed
   * membership, so "Split this thread" is the gesture there instead (adjustment
   * D). The plain timeline never sets it.
   */
  onNewSubtopic?: () => void
  /**
   * Re-file the message's primary membership into another conversation under
   * the same root — the main topic or one of its nested sub-topics (the target
   * picker the conversation surfaces host). Membership only: the message row
   * never leaves its stream. Set ONLY by the conversation surfaces (board card /
   * conversation panel), and only when the row has somewhere to go.
   */
  onMoveToSubtopic?: () => void
  /**
   * Confirm the extractor's provisional placement — the message stays put and
   * the settling mark fades. Set only by conversation surfaces for rows still
   * settling.
   */
  onKeepInConversation?: () => void
  /**
   * Reject the provisional placement: opens the same re-file picker as
   * `onMoveToSubtopic`. Set only by conversation surfaces for rows still
   * settling, and only when the row has somewhere to go.
   */
  onNotThisTopic?: () => void
  /**
   * Share-to-root fast path: queue a pointer share into the top-level non-thread
   * ancestor (channel/dm/scratchpad) and navigate there. Always preferred over
   * share-to-parent for nested-thread cases — the root is by far the more
   * useful target. Both entries appear when parent ≠ root (nested thread); a
   * one-level thread shows only this one because parent === root.
   */
  onShareToRoot?: () => void
  /** Label text for the share-to-root entry, e.g. "Share to #general" or "Share to scratchpad" */
  shareToRootLabel?: string
  /**
   * Share-to-parent fast path: queue a pointer share into the immediate parent
   * stream's composer and navigate there. Only present in nested threads where
   * the parent is itself a thread (or otherwise distinct from the root) — for
   * one-level threads parent === root, so the root entry covers it.
   */
  onShareToParent?: () => void
  /** Label text for the share-to-parent entry, e.g. "Share to ⌐ thread-name" */
  shareToParentLabel?: string
  /**
   * Open the cross-stream picker modal (`ShareMessageModal`) for this message.
   * Always visible alongside the fast-path share-to-root / share-to-parent
   * entries.
   */
  onShare?: () => void
  /**
   * Open the same picker for a span of the message the reader highlighted, so
   * the share pins that span instead of the whole body. Absent when a span
   * can't be shared (E2E sources decrypt whole).
   */
  onShareWithSelection?: (selection: QuoteSelection) => void
  /** Callback to save or unsave the message */
  onToggleSave?: () => void
  /** Callback to open the reminder picker (mobile: bottom sheet) */
  onRequestReminder?: () => void
  /** Whether the message is currently saved by the viewer */
  isSaved?: boolean
  /**
   * Open the label picker for this message — file it under one of the viewer's
   * labels (or a new one). Distinct from Save: labeling is the organizational
   * axis (stow into a named bucket), Save is the single "for later" inbox.
   */
  onLabelMessage?: () => void
  /** Open a private aside anchored to this message. Set only on surfaces whose host can carry one. */
  onOpenAside?: () => void
  /** Carry this agent message into the composer as an attributed block. Set only on agent messages inside an aside. */
  onInsertAgentBlock?: () => void
  /**
   * Callback to enter batch-select mode with this message preselected, so
   * the user can extend the selection or drop straight onto a target. The
   * stream-level "Move messages…" entry uses the same flow with no
   * preselection. Only present when the move action is reachable from this
   * surface (e.g. not on archived streams).
   */
  onMoveToThread?: () => void
  /**
   * Open the move drill-in drawer for a message that arrived in this
   * stream via a move. Set only when `payload.movedFrom` is present —
   * this is the destination-side discovery path, since destination
   * streams don't render an inline `messages:moved` tombstone.
   */
  onShowMoveDetails?: () => void
  /**
   * Open the conversation picker for the overlay's "this message belongs
   * to…" correction. Set only while the conversation overlay is active —
   * this is the touch path to the desktop hover swatch on the row's rail.
   */
  onReassignConversation?: () => void
  /**
   * Enter multi-select mode to reassign a SET of messages' conversation
   * membership — into another conversation or a new one (the split gesture),
   * seeded with this message. Set only while the conversation overlay is active
   * (it supplies the target list). The batch counterpart to
   * {@link onReassignConversation}.
   */
  onSplitConversation?: () => void
  /**
   * Jump to where this message actually lives — its own stream timeline,
   * `?m=` highlighted. Set only on surfaces that render a message OUTSIDE its
   * home stream (the board card, the conversation panel, the label page), so
   * it never appears on the in-stream timeline (you're already there). The
   * label is stream-type aware ("View in channel" / "View in thread" / …).
   */
  viewInStream?: { href: string; label: string }
  /**
   * Open this message's conversation in the side panel (Mechanism B). Set on
   * in-stream message rows whose primary conversation is locally known, so the
   * action mirrors "View in channel" from the other direction. Absent for
   * messages with no known conversation.
   */
  onShowInConversation?: () => void
  /**
   * Advance the stream's read pointer to this message. Lets the user mark
   * read up to a chosen row where scroll-driven marking is fiddly (notably
   * mobile). The row only signals intent; the stream decides partial-vs-full.
   */
  onMarkReadUpToHere?: () => void
  /**
   * Move the read pointer back so this message and everything after it are
   * unread (Slack's "mark as unread").
   */
  onMarkUnread?: () => void
  /** The body is tall enough to fold behind Show more, read when the menu opens. */
  isLongMessage?: () => boolean
  hasLinkPreviews?: boolean
  /** The body holds a code block, read when the menu opens. */
  hasCodeBlocks?: () => boolean
  /**
   * Set by the open menu itself (`useWithSettingsUrl`), never by the row: it
   * changes on every navigation, and rows must not re-render for it.
   */
  getSettingsUrl?: GetSettingsUrl
}

export function containsCodeBlock(node: JSONContent | undefined): boolean {
  if (!node) return false
  return node.type === "codeBlock" || (node.content?.some(containsCodeBlock) ?? false)
}

/** A top-level action in the message context menu. */
export type MessageAction = ActionDefinition<MessageActionContext>

/** A rendered menu item — an action, or a split-button group of them. */
export type GroupedActionItem = GroupedAction<MessageActionContext>

export const messageActions: MessageAction[] = [
  {
    // The settling pair, first so they land at the top of the long-press drawer
    // and the overflow menu — a provisional placement is the one thing the row
    // is asking about. Both handlers are set only on a still-settling row.
    id: "keep-in-conversation",
    label: "Keep here",
    icon: Check,
    when: (ctx) => !!ctx.onKeepInConversation,
    action: (ctx) => ctx.onKeepInConversation?.(),
  },
  {
    id: "not-this-topic",
    label: "Not this topic…",
    icon: FolderInput,
    when: (ctx) => !!ctx.onNotThisTopic,
    action: (ctx) => ctx.onNotThisTopic?.(),
  },
  {
    // Board card / conversation panel / label page → the message's home
    // stream. Gated on `viewInStream`, which only those out-of-stream surfaces
    // set, so the in-stream timeline never shows it.
    id: "view-in-stream",
    label: (ctx) => ctx.viewInStream?.label ?? "View in channel",
    icon: ArrowUpRight,
    when: (ctx) => !!ctx.viewInStream,
    getHref: (ctx) => ctx.viewInStream?.href,
  },
  {
    id: "show-trace",
    label: "Show trace and sources",
    icon: Sparkles,
    when: (ctx) => isAgentTraceActor(ctx.actorType) && !!ctx.sessionId && !!ctx.getTraceUrl,
    getHref: (ctx) => ctx.getTraceUrl?.(),
  },
  {
    id: "edit-message",
    label: "Edit message",
    icon: Pencil,
    // Requires `onEdit` so the entry never shows on a surface that supplies
    // identity (for reactions) but no edit handler — e.g. the board/conversation
    // row, which carries `currentUserId` for react toggling but can't host the
    // inline edit form.
    when: (ctx) =>
      ctx.actorType === "user" &&
      !!ctx.authorId &&
      ctx.authorId === ctx.currentUserId &&
      ctx.e2eEnabled !== true &&
      !!ctx.onEdit,
    action: (ctx) => ctx.onEdit?.(),
  },
  {
    id: "see-revisions",
    label: "See revisions",
    icon: History,
    when: (ctx) => !!ctx.editedAt,
    action: (ctx) => ctx.onShowHistory?.(),
  },
  {
    id: "reply-in-thread",
    label: "Reply in thread",
    icon: MessageSquareReply,
    groupId: "reply",
    when: (ctx) => !ctx.isThreadParent && !ctx.awaitingServerId && !ctx.sharedCopy,
    getHref: (ctx) => ctx.getReplyUrl(),
  },
  {
    id: "quote-reply",
    label: "Quote reply",
    icon: Quote,
    groupId: "reply",
    when: (ctx) => !!ctx.onQuoteReply,
    action: (ctx) => ctx.onQuoteReply?.(),
  },
  {
    // Files the next composer send into this message's conversation (the soft-
    // thread analog of quote reply). Only present when the conversation is
    // locally known.
    id: "reply-in-conversation",
    label: "Reply in conversation",
    icon: Layers,
    groupId: "reply",
    // Gated off E2E streams like Edit: the E2E create wire format carries no
    // conversation directive, so the send would silently drop the filing.
    when: (ctx) => ctx.e2eEnabled !== true && !!ctx.onReplyInConversation,
    action: (ctx) => ctx.onReplyInConversation?.(),
  },
  {
    // Declared branch: open a thread under this message and mint its child
    // conversation. The conversation surfaces (board card / panel) set the handler,
    // and only when no thread yet exists under the message (adjustment D) — the
    // plain timeline and populated-thread rows leave it unset.
    id: "new-subtopic",
    label: "New sub-topic",
    icon: GitBranch,
    when: (ctx) => !!ctx.onNewSubtopic,
    action: (ctx) => ctx.onNewSubtopic?.(),
  },
  {
    // Re-file into another conversation under the same root (main topic or a
    // nested sub-topic) — the conversation surfaces set the handler only when
    // the row has a valid target. Membership move, not a message move.
    id: "move-to-subtopic",
    label: "Move to sub-topic…",
    icon: FolderInput,
    when: (ctx) => !!ctx.onMoveToSubtopic,
    action: (ctx) => ctx.onMoveToSubtopic?.(),
  },
  {
    // In-stream → conversation panel (the mirror of "View in channel"). Only
    // present when the message's conversation is locally known.
    id: "show-in-conversation",
    label: "Show in conversation",
    icon: PanelRight,
    when: (ctx) => !!ctx.onShowInConversation,
    action: (ctx) => ctx.onShowInConversation?.(),
  },
  {
    // Default share entry — opens the cross-stream picker modal. Listed
    // first in the group so `groupVisibleActions` makes it the primary
    // tap target; the share-to-root / share-to-parent fast paths ride
    // alongside as alternatives reachable via the chevron dropdown.
    id: "share",
    label: "Share message",
    icon: Share2,
    groupId: "share",
    when: (ctx) => !!ctx.onShare,
    action: (ctx) => ctx.onShare?.(),
  },
  {
    id: "share-to-root",
    label: (ctx) => ctx.shareToRootLabel ?? "Share to channel",
    icon: Share2,
    groupId: "share",
    when: (ctx) => !!ctx.onShareToRoot,
    action: (ctx) => ctx.onShareToRoot?.(),
  },
  {
    id: "share-to-parent",
    label: (ctx) => ctx.shareToParentLabel ?? "Share to parent thread",
    icon: Share2,
    groupId: "share",
    when: (ctx) => !!ctx.onShareToParent,
    action: (ctx) => ctx.onShareToParent?.(),
  },
  {
    // Save is the primary action in the save/reminder split group. Once a
    // message is already saved this row disappears; "Remove from Saved" stays
    // as a separate explicit action so we never silently unsave via a mislabeled
    // "Save for later" row.
    id: "save-message",
    label: "Save for later",
    icon: Bookmark,
    groupId: "save",
    when: (ctx) => !!ctx.onToggleSave && !ctx.isSaved,
    action: (ctx) => ctx.onToggleSave?.(),
  },
  {
    id: "set-reminder",
    label: "Set reminder…",
    icon: Bell,
    groupId: "save",
    when: (ctx) => !!ctx.onRequestReminder,
    action: (ctx) => ctx.onRequestReminder?.(),
  },
  {
    id: "unsave-message",
    label: "Remove from Saved",
    icon: BookmarkX,
    when: (ctx) => !!ctx.onToggleSave && !!ctx.isSaved,
    action: (ctx) => ctx.onToggleSave?.(),
  },
  {
    id: "label-message",
    label: "Label message",
    icon: Tag,
    when: (ctx) => !!ctx.onLabelMessage,
    action: (ctx) => ctx.onLabelMessage?.(),
  },
  {
    id: "insert-agent-block",
    label: "Insert into draft",
    icon: TextCursorInput,
    when: (ctx) => !!ctx.onInsertAgentBlock,
    action: (ctx) => ctx.onInsertAgentBlock?.(),
  },
  {
    id: "open-aside",
    label: "Open an aside here",
    icon: MessageSquareDashed,
    when: (ctx) => !!ctx.onOpenAside,
    action: (ctx) => ctx.onOpenAside?.(),
  },
  {
    // Per-message entry into the move-to-thread flow. Mirrors the stream
    // header entry but seeds the selection with this single message so the
    // common "I just want this one in a thread" path is one tap shorter.
    id: "move-to-thread",
    label: "Move to thread…",
    icon: CornerDownRight,
    when: (ctx) => !!ctx.onMoveToThread,
    action: (ctx) => ctx.onMoveToThread?.(),
  },
  {
    // Conversation-overlay correction: "this message belongs to…". The
    // callback is only set while the overlay is active, so the entry
    // appears exactly when the rails/panel are visible. Touch devices rely
    // on this — the rail swatch is hover-only.
    id: "reassign-conversation",
    label: "Move to conversation…",
    icon: Layers,
    when: (ctx) => !!ctx.onReassignConversation,
    action: (ctx) => ctx.onReassignConversation?.(),
  },
  {
    // Multi-select counterpart of "Move to conversation…": select several
    // messages, then reassign them to another conversation or split them into a
    // new one. Also overlay-gated (needs the conversation list to pick a target).
    id: "split-conversation",
    label: "Move messages to conversation…",
    icon: ListChecks,
    when: (ctx) => !!ctx.onSplitConversation,
    action: (ctx) => ctx.onSplitConversation?.(),
  },
  {
    // Destination-side discovery for messages that arrived via a move.
    // The destination doesn't render an inline tombstone — this entry
    // opens the same drill-in drawer the source-side tombstone does.
    id: "show-move-details",
    label: "Show move details",
    icon: CornerDownRight,
    when: (ctx) => !!ctx.onShowMoveDetails,
    action: (ctx) => ctx.onShowMoveDetails?.(),
  },
  {
    id: "mark-read-up-to-here",
    label: "Mark as read",
    icon: CheckCheck,
    separatorBefore: true,
    when: (ctx) => !!ctx.onMarkReadUpToHere,
    action: (ctx) => ctx.onMarkReadUpToHere?.(),
  },
  {
    id: "mark-unread",
    label: "Mark as unread",
    icon: CircleDot,
    separatorBefore: true,
    when: (ctx) => !!ctx.onMarkUnread,
    action: (ctx) => ctx.onMarkUnread?.(),
  },
  ...copyContentActions<MessageActionContext>({
    getMarkdown: (ctx) => ctx.contentMarkdown,
    separatorBefore: true,
  }),
  {
    id: "copy-link",
    label: "Copy link to message",
    icon: Link2,
    when: (ctx) => !!ctx.messageId && !!ctx.workspaceId && (!!ctx.streamId || !!ctx.conversationId),
    action: async (ctx) => {
      try {
        // Surface-specific: a conversation surface (board/panel) sets
        // `conversationId`, so the link reopens the message in the conversation
        // panel; otherwise it's the stream permalink. Both compose on the shared
        // builders so each route shape lives in one place (stream-links.ts).
        const url = ctx.conversationId
          ? buildConversationLink(ctx.workspaceId!, ctx.conversationId, ctx.messageId)
          : buildMessageLink(ctx.workspaceId!, ctx.streamId!, ctx.messageId!)
        await copyToClipboard(url)
        toast.success("Link copied") // INV-63-allow: clipboard copy from a closing menu has no inline anchor
      } catch {
        toast.error("Failed to copy link")
      }
    },
  },
  {
    id: "long-message-settings",
    label: "Long message settings",
    icon: Settings2,
    separatorBefore: true,
    when: (ctx) => !!ctx.getSettingsUrl && !!ctx.isLongMessage?.(),
    getHref: (ctx) => ctx.getSettingsUrl && settingHref(ctx.getSettingsUrl, "message-collapse"),
  },
  {
    id: "link-preview-settings",
    label: "Link preview settings",
    icon: Settings2,
    separatorBefore: (ctx) => !ctx.isLongMessage?.(),
    when: (ctx) => !!ctx.getSettingsUrl && !!ctx.hasLinkPreviews,
    getHref: (ctx) => ctx.getSettingsUrl && settingHref(ctx.getSettingsUrl, "link-preview-count"),
  },
  {
    id: "code-block-settings",
    label: "Code block settings",
    icon: Settings2,
    separatorBefore: (ctx) => !ctx.isLongMessage?.() && !ctx.hasLinkPreviews,
    when: (ctx) => !!ctx.getSettingsUrl && !!ctx.hasCodeBlocks?.(),
    getHref: (ctx) => ctx.getSettingsUrl && settingHref(ctx.getSettingsUrl, "code-collapse"),
  },
  {
    id: "delete-message",
    label: "Delete message",
    icon: Trash2,
    separatorBefore: true,
    variant: "destructive",
    // See edit-message: gate on the handler so a react-only surface that
    // supplies `currentUserId` doesn't surface a no-op Delete.
    when: (ctx) => ctx.actorType === "user" && !!ctx.authorId && ctx.authorId === ctx.currentUserId && !!ctx.onDelete,
    action: (ctx) => ctx.onDelete?.(),
  },
]
/** Filter actions that should be shown for a given message context. */
export function getVisibleActions(context: MessageActionContext): MessageAction[] {
  return filterVisibleActions(messageActions, context)
}

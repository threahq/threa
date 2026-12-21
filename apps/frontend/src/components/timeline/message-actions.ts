import {
  ReplyIcon,
  Quote,
  EditIcon,
  Trash2,
  History,
  Link2,
  SavedIcon,
  BookmarkX,
  Bell,
  Share2,
  CornerDownRight,
  ConversationIcon,
  ListTree,
  CheckCheck,
  CircleDot,
  Tag,
  OpenInAppIcon,
  PanelRight,
  GitBranch,
  FolderInput,
  Check,
  MessageSquareDashed,
  TextCursorInput,
  SettingsIcon,
} from "@/components/icons"
import { toast } from "sonner"
import type { JSONContent } from "@threahq/types"
import type { QuoteSelection } from "@/lib/quote-selection"
import { buildMessageLink, buildConversationLink } from "@/lib/stream-links"
import { settingHref, type GetSettingsUrl } from "@/hooks/use-setting-href"
import {
  type ActionDefinition,
  copyContentActions,
  copyToClipboard,
  filterVisibleActions,
} from "@/components/actions/action-model"

export { groupVisibleActions, resolveActionLabel } from "@/components/actions/action-model"

export function isAgentTraceActor(actorType: string | null | undefined): boolean {
  return actorType === "persona" || actorType === "bot"
}

export interface MessageActionContext {
  contentMarkdown: string
  actorType: string | null
  sessionId?: string
  isThreadParent?: boolean
  awaitingServerId?: boolean
  sharedCopy?: boolean
  getReplyUrl: () => string
  getTraceUrl?: () => string
  messageId?: string
  workspaceId?: string
  streamId?: string
  conversationId?: string
  authorId?: string
  currentUserId?: string
  editedAt?: string
  e2eEnabled?: boolean
  onEdit?: () => void
  onDelete?: () => void
  onShowHistory?: () => void
  onReact?: (emoji: string) => void
  onOpenFullPicker?: () => void
  reactions?: Record<string, string[]>
  onQuoteReply?: () => void
  onQuoteReplyWithSelection?: (selection: QuoteSelection) => void
  onReplyInConversation?: () => void
  onNewSubtopic?: () => void
  onMoveToSubtopic?: () => void
  onKeepInConversation?: () => void
  onNotThisTopic?: () => void
  onShareToRoot?: () => void
  shareToRootLabel?: string
  onShareToParent?: () => void
  shareToParentLabel?: string
  onShare?: () => void
  onShareWithSelection?: (selection: QuoteSelection) => void
  onToggleSave?: () => void
  onRequestReminder?: () => void
  isSaved?: boolean
  onLabelMessage?: () => void
  onOpenAside?: () => void
  onInsertAgentBlock?: () => void
  onMoveToThread?: () => void
  onShowMoveDetails?: () => void
  onReassignConversation?: () => void
  onSplitConversation?: () => void
  viewInStream?: { href: string; label: string }
  onShowInConversation?: () => void
  onMarkReadUpToHere?: () => void
  onMarkUnread?: () => void
  isLongMessage?: () => boolean
  hasLinkPreviews?: boolean
  hasCodeBlocks?: () => boolean
  getSettingsUrl?: GetSettingsUrl
}

export function containsCodeBlock(node: JSONContent | undefined): boolean {
  if (!node) return false
  return node.type === "codeBlock" || (node.content?.some(containsCodeBlock) ?? false)
}

export type MessageAction = ActionDefinition<MessageActionContext>

export const messageActions: MessageAction[] = [
  {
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
    id: "view-in-stream",
    label: (ctx) => ctx.viewInStream?.label ?? "View in channel",
    icon: OpenInAppIcon,
    when: (ctx) => !!ctx.viewInStream,
    getHref: (ctx) => ctx.viewInStream?.href,
  },
  {
    id: "show-trace",
    label: "Show trace and sources",
    icon: ListTree,
    when: (ctx) => isAgentTraceActor(ctx.actorType) && !!ctx.sessionId && !!ctx.getTraceUrl,
    getHref: (ctx) => ctx.getTraceUrl?.(),
  },
  {
    id: "edit-message",
    label: "Edit message",
    icon: EditIcon,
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
    icon: ReplyIcon,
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
    id: "reply-in-conversation",
    label: "Reply in conversation",
    icon: ConversationIcon,
    groupId: "reply",
    when: (ctx) => ctx.e2eEnabled !== true && !!ctx.onReplyInConversation,
    action: (ctx) => ctx.onReplyInConversation?.(),
  },
  {
    id: "new-subtopic",
    label: "New sub-topic",
    icon: GitBranch,
    when: (ctx) => !!ctx.onNewSubtopic,
    action: (ctx) => ctx.onNewSubtopic?.(),
  },
  {
    id: "move-to-subtopic",
    label: "Move to sub-topic…",
    icon: FolderInput,
    when: (ctx) => !!ctx.onMoveToSubtopic,
    action: (ctx) => ctx.onMoveToSubtopic?.(),
  },
  {
    id: "show-in-conversation",
    label: "Show in conversation",
    icon: PanelRight,
    when: (ctx) => !!ctx.onShowInConversation,
    action: (ctx) => ctx.onShowInConversation?.(),
  },
  {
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
    id: "save-message",
    label: "Save for later",
    icon: SavedIcon,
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
    id: "move-to-thread",
    label: "Move to thread…",
    icon: CornerDownRight,
    when: (ctx) => !!ctx.onMoveToThread,
    action: (ctx) => ctx.onMoveToThread?.(),
  },
  {
    id: "reassign-conversation",
    label: "Move to conversation…",
    icon: ConversationIcon,
    when: (ctx) => !!ctx.onReassignConversation,
    action: (ctx) => ctx.onReassignConversation?.(),
  },
  {
    id: "split-conversation",
    label: "Move messages to conversation…",
    icon: FolderInput,
    when: (ctx) => !!ctx.onSplitConversation,
    action: (ctx) => ctx.onSplitConversation?.(),
  },
  {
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
    icon: SettingsIcon,
    separatorBefore: true,
    when: (ctx) => !!ctx.getSettingsUrl && !!ctx.isLongMessage?.(),
    getHref: (ctx) => ctx.getSettingsUrl && settingHref(ctx.getSettingsUrl, "message-collapse"),
  },
  {
    id: "link-preview-settings",
    label: "Link preview settings",
    icon: SettingsIcon,
    separatorBefore: (ctx) => !ctx.isLongMessage?.(),
    when: (ctx) => !!ctx.getSettingsUrl && !!ctx.hasLinkPreviews,
    getHref: (ctx) => ctx.getSettingsUrl && settingHref(ctx.getSettingsUrl, "link-preview-count"),
  },
  {
    id: "code-block-settings",
    label: "Code block settings",
    icon: SettingsIcon,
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
    when: (ctx) => ctx.actorType === "user" && !!ctx.authorId && ctx.authorId === ctx.currentUserId && !!ctx.onDelete,
    action: (ctx) => ctx.onDelete?.(),
  },
]
export function getVisibleActions(context: MessageActionContext): MessageAction[] {
  return filterVisibleActions(messageActions, context)
}

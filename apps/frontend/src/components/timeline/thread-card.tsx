import { RollingNumber } from "@/components/rolling-number"
import { Link } from "react-router-dom"
import { Archive, ChevronRight, Pencil } from "lucide-react"
import type { ReactNode } from "react"
import type { ThreadSummary } from "@threahq/types"
import { ActorAvatar } from "@/components/actor-avatar"
import { RelativeTime } from "@/components/relative-time"
import { usePanel } from "@/contexts"
import { useActors } from "@/hooks"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { truncateContent } from "@/components/layout/sidebar/utils"
import { draftEmptyBodyLabel } from "@/lib/drafts/decryption"
import { cn } from "@/lib/utils"
import { EmojiText } from "@/components/workspace-emoji"

export interface ThreadCardDraft {
  preview: string
  attachmentCount: number
}

function replyCountLabel(replyCount: number): ReactNode {
  if (replyCount === 0) return "No replies yet"
  return (
    <>
      <RollingNumber value={replyCount} /> {replyCount === 1 ? "reply" : "replies"}
    </>
  )
}

function draftSnippet(draft: ThreadCardDraft): string {
  if (draft.preview) return draft.preview
  return draft.attachmentCount > 0 ? draftEmptyBodyLabel(draft.attachmentCount) : ""
}

interface ThreadCardProps {
  replyCount: number
  panelId: string
  workspaceId: string
  summary?: ThreadSummary
  draft?: ThreadCardDraft | null
  isActive?: boolean
  ownsLeftLine?: boolean
  hostArchived?: boolean
  className?: string
}

export function ThreadCard({
  replyCount,
  panelId,
  workspaceId,
  summary,
  draft,
  isActive,
  ownsLeftLine = true,
  hostArchived = false,
  className,
}: ThreadCardProps) {
  const { getActorName } = useActors(workspaceId)
  const { toEmoji } = useWorkspaceEmoji(workspaceId)

  const isDraftOnly = replyCount === 0 && !!draft
  const draftSnippetText = draft ? draftSnippet(draft) : ""
  const replyLabel = replyCountLabel(replyCount)
  const participants = summary?.participants ?? []
  const { getPanelUrl } = usePanel()
  const archived = hostArchived || !!summary?.archivedAt
  const labelTone = archived ? "text-muted-foreground" : "text-primary"

  return (
    <Link
      to={getPanelUrl(panelId)}
      data-archived={archived || undefined}
      className={cn(
        "group/thread relative flex flex-col gap-1 rounded-md py-1.5 pl-3 pr-2",
        ownsLeftLine && "mt-2",
        ownsLeftLine &&
          "before:content-[''] before:absolute before:left-0 before:top-[-4px] before:bottom-1 before:w-[2px] before:rounded-full",
        ownsLeftLine &&
          (archived
            ? "before:bg-muted-foreground/40"
            : "before:bg-muted-foreground/70 hover:before:bg-muted-foreground"),
        archived ? "opacity-70 hover:bg-muted/40" : "hover:bg-primary/[0.04]",
        "transition-colors",
        className
      )}
    >
      <div className="flex items-center gap-2 text-xs">
        {isDraftOnly && (
          <span className="flex items-center gap-1.5">
            <Pencil aria-hidden className="h-3.5 w-3.5 text-primary" />
            <span className="font-medium text-primary group-hover/thread:underline">Draft</span>
          </span>
        )}
        {!isDraftOnly && participants.length > 0 && (
          <div className="flex gap-0.5">
            {participants.map((participant) => (
              <ActorAvatar
                key={`${participant.type}:${participant.id}`}
                actorId={participant.id}
                actorType={participant.type}
                workspaceId={workspaceId}
                size="xs"
              />
            ))}
          </div>
        )}
        {!isDraftOnly && (
          <span className={cn("font-medium group-hover/thread:underline", labelTone)}>{replyLabel}</span>
        )}
        {archived && (
          <span className="flex items-center gap-1 text-muted-foreground" aria-label="Archived thread">
            <Archive aria-hidden className="h-3 w-3" />
            Archived
          </span>
        )}
        {isActive && (
          <span className="relative flex h-1.5 w-1.5" aria-label="Session active">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-gold/60 opacity-75" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-gold" />
          </span>
        )}
        {summary && (
          <>
            <span className="text-muted-foreground/40">·</span>
            <RelativeTime date={summary.lastReplyAt} terse className="text-muted-foreground" />
          </>
        )}
        {draft && !isDraftOnly && (
          <>
            <span className="text-muted-foreground/40">·</span>
            <span className="flex items-center gap-1 italic text-muted-foreground" aria-label="Unsent draft">
              <Pencil aria-hidden className="h-3 w-3" />
              Draft
            </span>
          </>
        )}
        <ChevronRight className="ml-auto h-3.5 w-3.5 text-muted-foreground/50 transition-transform group-hover/thread:translate-x-0.5 group-hover/thread:text-muted-foreground" />
      </div>
      {isDraftOnly
        ? draftSnippetText && <p className="truncate text-xs italic text-muted-foreground">{draftSnippetText}</p>
        : summary && (
            <p className="truncate text-xs text-muted-foreground">
              <span className="font-medium text-foreground/80">
                {getActorName(summary.latestReply.actorId, summary.latestReply.actorType)}
              </span>
              <span className="text-muted-foreground/60">: </span>
              <EmojiText>{truncateContent(summary.latestReply.contentMarkdown, 120, toEmoji)}</EmojiText>
            </p>
          )}
    </Link>
  )
}

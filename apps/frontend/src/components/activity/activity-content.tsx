import type { CSSProperties } from "react"
import { cn } from "@/lib/utils"
import { EmojiText } from "@/components/workspace-emoji"
import { RelativeTime } from "@/components/relative-time"
import { stripMarkdownToInline } from "@/lib/markdown"

type ActivityDisplay = { kind: "actor-prefixed"; verb: string; selfVerb: string } | { kind: "verb-only"; verb: string }

const ACTIVITY_DISPLAY: Record<string, ActivityDisplay> = {
  mention: { kind: "actor-prefixed", verb: "mentioned you in", selfVerb: "You mentioned someone in" },
  message: { kind: "actor-prefixed", verb: "posted in", selfVerb: "You posted in" },
  reaction: { kind: "actor-prefixed", verb: "reacted to a message in", selfVerb: "You reacted to a message in" },
  saved_reminder: { kind: "verb-only", verb: "Reminder for message in" },
  member_added: { kind: "actor-prefixed", verb: "added you to", selfVerb: "You were added to" },
  missed_call: { kind: "actor-prefixed", verb: "called you in", selfVerb: "You called" },
  doc_mention: { kind: "actor-prefixed", verb: "mentioned you in", selfVerb: "You mentioned someone in" },
}

const STANDALONE_REMINDER_VERB = "Reminder"

const DEFAULT_DISPLAY: ActivityDisplay = ACTIVITY_DISPLAY.message

interface ActivityPreviewProps {
  contentPreview: string
  toEmoji?: (shortcode: string) => string | null
  isUnread?: boolean
}

export function ActivityPreview({ contentPreview, toEmoji, isUnread }: ActivityPreviewProps) {
  const previewText = stripMarkdownToInline(contentPreview, toEmoji)
  if (!previewText) return null
  return (
    <p className={cn("mt-1 text-sm leading-snug line-clamp-3", isUnread ? "text-foreground" : "text-foreground/80")}>
      <EmojiText>{previewText}</EmojiText>
    </p>
  )
}

function dotStyle(urgencyColor: string, isUnread: boolean, wasReadThisVisit: boolean): CSSProperties | undefined {
  if (isUnread) return { backgroundColor: urgencyColor }
  if (wasReadThisVisit) return { boxShadow: `inset 0 0 0 1px ${urgencyColor}`, opacity: 0.5 }
  return undefined
}

interface ActivityContentProps {
  actorName: string
  streamName: string
  activityType: string
  contentPreview: string
  toEmoji?: (shortcode: string) => string | null
  createdAt: string
  urgencyColor: string
  isUnread: boolean
  wasReadThisVisit?: boolean
  isSelf: boolean
}

export function ActivityContent({
  actorName,
  streamName,
  activityType,
  contentPreview,
  toEmoji,
  createdAt,
  urgencyColor,
  isUnread,
  wasReadThisVisit = false,
  isSelf,
}: ActivityContentProps) {
  const display = ACTIVITY_DISPLAY[activityType] ?? DEFAULT_DISPLAY
  const hasStream = streamName !== ""
  let verb = display.kind === "actor-prefixed" && isSelf ? display.selfVerb : display.verb
  if (!hasStream && activityType === "saved_reminder") verb = STANDALONE_REMINDER_VERB
  const showActor = display.kind === "actor-prefixed" && !isSelf

  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline gap-2">
        <div className="min-w-0 flex-1 truncate text-[13px] leading-tight text-muted-foreground">
          {showActor && <span className="font-semibold text-foreground">{actorName}</span>}
          {showActor && " "}
          {verb}
          {hasStream && " "}
          {hasStream && <span className="font-medium text-foreground">{streamName}</span>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <RelativeTime date={createdAt} terse className="text-xs tabular-nums text-muted-foreground/70" />
          {!isSelf && (
            <>
              {(isUnread || wasReadThisVisit) && <span className="sr-only">{isUnread ? "Unread" : "Read"}</span>}
              <span
                aria-hidden
                className="h-2 w-2 rounded-full"
                style={dotStyle(urgencyColor, isUnread, wasReadThisVisit)}
              />
            </>
          )}
        </div>
      </div>

      <ActivityPreview contentPreview={contentPreview} toEmoji={toEmoji} isUnread={isUnread} />
    </div>
  )
}

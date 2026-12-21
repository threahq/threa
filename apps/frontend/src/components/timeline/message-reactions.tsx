import { RollingNumber } from "@/components/rolling-number"
import { memo, forwardRef, useMemo, useCallback, useEffect, useLayoutEffect, useReducer, useRef } from "react"
import { SmilePlus, X } from "@/components/icons"
import { useMessageReactions, reactionShortcodes } from "@/hooks"
import { stripShortcodeColons } from "@/lib/emoji-picker"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { cn } from "@/lib/utils"
import { WorkspaceEmoji } from "@/components/workspace-emoji"
import { ReactionEmojiPicker } from "./reaction-emoji-picker"
import { AllReactionsPopover } from "./all-reactions-popover"
import { ReactionPillDetails } from "./reaction-details"
import { GROW_MS, PopIn, SHRINK_MS } from "./pop-in"

const MAX_VISIBLE_REACTIONS = 5

interface MessageReactionsProps {
  reactions: Record<string, string[]>
  workspaceId: string
  messageId: string
  currentUserId: string | null
}

type Reaction = [shortcode: string, userIds: string[]]

interface ShownReaction {
  shortcode: string
  userIds: string[]
  arrivedAt: number | undefined
  leaving: boolean
}

interface ReactionMotion {
  seen: Set<string> | null
  shown: ShownReaction[]
  rowAt: number | undefined
  rowLeftAt: number | undefined
  pillAt: Map<string, number>
  pillLeftAt: Map<string, number>
}

function returnedAt(now: number, leftAt: number | undefined) {
  if (leftAt === undefined) return now
  const shrunk = Math.min(1, (now - leftAt) / SHRINK_MS)
  return now - (1 - shrunk) * GROW_MS
}

function useReactionMotion(visible: readonly Reaction[]) {
  const ref = useRef<ReactionMotion>({
    seen: null,
    shown: [],
    rowAt: undefined,
    rowLeftAt: undefined,
    pillAt: new Map(),
    pillLeftAt: new Map(),
  })
  const motion = ref.current
  const [, expire] = useReducer((n: number) => n + 1, 0)
  const now = performance.now()

  if (motion.seen) {
    const seen = motion.seen
    const current = new Set(visible.map(([shortcode]) => shortcode))
    const added = visible.filter(([shortcode]) => !seen.has(shortcode))
    if (visible.length === 0) {
      if (motion.shown.length > 0) motion.rowLeftAt ??= now
    } else {
      const rowLeftAt = motion.rowLeftAt
      motion.rowLeftAt = undefined
      if (seen.size === 0) motion.rowAt ??= returnedAt(now, rowLeftAt)
      else
        for (const [shortcode] of added)
          if (!motion.pillAt.has(shortcode))
            motion.pillAt.set(shortcode, returnedAt(now, motion.pillLeftAt.get(shortcode)))
      for (const pill of motion.shown) {
        if (!pill.leaving && !current.has(pill.shortcode)) motion.pillLeftAt.set(pill.shortcode, now)
      }
    }
    for (const shortcode of current) motion.pillLeftAt.delete(shortcode)
  }

  let shown: ShownReaction[]
  if (visible.length === 0 && motion.rowLeftAt !== undefined) {
    shown = motion.shown
  } else {
    shown = visible.map(([shortcode, userIds]) => ({
      shortcode,
      userIds,
      arrivedAt: motion.pillAt.get(shortcode),
      leaving: false,
    }))
    motion.shown.forEach((pill, index) => {
      if (motion.pillLeftAt.has(pill.shortcode))
        shown.splice(Math.min(index, shown.length), 0, { ...pill, leaving: true })
    })
  }

  useLayoutEffect(() => {
    motion.seen = new Set(visible.map(([shortcode]) => shortcode))
    motion.shown = shown
    const at = performance.now()
    if (motion.rowAt !== undefined && at - motion.rowAt >= GROW_MS) motion.rowAt = undefined
    for (const [shortcode, t] of motion.pillAt) if (at - t >= GROW_MS) motion.pillAt.delete(shortcode)
  })

  const leavingUntil = Math.max(motion.rowLeftAt ?? -Infinity, ...motion.pillLeftAt.values()) + SHRINK_MS
  useEffect(() => {
    if (!Number.isFinite(leavingUntil)) return
    const timer = window.setTimeout(() => {
      if (motion.rowLeftAt !== undefined) {
        motion.rowLeftAt = undefined
        motion.shown = []
      }
      motion.pillLeftAt.clear()
      expire()
    }, leavingUntil - performance.now())
    return () => window.clearTimeout(timer)
  }, [leavingUntil, motion])

  return {
    shown,
    rowAt: motion.rowAt,
    rowLeaving: visible.length === 0 && motion.rowLeftAt !== undefined,
  }
}

export const MessageReactions = memo(function MessageReactions(props: MessageReactionsProps) {
  const sorted = Object.entries(props.reactions)
    .filter(([, users]) => users.length > 0)
    .sort((a, b) => b[1].length - a[1].length)
  const { shown, rowAt, rowLeaving } = useReactionMotion(sorted.slice(0, MAX_VISIBLE_REACTIONS))

  if (shown.length === 0) return null
  return (
    <PopIn arrivedAt={rowAt} leaving={rowLeaving}>
      <ReactionRow {...props} shown={shown} overflowCount={sorted.length - MAX_VISIBLE_REACTIONS} />
    </PopIn>
  )
})

function ReactionRow({
  reactions,
  workspaceId,
  messageId,
  currentUserId,
  shown,
  overflowCount,
}: MessageReactionsProps & { shown: ShownReaction[]; overflowCount: number }) {
  const { toggleReactionKey, toggleByEmoji } = useMessageReactions(workspaceId, messageId)

  const activeShortcodes = useMemo(() => {
    if (!currentUserId) return new Set<string>()
    const active = new Set<string>()
    for (const [shortcode, userIds] of Object.entries(reactions)) {
      if (userIds.includes(currentUserId)) {
        active.add(stripShortcodeColons(shortcode))
      }
    }
    return active
  }, [currentUserId, reactions])

  const allReactionShortcodes = useMemo(() => reactionShortcodes(reactions), [reactions])

  const handleToggleReaction = useCallback(
    (key: string) => toggleReactionKey(key, reactions, currentUserId),
    [toggleReactionKey, reactions, currentUserId]
  )

  return (
    <div className="flex flex-wrap items-center gap-3 pt-1">
      {shown.map(({ shortcode, userIds, arrivedAt, leaving }) => (
        <PopIn key={shortcode} axis="x" arrivedAt={arrivedAt} leaving={leaving}>
          <ReactionPillDetails emoji={shortcode} reactions={reactions} workspaceId={workspaceId}>
            <ReactionPill
              workspaceId={workspaceId}
              shortcode={shortcode}
              userIds={userIds}
              currentUserId={currentUserId}
              onToggle={() => handleToggleReaction(shortcode)}
            />
          </ReactionPillDetails>
        </PopIn>
      ))}

      {overflowCount > 0 && (
        <AllReactionsPopover reactions={reactions} workspaceId={workspaceId}>
          <button
            type="button"
            className="inline-flex min-h-8 min-w-8 items-center justify-center rounded-control px-1 text-xs tabular-nums text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            +{overflowCount}
          </button>
        </AllReactionsPopover>
      )}

      <ReactionEmojiPicker
        workspaceId={workspaceId}
        onSelect={(emoji) => toggleByEmoji(emoji, reactions, currentUserId)}
        activeShortcodes={activeShortcodes}
        allReactionShortcodes={allReactionShortcodes}
        trigger={
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            aria-label="Add reaction"
          >
            <SmilePlus className="h-4 w-4" />
          </button>
        }
      />
    </div>
  )
}

interface ReactionPillProps {
  workspaceId: string
  shortcode: string
  userIds: string[]
  currentUserId: string | null
  onToggle?: () => void
}

export const ReactionPill = forwardRef<
  HTMLButtonElement,
  ReactionPillProps & React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ workspaceId, shortcode, userIds, currentUserId, onToggle: toggle, ...rest }, ref) => {
  const { getEmoji } = useWorkspaceEmoji(workspaceId)
  const hasReacted = currentUserId ? userIds.includes(currentUserId) : false
  const onToggle = hasReacted || getEmoji(shortcode) ? toggle : undefined

  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        "reveal-host relative inline-flex min-h-8 min-w-8 items-center justify-center gap-0.5 rounded-control px-1 transition-colors",
        onToggle ? "hover:bg-muted" : "cursor-default"
      )}
      onClick={onToggle}
      aria-pressed={hasReacted}
      aria-disabled={!onToggle || undefined}
      {...rest}
    >
      <span className="relative text-sm leading-none min-w-4 h-4 flex items-center justify-center">
        <span>
          <WorkspaceEmoji workspaceId={workspaceId} emoji={shortcode} />
        </span>
        {hasReacted && onToggle && <X className="reveal-actions-hover-only absolute inset-0 h-4 w-4 text-primary/70" />}
        {hasReacted && (
          <span
            aria-hidden="true"
            data-testid="reaction-mine-dot"
            className="absolute -bottom-1.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full bg-foreground"
          />
        )}
      </span>
      <span className="-translate-y-1.5 text-[11px] leading-none tabular-nums text-muted-foreground">
        <RollingNumber value={userIds.length} />
      </span>
    </button>
  )
})
ReactionPill.displayName = "ReactionPill"

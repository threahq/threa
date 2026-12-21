import { useEffect, useMemo, useState } from "react"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { useActors, actorTypeFromId } from "@/hooks"
import { useLongPress } from "@/hooks/use-long-press"
import { useInputMode } from "@/hooks/use-input-mode"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { cn } from "@/lib/utils"
import { WorkspaceEmoji } from "@/components/workspace-emoji"

interface ReactionDetailsContentProps {
  reactions: Record<string, string[]>
  workspaceId: string
  defaultEmoji?: string | null
}

export function ReactionDetailsContent({ reactions, workspaceId, defaultEmoji = null }: ReactionDetailsContentProps) {
  const { getActorName } = useActors(workspaceId)
  const [selectedEmoji, setSelectedEmoji] = useState<string | null>(defaultEmoji)

  const sortedEntries = useMemo(() => {
    return Object.entries(reactions)
      .filter(([, users]) => users.length > 0)
      .sort((a, b) => b[1].length - a[1].length)
  }, [reactions])

  useEffect(() => {
    if (selectedEmoji && !sortedEntries.some(([sc]) => sc === selectedEmoji)) {
      setSelectedEmoji(null)
    }
  }, [selectedEmoji, sortedEntries])

  const totalCount = useMemo(() => sortedEntries.reduce((sum, [, users]) => sum + users.length, 0), [sortedEntries])

  const displayedUsers = useMemo(() => {
    if (!selectedEmoji) {
      const seen = new Map<string, string[]>()
      for (const [emoji, userIds] of sortedEntries) {
        for (const userId of userIds) {
          const existing = seen.get(userId)
          if (existing) {
            existing.push(emoji)
          } else {
            seen.set(userId, [emoji])
          }
        }
      }
      return Array.from(seen.entries()).map(([userId, emojis]) => ({ userId, emojis }))
    }
    const userIds = reactions[selectedEmoji] ?? []
    return userIds.map((userId) => ({ userId, emojis: [selectedEmoji] }))
  }, [selectedEmoji, sortedEntries, reactions])

  return (
    <>
      <div className="flex flex-wrap gap-0.5 px-1.5 pt-1.5 pb-1">
        <button
          type="button"
          className={cn(
            "shrink-0 rounded-control px-2 py-1 text-xs font-medium transition-colors",
            !selectedEmoji ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/80"
          )}
          onClick={() => setSelectedEmoji(null)}
        >
          All {totalCount}
        </button>
        {sortedEntries.map(([shortcode, users]) => (
          <button
            key={shortcode}
            type="button"
            className={cn(
              "shrink-0 rounded-control px-1.5 py-1 text-xs transition-colors inline-flex items-center gap-0.5",
              selectedEmoji === shortcode ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted/80"
            )}
            onClick={() => setSelectedEmoji(shortcode)}
          >
            <span>
              <WorkspaceEmoji workspaceId={workspaceId} emoji={shortcode} />
            </span>
            <span className="tabular-nums">{users.length}</span>
          </button>
        ))}
      </div>

      <div className="border-t border-border/50" />

      <div className="max-h-[220px] overflow-y-auto py-1 px-1">
        {displayedUsers.map(({ userId, emojis }) => {
          const visibleEmojis = emojis.slice(0, 4)
          const extraCount = emojis.length - visibleEmojis.length
          return (
            <div
              key={userId}
              className="flex items-center gap-2 rounded-control px-2 py-1.5 text-sm hover:bg-row-hover transition-colors"
            >
              <span className="truncate flex-1 text-foreground/90">
                {getActorName(userId, actorTypeFromId(userId))}
              </span>
              <span className="shrink-0 text-base flex items-center gap-0.5">
                {visibleEmojis.map((shortcode) => (
                  <span key={shortcode}>
                    <WorkspaceEmoji workspaceId={workspaceId} emoji={shortcode} />
                  </span>
                ))}
                {extraCount > 0 && (
                  <span className="text-[11px] text-muted-foreground tabular-nums">+{extraCount}</span>
                )}
              </span>
            </div>
          )
        })}
      </div>
    </>
  )
}

interface ReactionPillDetailsProps {
  emoji: string
  reactions: Record<string, string[]>
  workspaceId: string
  children: React.ReactNode
}

export function ReactionPillDetails({ emoji, reactions, workspaceId, children }: ReactionPillDetailsProps) {
  const isTouch = useInputMode() === "touch"
  const [drawerOpen, setDrawerOpen] = useState(false)
  const { handlers } = useLongPress({
    enabled: useTouchCapable(),
    onLongPress: () => setDrawerOpen(true),
  })

  if (!isTouch) {
    return (
      <HoverCard openDelay={350} closeDelay={120}>
        <HoverCardTrigger asChild>{children}</HoverCardTrigger>
        <HoverCardContent side="top" align="start" className="w-[300px] p-0">
          <ReactionDetailsContent reactions={reactions} workspaceId={workspaceId} defaultEmoji={emoji} />
        </HoverCardContent>
      </HoverCard>
    )
  }

  return (
    <>
      <span
        className="contents"
        onTouchStart={(e) => {
          e.stopPropagation()
          handlers.onTouchStart(e)
        }}
        onTouchEnd={handlers.onTouchEnd}
        onTouchMove={(e) => {
          e.stopPropagation()
          handlers.onTouchMove(e)
        }}
        onContextMenu={handlers.onContextMenu}
      >
        {children}
      </span>
      <Drawer open={drawerOpen} onOpenChange={setDrawerOpen}>
        <DrawerContent>
          <div className="min-h-[50dvh] flex flex-col">
            <DrawerHeader className="pb-2">
              <DrawerTitle className="text-base">Reactions</DrawerTitle>
              <DrawerDescription className="sr-only">People who reacted to this message</DrawerDescription>
            </DrawerHeader>
            <div className="pb-4 flex-1">
              <ReactionDetailsContent
                key={drawerOpen ? emoji : "closed"}
                reactions={reactions}
                workspaceId={workspaceId}
                defaultEmoji={emoji}
              />
            </div>
          </div>
        </DrawerContent>
      </Drawer>
    </>
  )
}

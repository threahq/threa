import { Fragment, useMemo, useRef, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { AtSign, Maximize2, PanelRight, Paperclip, Plus, Slash } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { EmojiText } from "@/components/workspace-emoji"
import { useElementWidth } from "@/hooks/use-element-width"
import { cn } from "@/lib/utils"
import type { ComposerActionSide } from "@threahq/types"

const CONTROL_PX = 34

type CollapsibleKey = "emoji" | "mention" | "command" | "attach" | "expand"

interface CollapsibleAction {
  key: CollapsibleKey
  label: string
  ariaLabel?: string
  icon: ReactNode
  onSelect?: () => void
  href?: string
  sideHref?: string
  collapsePriority: number
}

export function planActionOverflow<T extends { key: string; collapsePriority: number }>(
  actions: T[],
  width: number,
  pinnedCount: number
): { inline: T[]; overflow: T[] } {
  const reservedPx = (pinnedCount + 1) * CONTROL_PX
  const inlineSlots = width === 0 ? actions.length : Math.max(0, Math.floor((width - reservedPx) / CONTROL_PX))
  const overflowCount = Math.max(0, actions.length - inlineSlots)
  if (overflowCount === 0) return { inline: actions, overflow: [] }

  const collapsed = new Set(
    [...actions]
      .sort((a, b) => a.collapsePriority - b.collapsePriority)
      .slice(0, overflowCount)
      .map((a) => a.key)
  )
  return {
    inline: actions.filter((a) => !collapsed.has(a.key)),
    overflow: actions.filter((a) => collapsed.has(a.key)),
  }
}

export function planTriggerVisibility(width: number, triggerCount: number): number {
  if (width === 0) return triggerCount
  const slots = Math.floor(width / CONTROL_PX)
  return Math.max(0, Math.min(triggerCount, slots - 3))
}

export interface ComposerActionBarProps {
  disabled?: boolean
  formatOpen: boolean
  onToggleFormat: () => void
  onInsertEmoji: () => void
  onInsertMention: () => void
  onInsertCommand: () => void
  onAttachClick?: () => void
  onExpandClick?: () => void
  expandHref?: string
  sideHref?: string
  micButton?: ReactNode
  stashedDraftsTrigger?: ReactNode
  scheduledMessagesTrigger?: ReactNode
  sendButton: ReactNode
  side?: ComposerActionSide
}

export function ComposerActionBar({
  disabled = false,
  formatOpen,
  onToggleFormat,
  onInsertEmoji,
  onInsertMention,
  onInsertCommand,
  onAttachClick,
  onExpandClick,
  expandHref,
  sideHref,
  micButton,
  stashedDraftsTrigger,
  scheduledMessagesTrigger,
  sendButton,
  side = "right",
}: ComposerActionBarProps) {
  const mirrored = side === "left"
  const barRef = useRef<HTMLDivElement>(null)
  const width = useElementWidth(barRef)

  const actions = useMemo<CollapsibleAction[]>(() => {
    const list: CollapsibleAction[] = []
    if (expandHref) {
      list.push({
        key: "expand",
        label: "Expand editor",
        ariaLabel: "Expand editor into a pane",
        icon: <Maximize2 className="h-3.5 w-3.5" />,
        href: expandHref,
        sideHref,
        collapsePriority: 1,
      })
    } else if (onExpandClick) {
      list.push({
        key: "expand",
        label: "Expand editor",
        ariaLabel: "Expand to fullscreen editor",
        icon: <Maximize2 className="h-3.5 w-3.5" />,
        onSelect: onExpandClick,
        collapsePriority: 1,
      })
    }
    list.push(
      {
        key: "emoji",
        label: "Emoji",
        icon: (
          <span className="text-sm leading-none">
            <EmojiText>😊</EmojiText>
          </span>
        ),
        onSelect: onInsertEmoji,
        collapsePriority: 2,
      },
      {
        key: "mention",
        label: "Mention",
        icon: <AtSign className="h-4 w-4" />,
        onSelect: onInsertMention,
        collapsePriority: 3,
      },
      {
        key: "command",
        label: "Command",
        icon: <Slash className="h-4 w-4" />,
        onSelect: onInsertCommand,
        collapsePriority: 0,
      }
    )
    if (onAttachClick) {
      list.push({
        key: "attach",
        label: "Attach files",
        icon: <Paperclip className="h-4 w-4" />,
        onSelect: onAttachClick,
        collapsePriority: 4,
      })
    }
    return list
  }, [onInsertEmoji, onInsertMention, onInsertCommand, onAttachClick, onExpandClick, expandHref, sideHref])

  const triggers = useMemo(
    () =>
      [
        { key: "mic", node: micButton },
        { key: "stash", node: stashedDraftsTrigger },
        { key: "schedule", node: scheduledMessagesTrigger },
      ].filter((t) => t.node != null),
    [micButton, stashedDraftsTrigger, scheduledMessagesTrigger]
  )
  const visibleTriggerCount = planTriggerVisibility(width, triggers.length)
  const visibleTriggers = triggers.slice(0, visibleTriggerCount)

  const pinnedCount = 2 + visibleTriggerCount

  const { inline: inlineActions, overflow: overflowActions } = useMemo(
    () => planActionOverflow(actions, width, pinnedCount),
    [actions, width, pinnedCount]
  )

  const expandAction = inlineActions.find((a) => a.key === "expand")
  const mainInlineActions = inlineActions.filter((a) => a.key !== "expand")

  return (
    <div ref={barRef} className={cn("flex items-center gap-1", mirrored && "flex-row-reverse")}>
      {overflowActions.length > 0 ? (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="More actions"
                className="h-7 w-7 shrink-0 border border-input data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
                disabled={disabled}
              >
                <Plus className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="top"
              align={mirrored ? "end" : "start"}
              className="min-w-[168px]"
              onCloseAutoFocus={(e) => e.preventDefault()}
            >
              {[...overflowActions].reverse().map((action) => (
                <Fragment key={action.key}>
                  <DropdownMenuItem
                    className="gap-2 cursor-pointer"
                    onSelect={action.onSelect}
                    asChild={action.href !== undefined}
                  >
                    {action.href !== undefined ? (
                      <Link to={action.href}>{overflowItemContent(action)}</Link>
                    ) : (
                      overflowItemContent(action)
                    )}
                  </DropdownMenuItem>
                  {action.sideHref !== undefined && (
                    <DropdownMenuItem className="gap-2 cursor-pointer" asChild>
                      <Link to={action.sideHref}>{overflowItemContent(SIDE_ACTION)}</Link>
                    </DropdownMenuItem>
                  )}
                </Fragment>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <span className="flex-1" />
        </>
      ) : (
        <span
          className={cn(
            "text-[11px] text-muted-foreground flex-1 truncate select-none pointer-events-none",
            mirrored && "text-right"
          )}
        >
          Select text to format
        </span>
      )}

      {expandAction && (
        <div className="group/expand relative flex shrink-0">
          {expandAction.sideHref !== undefined && !disabled && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className={cn(
                    "absolute top-0 h-7 w-7 bg-card opacity-0 pointer-events-none",
                    "group-hover/expand:opacity-100 group-hover/expand:pointer-events-auto",
                    "group-has-[:focus-visible]/expand:opacity-100 group-has-[:focus-visible]/expand:pointer-events-auto",
                    "[@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto",
                    mirrored
                      ? "left-full rounded-l-none border-l border-border/50"
                      : "right-full rounded-r-none border-r border-border/50"
                  )}
                  asChild
                >
                  <Link to={expandAction.sideHref} aria-label={SIDE_ACTION.label}>
                    {SIDE_ACTION.icon}
                  </Link>
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" className="text-xs">
                {SIDE_ACTION.label}
              </TooltipContent>
            </Tooltip>
          )}
          <Tooltip>
            <TooltipTrigger asChild>
              {expandAction.href !== undefined && !disabled ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={expandAction.ariaLabel ?? expandAction.label}
                  className={cn(
                    "h-7 w-7 shrink-0",
                    expandAction.sideHref !== undefined &&
                      (mirrored
                        ? "group-hover/expand:rounded-r-none group-has-[:focus-visible]/expand:rounded-r-none [@media(hover:none)]:rounded-r-none"
                        : "group-hover/expand:rounded-l-none group-has-[:focus-visible]/expand:rounded-l-none [@media(hover:none)]:rounded-l-none")
                  )}
                  asChild
                >
                  <Link to={expandAction.href}>{expandAction.icon}</Link>
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={expandAction.ariaLabel ?? expandAction.label}
                  className="h-7 w-7 shrink-0"
                  onClick={expandAction.onSelect}
                  disabled={disabled}
                >
                  {expandAction.icon}
                </Button>
              )}
            </TooltipTrigger>
            <TooltipContent side="top" className="text-xs">
              {expandAction.label}
            </TooltipContent>
          </Tooltip>
        </div>
      )}

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Formatting"
            aria-pressed={formatOpen}
            className={cn("h-7 w-7 shrink-0", formatOpen && "bg-accent text-accent-foreground")}
            onClick={onToggleFormat}
            disabled={disabled}
          >
            <span className="text-[13px] font-bold leading-none tracking-tight">Aa</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">
          Formatting
        </TooltipContent>
      </Tooltip>

      {mainInlineActions.map((action) => (
        <Tooltip key={action.key}>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={action.ariaLabel ?? action.label}
              className="h-7 w-7 shrink-0"
              onClick={action.onSelect}
              disabled={disabled}
            >
              {action.icon}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            {action.label}
          </TooltipContent>
        </Tooltip>
      ))}

      {visibleTriggers.map((t) => (
        <Fragment key={t.key}>{t.node}</Fragment>
      ))}
      {triggers.length > visibleTriggerCount && (
        <div hidden>
          {triggers.slice(visibleTriggerCount).map((t) => (
            <Fragment key={t.key}>{t.node}</Fragment>
          ))}
        </div>
      )}
      {sendButton}
    </div>
  )
}

const SIDE_ACTION = { label: "Open to the side", icon: <PanelRight className="h-3.5 w-3.5" /> }

function overflowItemContent(action: Pick<CollapsibleAction, "label" | "icon">) {
  return (
    <>
      <span className="flex h-4 w-4 items-center justify-center text-muted-foreground">{action.icon}</span>
      {action.label}
    </>
  )
}

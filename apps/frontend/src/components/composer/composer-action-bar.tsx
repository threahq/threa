import { Fragment, useMemo, useRef, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { AtSign, Maximize2, PanelRight, Paperclip, Plus, Slash } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { EmojiText } from "@/components/workspace-emoji"
import { useElementWidth } from "@/hooks/use-element-width"
import { cn } from "@/lib/utils"
import type { ComposerActionSide } from "@threahq/types"

/**
 * Approximate rendered width of one 28px icon button plus its 4px flex gap.
 * Rounding up biases the estimate toward folding one action early rather than
 * letting the bar overflow — a folded action is reachable in the "+" menu, an
 * overflowed bar wraps and looks broken (INV-21).
 */
const CONTROL_PX = 34

type CollapsibleKey = "emoji" | "mention" | "command" | "attach" | "expand"

interface CollapsibleAction {
  key: CollapsibleKey
  /** Display text — tooltip on the inline icon button, row text in the menu. */
  label: string
  /** Accessible name; defaults to `label` when the two should match. */
  ariaLabel?: string
  icon: ReactNode
  onSelect?: () => void
  /** Where the action navigates; a link rather than a button when set. */
  href?: string
  /** Expand only: where opening the editor beside the page navigates, offered next to it. */
  sideHref?: string
  /** Lower folds into the overflow menu first as the bar narrows. */
  collapsePriority: number
}

/**
 * Decide which secondary actions stay inline and which fold into the overflow
 * menu for a given bar width. Pure so the responsiveness can be unit-tested
 * without a real ResizeObserver (jsdom stubs it to a no-op).
 *
 * Actions keep their incoming array order in both result lists (that's the
 * display order); only `collapsePriority` decides *which* ones fold. A constant
 * slot is reserved for the always-present leading affordance (the format hint,
 * or the "+" trigger) so the count doesn't oscillate as the menu appears and
 * disappears.
 */
export function planActionOverflow<T extends { key: string; collapsePriority: number }>(
  actions: T[],
  width: number,
  pinnedCount: number
): { inline: T[]; overflow: T[] } {
  // width === 0 means "not measured yet" — assume roomy so a freshly mounted
  // full-width composer paints expanded instead of flashing collapsed.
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

/**
 * How many of the un-foldable trigger buttons (dictation, stash, schedule) can
 * stay inline at a given width. Unlike the insert actions, these can't fold
 * into the "+" menu — their live overlays / popovers need a visible anchor — so
 * once the bar is too narrow even for the all-folded minimum (`+`, Aa, Send,
 * plus each trigger), the lowest-priority triggers are dropped. This is the
 * last-resort guard that keeps the row from spilling its pill at any width; it
 * only bites well below the panel and main-column floors, so in normal use
 * every trigger stays inline.
 */
export function planTriggerVisibility(width: number, triggerCount: number): number {
  if (width === 0) return triggerCount // unmeasured → assume roomy
  // Irreducible inline minimum with every action folded: "+", Aa, Send = 3 slots.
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
  /** Omitted when files can't be added; the attach action is then absent. */
  onAttachClick?: () => void
  /** Desktop fullscreen-expand entry point; omitted by hosts without one. */
  onExpandClick?: () => void
  /** Where expanding navigates, for hosts whose expanded editor lives at a URL. Wins over `onExpandClick`. */
  expandHref?: string
  /** Where opening the expanded editor beside the page, not over it, navigates. Shown on hover beside expand. */
  sideHref?: string
  /**
   * Dictation button. Can't fold into the "+" menu (its live recording overlays
   * — clock, polish toggle, error toast — anchor to the button), so it stays
   * inline and is the last trigger dropped if the bar is squeezed past the
   * all-folded minimum.
   */
  micButton?: ReactNode
  /** Stashed-drafts picker trigger; inline (its popover needs an anchor), dropped second under extreme squeeze. */
  stashedDraftsTrigger?: ReactNode
  /** Scheduled-messages picker trigger; inline (its popover needs an anchor), dropped first under extreme squeeze. */
  scheduledMessagesTrigger?: ReactNode
  sendButton: ReactNode
  /** Which edge Send hugs; "left" mirrors the whole row. */
  side?: ComposerActionSide
}

/**
 * The desktop composer's bottom action row. Folds its secondary insert actions
 * (emoji, mention, command, attach, expand) into a "+" menu anchored opposite
 * Send as the composer narrows — so the bar stays on one clean line in a side panel or
 * small window instead of overflowing. Formatting and Send are always inline;
 * the un-foldable triggers (dictation, stash, schedule) drop from the tail only
 * if the bar is squeezed past the all-folded minimum (`+` Aa Send), so the row
 * can never spill its pill at any width.
 *
 * Container-width driven (not viewport): a narrow composer collapses even on a
 * large screen, which viewport breakpoints can't express.
 */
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

  // Un-foldable triggers in keep-priority order (dictation kept longest, schedule
  // dropped first). Each present one stays inline until the bar is squeezed past
  // the all-folded minimum, then drops from the tail.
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

  // Formatting (Aa) + Send are always inline; folded actions reserve the "+" slot.
  const pinnedCount = 2 + visibleTriggerCount

  const { inline: inlineActions, overflow: overflowActions } = useMemo(
    () => planActionOverflow(actions, width, pinnedCount),
    [actions, width, pinnedCount]
  )

  // Expand sits immediately before Formatting (Aa) to match the pre-overflow
  // toolbar order; the rest of the collapsible actions render after Aa.
  const expandAction = inlineActions.find((a) => a.key === "expand")
  const mainInlineActions = inlineActions.filter((a) => a.key !== "expand")

  return (
    <div ref={barRef} className={cn("flex items-center gap-1", mirrored && "flex-row-reverse")}>
      {overflowActions.length > 0 ? (
        <>
          {/* Overflow menu, anchored to the edge opposite Send. Bordered so it
              reads as "more options" rather than just another flat ghost action. */}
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
            {/* Keep focus where each action puts it (the editor caret, a file
                dialog) instead of snapping back to the trigger on close, so the
                emoji/mention suggestion popups still anchor at the caret. */}
            <DropdownMenuContent
              side="top"
              align={mirrored ? "end" : "start"}
              className="min-w-[168px]"
              onCloseAutoFocus={(e) => e.preventDefault()}
            >
              {/* Render collapsed actions bottom-up so the toolbar item nearest
                  the "+" trigger sits closest to it in the menu and the farthest
                  one is farthest away. Unaffected by `mirrored`: row-reverse
                  flips the whole row, so "+" and its neighbours mirror together
                  and their relative order is preserved. */}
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
        // truncate, never wrap: a second line grows the bar and shifts the
        // composer (INV-21). The span spans the free width, so its text needs
        // aligning to the far edge or the mirror leaves it hugging Send.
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
            // Out of flow, over the free space beside expand, so revealing it moves nothing (INV-21).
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
      {/* Triggers dropped under extreme squeeze stay MOUNTED, just hidden:
          the drafts picker registers the empty-composer Cmd/Ctrl+S open
          handler on mount, and its popover anchors to the composer card
          rather than the trigger — unmounting would silently kill the
          shortcut whenever the bar is squeezed. */}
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

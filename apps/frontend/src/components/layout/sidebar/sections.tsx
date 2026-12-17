import { ArrowUpRight, ChevronDown, ChevronRight, ChevronUp, ListFilter, Plus } from "lucide-react"
import { memo, useState, type ReactNode } from "react"
import { Link } from "react-router-dom"
import { StreamTypes, type SidebarSectionFilter } from "@threahq/types"
import type { CollapseState } from "@/contexts"
import { cn } from "@/lib/utils"
import { streamLabel } from "@/lib/streams"
import { UnreadBadge } from "@/components/unread-badge"
import { ReactionSticker } from "@/components/reaction-sticker"
import { isDraftId } from "@/hooks"
import { useInputMode } from "@/hooks/use-input-mode"
import { useIsMobile } from "@/hooks/use-mobile"
import { SidebarActionMenu, type SidebarActionItem } from "./sidebar-actions"
import { StreamItem } from "./stream-item"
import { DraggableStreamRow } from "./sidebar-dnd"
import {
  SectionViewDrawer,
  SectionViewMenu,
  sectionViewCustomized,
  type SectionViewOptions,
} from "./section-view-options"
import type { SidebarBoardMode } from "./board-sidebar-mode"
import type { StreamItemData } from "./types"

interface SectionHeaderProps {
  label: string
  icon?: string
  titleContent?: ReactNode
  titleHref?: string
  titleActionLabel?: string
  onTitleNavigate?: () => void
  scopeAllHref?: string
  scopeAllTitle?: string
  filterAffordance?: boolean
  filterActive?: boolean
  viewOptions?: SectionViewOptions
  state?: CollapseState
  onToggle?: () => void
  unreadAggregate?: number
  mentionAggregate?: number
  reactionAggregate?: ReactNode
  onAdd?: () => void
  addTooltip?: string
  addMenuActions?: SidebarActionItem[] | null
  nested?: boolean
  headerAccessory?: ReactNode
}

export const SectionHeader = memo(function SectionHeader({
  label,
  icon,
  titleContent,
  titleHref,
  titleActionLabel,
  onTitleNavigate,
  scopeAllHref,
  scopeAllTitle: scopeAllTitleOverride,
  filterAffordance = false,
  filterActive = false,
  viewOptions,
  state,
  onToggle,
  unreadAggregate = 0,
  mentionAggregate = 0,
  reactionAggregate,
  onAdd,
  addTooltip,
  addMenuActions,
  nested = false,
  headerAccessory,
}: SectionHeaderProps) {
  const isInteractive = !!onToggle && !!state
  const isCollapsed = state === "collapsed"
  let headerTitle: string | undefined
  if (state) {
    const verb = isCollapsed ? "Expand" : "Collapse"
    headerTitle = label ? `${verb} ${label}` : `${verb} section`
  }
  const isUnreadFilter = viewOptions?.filter === "unread"
  const isMobile = useIsMobile()
  const [optionsOpen, setOptionsOpen] = useState(false)
  const hasAggregate = (isCollapsed || isUnreadFilter) && unreadAggregate > 0
  const hasMentions = mentionAggregate > 0
  const hasMenu = !!addMenuActions && addMenuActions.length > 0

  const Chevron = isCollapsed ? ChevronRight : ChevronDown

  const addButton = (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        if (!hasMenu) onAdd?.()
      }}
      className="h-5 w-5 max-sm:h-8 max-sm:w-8 flex items-center justify-center rounded reveal-actions hover:bg-muted"
      title={addTooltip}
      aria-label={addTooltip}
    >
      <Plus className="h-3.5 w-3.5" />
    </button>
  )

  const headingContent = (
    <div className="flex flex-1 items-center gap-1.5 min-w-0 pr-1">
      {isInteractive && <Chevron className="h-3 w-3 text-muted-foreground/70 shrink-0" aria-hidden />}
      {titleContent ? (
        <h3 className="m-0 min-w-0 truncate">{titleContent}</h3>
      ) : (
        <h3
          className={cn(
            "font-semibold uppercase tracking-wide text-muted-foreground m-0 truncate",
            nested ? "text-[10px]" : "text-xs",
            hasAggregate && "text-foreground"
          )}
        >
          {icon && `${icon} `}
          {label}
        </h3>
      )}
      {reactionAggregate}
    </div>
  )

  const scopeAllTitle =
    scopeAllTitleOverride ?? (label ? `Scope board to ${label} streams` : "Scope board to these streams")
  const titleLinkLabel = titleActionLabel ?? (label ? `Open ${label}` : "Open")
  const actionClass = filterAffordance
    ? cn(
        "h-5 w-5 max-sm:h-8 max-sm:w-8 flex items-center justify-center rounded transition-opacity",
        filterActive ? "bg-primary/10 text-primary opacity-100" : "opacity-60 hover:opacity-100 hover:bg-muted"
      )
    : "h-5 w-5 max-sm:h-8 max-sm:w-8 flex items-center justify-center rounded reveal-actions hover:bg-muted"
  const TitleIcon = filterAffordance ? ListFilter : ArrowUpRight

  const viewOptionsLabel = label ? `${label} view options` : "View options"
  const viewOptionsButtonClass =
    viewOptions && sectionViewCustomized(viewOptions)
      ? "h-5 w-5 max-sm:h-8 max-sm:w-8 flex items-center justify-center rounded bg-primary/10 text-primary"
      : cn(
          "h-5 w-5 max-sm:h-8 max-sm:w-8 flex items-center justify-center rounded hover:bg-muted",
          optionsOpen ? "bg-muted" : "reveal-actions"
        )

  const viewOptionsButton = (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        if (isMobile) setOptionsOpen(true)
      }}
      className={viewOptionsButtonClass}
      title={viewOptionsLabel}
      aria-label={viewOptionsLabel}
    >
      <ListFilter className="h-3.5 w-3.5" />
    </button>
  )

  const titleLink = titleHref && (
    <Link
      to={titleHref}
      onClick={onTitleNavigate}
      className={actionClass}
      aria-current={filterActive ? "true" : undefined}
      title={titleLinkLabel}
      aria-label={titleLinkLabel}
    >
      <TitleIcon className="h-3.5 w-3.5" />
    </Link>
  )

  const rightContent = (
    <div
      className="flex items-center gap-1"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {headerAccessory}
      {!filterAffordance && titleLink}
      {hasAggregate && (
        <UnreadBadge
          count={unreadAggregate}
          className={cn(
            "h-4 min-w-4 text-[10px] px-1",
            hasMentions ? "bg-destructive text-destructive-foreground" : undefined
          )}
        />
      )}
      {addMenuActions && addMenuActions.length > 0 ? (
        <SidebarActionMenu
          actions={addMenuActions}
          trigger={addButton}
          ariaLabel={addTooltip ?? "Create"}
          align="end"
          contentClassName="w-56"
        />
      ) : (
        onAdd && addButton
      )}
      {viewOptions && !isMobile && (
        <SectionViewMenu
          label={label}
          options={viewOptions}
          open={optionsOpen}
          onOpenChange={setOptionsOpen}
          trigger={viewOptionsButton}
        />
      )}
      {viewOptions && isMobile && viewOptionsButton}
      {scopeAllHref && (
        <Link
          to={scopeAllHref}
          onClick={onTitleNavigate}
          className={actionClass}
          aria-current={filterActive ? "true" : undefined}
          title={scopeAllTitle}
          aria-label={scopeAllTitle}
        >
          <ListFilter className="h-3.5 w-3.5" />
        </Link>
      )}
      {filterAffordance && titleLink}
    </div>
  )

  const paddingClass = nested ? "px-2 py-1" : "px-3 py-2"

  const viewOptionsSurface =
    viewOptions && isMobile ? (
      <SectionViewDrawer label={label} options={viewOptions} open={optionsOpen} onOpenChange={setOptionsOpen} />
    ) : null

  if (isInteractive) {
    return (
      <>
        <div
          role="button"
          tabIndex={0}
          aria-label={headerTitle}
          aria-expanded={!isCollapsed}
          title={headerTitle}
          onClick={onToggle}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault()
              onToggle()
            }
          }}
          className={cn(
            "group/section reveal-host w-full flex items-center justify-between rounded-md cursor-pointer select-none [-webkit-touch-callout:none]",
            paddingClass,
            "hover:bg-muted/50 transition-colors"
          )}
        >
          {headingContent}
          {rightContent}
        </div>
        {viewOptionsSurface}
      </>
    )
  }

  return (
    <>
      <div
        className={cn(
          "group/section reveal-host flex items-center justify-between select-none [-webkit-touch-callout:none]",
          paddingClass
        )}
      >
        {headingContent}
        {rightContent}
      </div>
      {viewOptionsSurface}
    </>
  )
})

interface RenderRowOptions {
  workspaceId: string
  activeStreamId?: string
  streamsById: ReadonlyMap<string, StreamItemData>
  getUnreadCount: (streamId: string) => number
  getMentionCount: (streamId: string) => number
  compact: boolean
  showPreviewOnHover: boolean
  streamDragEnabled: boolean
  homeHintFor?: (streamId: string) => string | null
  boardMode?: SidebarBoardMode | null
  isInboxSection?: boolean
  onClearInbox?: (streamIds: string[]) => void
  onInboxRowHoverChange?: (streamId: string, hovering: boolean) => void
  clearInboxKeyHint?: string
}

interface SectionRowProps {
  workspaceId: string
  stream: StreamItemData
  isActive: boolean
  unreadCount: number
  mentionCount: number
  threadRoot?: StreamItemData
  compact: boolean
  showPreviewOnHover: boolean
  streamDragEnabled: boolean
  homeHint?: string
  boardMode?: SidebarBoardMode | null
  isInboxSection?: boolean
  onClearInbox?: (streamIds: string[]) => void
  onInboxRowHoverChange?: (streamId: string, hovering: boolean) => void
  clearInboxKeyHint?: string
}

const SectionRow = memo(function SectionRow({
  workspaceId,
  stream,
  isActive,
  unreadCount,
  mentionCount,
  threadRoot,
  compact,
  showPreviewOnHover,
  streamDragEnabled,
  homeHint,
  boardMode,
  isInboxSection,
  onClearInbox,
  onInboxRowHoverChange,
  clearInboxKeyHint,
}: SectionRowProps) {
  const item = (
    <StreamItem
      workspaceId={workspaceId}
      stream={stream}
      isActive={isActive}
      unreadCount={unreadCount}
      mentionCount={mentionCount}
      threadRoot={threadRoot}
      compact={compact}
      showPreviewOnHover={showPreviewOnHover}
      homeHint={homeHint}
      boardMode={boardMode}
      isInboxRow={isInboxSection}
      onClearFromInbox={onClearInbox ? () => onClearInbox([stream.id]) : undefined}
      onInboxHoverChange={
        onInboxRowHoverChange ? (hovering: boolean) => onInboxRowHoverChange(stream.id, hovering) : undefined
      }
      clearInboxKeyHint={clearInboxKeyHint}
    />
  )
  if (!streamDragEnabled || isDraftId(stream.id)) return item
  return (
    <DraggableStreamRow workspaceId={workspaceId} streamId={stream.id} label={streamLabel(stream, "sidebar")}>
      {item}
    </DraggableStreamRow>
  )
})

function renderSectionRow(stream: StreamItemData, opts: RenderRowOptions): ReactNode {
  return (
    <SectionRow
      key={stream.id}
      workspaceId={opts.workspaceId}
      stream={stream}
      isActive={stream.id === opts.activeStreamId}
      unreadCount={opts.getUnreadCount(stream.id)}
      mentionCount={opts.getMentionCount(stream.id)}
      threadRoot={
        stream.type === StreamTypes.THREAD && stream.rootStreamId
          ? opts.streamsById.get(stream.rootStreamId)
          : undefined
      }
      compact={opts.compact}
      showPreviewOnHover={opts.showPreviewOnHover}
      streamDragEnabled={opts.streamDragEnabled}
      homeHint={opts.homeHintFor?.(stream.id) ?? undefined}
      boardMode={opts.boardMode}
      isInboxSection={opts.isInboxSection}
      onClearInbox={opts.onClearInbox}
      onInboxRowHoverChange={opts.onInboxRowHoverChange}
      clearInboxKeyHint={opts.clearInboxKeyHint}
    />
  )
}

function sumUnread(items: StreamItemData[], getUnreadCount: (streamId: string) => number): number {
  let total = 0
  for (const stream of items) total += getUnreadCount(stream.id)
  return total
}

export function isRowActive(
  stream: StreamItemData,
  getUnreadCount: (streamId: string) => number,
  getMentionCount: (streamId: string) => number
): boolean {
  return getUnreadCount(stream.id) > 0 || getMentionCount(stream.id) > 0 || !!stream.unreadReaction
}

function collapsedReaction(workspaceId: string, items: StreamItemData[]): ReactNode {
  const reaction = items.find((stream) => stream.unreadReaction)?.unreadReaction
  return reaction ? <ReactionSticker workspaceId={workspaceId} reaction={reaction} className="-ml-1.5" /> : null
}

function sumMentions(items: StreamItemData[], getMentionCount: (streamId: string) => number): number {
  let total = 0
  for (const stream of items) total += getMentionCount(stream.id)
  return total
}

interface StreamSectionProps {
  label: string
  icon?: string
  titleContent?: ReactNode
  titleHref?: string
  titleActionLabel?: string
  onTitleNavigate?: () => void
  scopeAllHref?: string
  scopeAllTitle?: string
  filterAffordance?: boolean
  filterActive?: boolean
  viewOptions?: SectionViewOptions
  items: StreamItemData[]
  streamsById: ReadonlyMap<string, StreamItemData>
  workspaceId: string
  activeStreamId?: string
  getUnreadCount: (streamId: string) => number
  getMentionCount: (streamId: string) => number
  state?: CollapseState
  onToggle?: () => void
  moreState?: CollapseState
  onToggleMore?: () => void
  headerAccessory?: ReactNode
  compact?: boolean
  showPreviewOnHover?: boolean
  onAdd?: () => void
  addTooltip?: string
  addMenuActions?: SidebarActionItem[] | null
  streamDragEnabled?: boolean
  homeHintFor?: (streamId: string) => string | null
  boardMode?: SidebarBoardMode | null
  isInboxSection?: boolean
  onClearInbox?: (streamIds: string[]) => void
  onInboxRowHoverChange?: (streamId: string, hovering: boolean) => void
  clearInboxKeyHint?: string
}

export function StreamSection({
  label,
  icon,
  titleContent,
  titleHref,
  titleActionLabel,
  onTitleNavigate,
  scopeAllHref,
  scopeAllTitle,
  filterAffordance,
  filterActive,
  viewOptions,
  items,
  streamsById,
  workspaceId,
  activeStreamId,
  getUnreadCount,
  getMentionCount,
  state = "open",
  onToggle,
  moreState,
  onToggleMore,
  headerAccessory,
  compact = false,
  showPreviewOnHover = false,
  onAdd,
  addTooltip,
  addMenuActions,
  streamDragEnabled = false,
  homeHintFor,
  boardMode,
  isInboxSection,
  onClearInbox,
  onInboxRowHoverChange,
  clearInboxKeyHint,
}: StreamSectionProps) {
  const isCollapsed = state === "collapsed"
  const unreadAggregate = sumUnread(items, getUnreadCount)
  const mentionAggregate = sumMentions(items, getMentionCount)

  const isMoreOpen = moreState === "open"
  const {
    visible: visibleItems,
    hiddenCount,
    contextIds,
  } = sectionVisibleItems(items, {
    tiered: false,
    filter: viewOptions?.filter ?? "all",
    moreOpen: isMoreOpen,
    isActive: (stream) => isRowActive(stream, getUnreadCount, getMentionCount),
  })
  const hasMore = hiddenCount > 0

  const renderRow = (stream: StreamItemData) =>
    renderSectionRow(stream, {
      workspaceId,
      activeStreamId,
      streamsById,
      getUnreadCount,
      getMentionCount,
      compact,
      showPreviewOnHover,
      streamDragEnabled,
      homeHintFor,
      boardMode,
      isInboxSection,
      onClearInbox,
      onInboxRowHoverChange,
      clearInboxKeyHint,
    })

  return (
    <div className="mb-4">
      <SectionHeader
        label={label}
        icon={icon}
        titleContent={titleContent}
        titleHref={titleHref}
        titleActionLabel={titleActionLabel}
        onTitleNavigate={onTitleNavigate}
        scopeAllHref={scopeAllHref}
        scopeAllTitle={scopeAllTitle}
        filterAffordance={filterAffordance}
        filterActive={filterActive}
        viewOptions={viewOptions}
        state={state}
        onToggle={onToggle}
        unreadAggregate={unreadAggregate}
        mentionAggregate={mentionAggregate}
        reactionAggregate={isCollapsed ? collapsedReaction(workspaceId, items) : null}
        onAdd={onAdd}
        addTooltip={addTooltip}
        addMenuActions={addMenuActions}
        headerAccessory={headerAccessory}
      />

      {!isCollapsed && visibleItems.length > 0 && (
        <div className="mt-1 flex flex-col gap-0.5">{renderTreeRows(visibleItems, contextIds, renderRow)}</div>
      )}

      {!isCollapsed && hasMore && onToggleMore && (
        <MoreDivider isOpen={isMoreOpen} hiddenCount={hiddenCount} onToggle={onToggleMore} />
      )}
    </div>
  )
}

interface TieredStreamSectionProps extends Omit<StreamSectionProps, "state" | "onToggle"> {
  sectionKey: string
  state: CollapseState
  onToggle: () => void
  moreState: CollapseState
  onToggleMore: () => void
}

const TIER_VISIBLE_LIMIT = 10

interface SectionVisibleItemsOptions {
  tiered: boolean
  filter: SidebarSectionFilter
  moreOpen: boolean
  isActive: (stream: StreamItemData) => boolean
}

export function sectionVisibleItems(
  items: StreamItemData[],
  { tiered, filter, moreOpen, isActive }: SectionVisibleItemsOptions
): SectionVisibleItems {
  if (moreOpen) return { visible: items, hiddenCount: 0, contextIds: EMPTY_IDS }
  if (filter !== "unread" && !tiered) return { visible: items, hiddenCount: 0, contextIds: EMPTY_IDS }

  const visible: StreamItemData[] = []
  const contextIds = new Set<string>()
  for (let headIndex = 0, end = 1; headIndex < items.length; headIndex = end, end = headIndex + 1) {
    const head = items[headIndex]
    while (end < items.length && items[end].treeParentId === head.id) end++
    const kids = items.slice(headIndex + 1, end)

    const headActive = isActive(head)
    const wholeGroup = filter !== "unread" && (headIndex < TIER_VISIBLE_LIMIT || headActive)
    if (wholeGroup) {
      visible.push(head, ...kids)
      continue
    }
    const activeKids = kids.filter(isActive)
    if (!headActive && activeKids.length === 0) continue
    if (!headActive) contextIds.add(head.id)
    visible.push(head, ...activeKids)
  }
  return { visible, hiddenCount: items.length - visible.length, contextIds }
}

interface SectionVisibleItems {
  visible: StreamItemData[]
  hiddenCount: number
  contextIds: ReadonlySet<string>
}

const EMPTY_IDS: ReadonlySet<string> = new Set()

interface TreeRole {
  child: boolean
  last: boolean
  hasKids: boolean
  context: boolean
}

function renderTreeRows(
  visible: StreamItemData[],
  contextIds: ReadonlySet<string>,
  renderRow: (stream: StreamItemData) => ReactNode
): ReactNode[] {
  return visible.map((stream, index) => {
    const next = visible[index + 1]
    const child = !!stream.treeParentId
    const hasKids = next?.treeParentId === stream.id
    const context = contextIds.has(stream.id)
    if (!child && !hasKids && !context) return renderRow(stream)
    const role = { child, last: next?.treeParentId !== stream.treeParentId, hasKids, context }
    return (
      <TreeRow key={stream.id} role={role}>
        {renderRow(stream)}
      </TreeRow>
    )
  })
}

const TREE_GEOMETRY = {
  dense: { x: 18, centerY: 16, tileBottom: 26, indent: 30 },
  touch: { x: 24, centerY: 24, tileBottom: 40, indent: 36 },
}
const ROW_GAP = 2
const LINE_GAP_BEFORE_TILE = 4

function TreeRow({ role, children }: { role: TreeRole; children: ReactNode }) {
  const geometry = TREE_GEOMETRY[useInputMode() === "touch" ? "touch" : "dense"]
  const lineClass = "pointer-events-none absolute border-muted-foreground/30"
  return (
    <div
      className="relative"
      style={role.child ? { paddingLeft: geometry.indent } : undefined}
      data-tree-role={role.child ? "child" : "root"}
    >
      {role.child && (
        <span
          aria-hidden
          className={cn(lineClass, "border-l border-b rounded-bl-[7px]")}
          style={{
            left: geometry.x,
            top: -ROW_GAP,
            height: geometry.centerY + ROW_GAP,
            width: geometry.indent + 8 - geometry.x - LINE_GAP_BEFORE_TILE,
          }}
        />
      )}
      {role.child && !role.last && (
        <span
          aria-hidden
          className={cn(lineClass, "border-l")}
          style={{ left: geometry.x, top: geometry.centerY, bottom: -ROW_GAP }}
        />
      )}
      {role.hasKids && (
        <span
          aria-hidden
          className={cn(lineClass, "border-l")}
          style={{ left: geometry.x, top: geometry.tileBottom, bottom: -ROW_GAP }}
        />
      )}
      <div className={cn(role.context && "opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100")}>
        {children}
      </div>
    </div>
  )
}

export function TieredStreamSection({
  label,
  icon,
  titleContent,
  titleHref,
  titleActionLabel,
  onTitleNavigate,
  scopeAllHref,
  scopeAllTitle,
  filterAffordance,
  filterActive,
  viewOptions,
  items,
  streamsById,
  workspaceId,
  activeStreamId,
  getUnreadCount,
  getMentionCount,
  state,
  onToggle,
  moreState,
  onToggleMore,
  compact = false,
  showPreviewOnHover = false,
  onAdd,
  addTooltip,
  addMenuActions,
  streamDragEnabled = false,
  homeHintFor,
  boardMode,
}: TieredStreamSectionProps) {
  const isCollapsed = state === "collapsed"
  const unreadAggregate = sumUnread(items, getUnreadCount)
  const mentionAggregate = sumMentions(items, getMentionCount)

  const isMoreOpen = moreState === "open"
  const {
    visible: visibleItems,
    hiddenCount,
    contextIds,
  } = sectionVisibleItems(items, {
    tiered: true,
    filter: viewOptions?.filter ?? "all",
    moreOpen: isMoreOpen,
    isActive: (stream) => isRowActive(stream, getUnreadCount, getMentionCount),
  })
  const hasMore = hiddenCount > 0

  const renderItem = (stream: StreamItemData) =>
    renderSectionRow(stream, {
      workspaceId,
      activeStreamId,
      streamsById,
      getUnreadCount,
      getMentionCount,
      compact,
      showPreviewOnHover,
      streamDragEnabled,
      homeHintFor,
      boardMode,
    })

  return (
    <div className="mb-4">
      <SectionHeader
        label={label}
        icon={icon}
        titleContent={titleContent}
        titleHref={titleHref}
        titleActionLabel={titleActionLabel}
        onTitleNavigate={onTitleNavigate}
        scopeAllHref={scopeAllHref}
        scopeAllTitle={scopeAllTitle}
        filterAffordance={filterAffordance}
        filterActive={filterActive}
        viewOptions={viewOptions}
        state={state}
        onToggle={onToggle}
        unreadAggregate={unreadAggregate}
        mentionAggregate={mentionAggregate}
        reactionAggregate={isCollapsed ? collapsedReaction(workspaceId, items) : null}
        onAdd={onAdd}
        addTooltip={addTooltip}
        addMenuActions={addMenuActions}
      />

      {!isCollapsed && visibleItems.length > 0 && (
        <div className="mt-1 flex flex-col gap-0.5">{renderTreeRows(visibleItems, contextIds, renderItem)}</div>
      )}

      {!isCollapsed && hasMore && <MoreDivider isOpen={isMoreOpen} hiddenCount={hiddenCount} onToggle={onToggleMore} />}
    </div>
  )
}

interface MoreDividerProps {
  isOpen: boolean
  hiddenCount: number
  onToggle: () => void
}

export function MoreDivider({ isOpen, hiddenCount, onToggle }: MoreDividerProps) {
  const Chevron = isOpen ? ChevronUp : ChevronDown
  const label = isOpen ? "less" : `${hiddenCount} more`
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={isOpen}
      className="mt-0.5 flex w-full items-center gap-2 px-3 py-1 text-[11px] uppercase tracking-wide text-muted-foreground/70 hover:text-foreground transition-colors"
    >
      <span className="h-px flex-1 bg-border/70" aria-hidden />
      <span className="flex items-center gap-1">
        {label}
        <Chevron className="h-3 w-3" aria-hidden />
      </span>
      <span className="h-px flex-1 bg-border/70" aria-hidden />
    </button>
  )
}

import { Fragment, memo, useMemo, type ReactNode } from "react"
import { useLocation } from "react-router-dom"
import { CheckCheck, Inbox, ListX } from "lucide-react"
import { BOARD_SCOPE_STREAM_TYPES, MAX_BOARD_SCOPE_STREAMS } from "@threahq/types"
import { useSidebarControls, type CollapseState } from "@/contexts"
import { useBoardSelection } from "@/hooks/use-board-selection"
import {
  BOARD_LABEL_PARAM,
  BOARD_SCOPE_PARAM,
  BOARD_TYPE_PARAM,
  BOARD_UNREAD_PARAM,
  BOARD_UNREAD_ON,
} from "@/components/board/board-filter-params"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip"
import { LabelChip } from "@/components/labels/label-chip"
import { useInputMode } from "@/hooks/use-input-mode"
import { cn } from "@/lib/utils"
import type { CachedLabel } from "@/hooks"
import { StreamSection, TieredStreamSection, sectionVisibleItems, isRowActive } from "./sections"
import { StreamDropZone } from "./sidebar-dnd"
import { defaultSectionOrder, sectionOrderOptions } from "@threahq/types"
import { sectionPresentation, type SidebarSectionSpec } from "./sidebar-config"
import type { SectionSettingsLink, SectionViewChange, SectionViewOptions } from "./section-view-options"
import { findSourceLabelId, type ResolvedSection } from "./resolve-sections"
import { SidebarLabelsProvider } from "./sidebar-labels"
import { SidebarRowOpenersProvider } from "./sidebar-row-openers"
import { SidebarQuickJumpProvider, createQuickJumpCollector } from "./quick-jump"
import { SidebarStreamStepShortcuts } from "./stream-step"
import { browseStreamsAction, type SidebarActionItem } from "./sidebar-actions"
import { boardScopeStreamId, type SidebarBoardMode } from "./board-sidebar-mode"
import type { StreamItemData } from "./types"

const MORE_DEFAULT: CollapseState = "collapsed"

function moreKey(parent: string): string {
  return `${parent}:more`
}

function isSoleValue<T>(selected: readonly T[], value: T): boolean {
  return selected.length === 1 && selected[0] === value
}

function sameMembers(selected: readonly string[], ids: readonly string[]): boolean {
  const wanted = new Set(ids)
  if (selected.length !== wanted.size || wanted.size === 0) return false
  return selected.every((id) => wanted.has(id))
}

interface AddWiring {
  onAdd: () => void
  addTooltip: string
  addMenuActions?: SidebarActionItem[]
}

type PropSlots = Map<string, { key: unknown; value: unknown }>

function slotted<V>(slots: PropSlots, slot: string, key: unknown, create: () => V): V {
  const held = slots.get(slot)
  if (held && held.key === key) return held.value as V
  const value = create()
  slots.set(slot, { key, value })
  return value
}

const SECTION_SETTINGS: Partial<Record<SidebarSectionSpec["kind"], SectionSettingsLink>> = {
  unread: { label: "Inbox settings", setting: "settling" },
  label: { label: "Label settings", setting: "label-move" },
}

const ALL_CAUGHT_UP = <span className="text-[11px] italic text-muted-foreground/50">All caught up</span>

function UnreadSectionTitle({ label, quiet = false }: { label: string; quiet?: boolean }) {
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide",
        quiet ? "text-muted-foreground/50" : "text-muted-foreground"
      )}
    >
      <Inbox className={cn("h-3.5 w-3.5 shrink-0", quiet ? "text-muted-foreground/40" : "text-primary")} aria-hidden />
      {label}
    </span>
  )
}

function InboxHeaderActions({
  heldCount,
  totalCount,
  onClearRead,
  onClearAll,
}: {
  heldCount: number
  totalCount: number
  onClearRead: () => void
  onClearAll: () => void
}) {
  return (
    <div className="flex items-center gap-0.5">
      {heldCount > 0 && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onClearRead()
              }}
              aria-label={`Settle ${heldCount} read`}
              className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <CheckCheck className="h-3.5 w-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Settle {heldCount} read
          </TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onClearAll()
            }}
            aria-label={`Settle all ${totalCount}`}
            className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ListX className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">
          Settle all {totalCount}, marks them read
        </TooltipContent>
      </Tooltip>
    </div>
  )
}

interface SidebarStreamListProps {
  workspaceId: string
  hasError: boolean
  hasUserStreams: boolean
  activeStreamId?: string
  processedStreams: StreamItemData[]
  resolvedSections: ResolvedSection[]
  labelsById: Map<string, CachedLabel>
  getUnreadCount: (streamId: string) => number
  getMentionCount: (streamId: string) => number
  getSectionState: (section: string, defaultState?: CollapseState) => CollapseState
  toggleSectionState: (section: string, defaultState?: CollapseState) => void
  onCreateScratchpad: () => void | Promise<void>
  onCreateChannel?: () => void | Promise<void>
  onCreateDoc?: () => void | Promise<void>
  scratchpadAddMenuActions?: SidebarActionItem[]
  quickLinksSlot?: ReactNode
  onFileStreamToSection: (streamId: string, customSectionId: string) => void
  onAssignStreamLabel: (streamId: string, labelId: string) => void
  onStreamMovedFromLabel: (streamId: string, sourceLabelId: string) => void
  onSectionViewChange: (sectionId: string, change: SectionViewChange) => void
  homeHintFor: (streamId: string) => string | null
  boardMode?: SidebarBoardMode | null
  onClearInbox: (streamIds: string[]) => void
  onInboxRowHoverChange?: (streamId: string, hovering: boolean) => void
  clearInboxKeyHint?: string
}

export const SidebarStreamList = memo(function SidebarStreamList({
  workspaceId,
  hasError,
  hasUserStreams,
  activeStreamId,
  processedStreams,
  resolvedSections,
  labelsById,
  getUnreadCount,
  getMentionCount,
  getSectionState,
  toggleSectionState,
  onCreateScratchpad,
  onCreateChannel,
  onCreateDoc,
  scratchpadAddMenuActions,
  quickLinksSlot,
  onFileStreamToSection,
  onAssignStreamLabel,
  onStreamMovedFromLabel,
  onSectionViewChange,
  homeHintFor,
  boardMode,
  onClearInbox,
  onInboxRowHoverChange,
  clearInboxKeyHint,
}: SidebarStreamListProps) {
  const streamDragEnabled = useInputMode() !== "touch"
  const { collapseOnMobile } = useSidebarControls()
  const { selection } = useBoardSelection()
  const unreadFilterOn = new URLSearchParams(useLocation().search).get(BOARD_UNREAD_PARAM) === BOARD_UNREAD_ON
  const handleDropIntoSection = (streamId: string, sectionId: string) => {
    const sourceLabelId = findSourceLabelId(streamId, resolvedSections)
    onFileStreamToSection(streamId, sectionId)
    if (sourceLabelId) onStreamMovedFromLabel(streamId, sourceLabelId)
  }

  const handleDropOntoLabel = (streamId: string, labelId: string) => {
    const sourceLabelId = findSourceLabelId(streamId, resolvedSections)
    onAssignStreamLabel(streamId, labelId)
    if (sourceLabelId && sourceLabelId !== labelId) onStreamMovedFromLabel(streamId, sourceLabelId)
  }

  const streamsById = useMemo(() => new Map(processedStreams.map((stream) => [stream.id, stream])), [processedStreams])

  const headerProps = useMemo(
    (): PropSlots => new Map(),
    [
      toggleSectionState,
      onSectionViewChange,
      onCreateScratchpad,
      onCreateChannel,
      onCreateDoc,
      scratchpadAddMenuActions,
      onClearInbox,
      workspaceId,
      collapseOnMobile,
    ]
  )

  if (hasError) {
    return <p className="px-2 py-4 text-xs text-destructive text-center">Failed to load</p>
  }

  if (!hasUserStreams) {
    return (
      <>
        {quickLinksSlot}
        <div className="px-4 py-8 text-center">
          <p className="text-sm text-muted-foreground mb-4">No streams yet</p>
          <Button variant="outline" size="sm" onClick={() => void onCreateScratchpad()} className="mr-2">
            + New Scratchpad
          </Button>
          {onCreateChannel && (
            <Button variant="outline" size="sm" onClick={() => void onCreateChannel()}>
              + New Channel
            </Button>
          )}
        </div>
      </>
    )
  }

  const addWiringFor = (spec: SidebarSectionSpec): AddWiring | undefined => {
    if (spec.kind !== "type") return undefined
    if (spec.streamType === "scratchpad") {
      return {
        onAdd: () => void onCreateScratchpad(),
        addTooltip: scratchpadAddMenuActions ? "New scratchpad…" : "+ New Scratchpad",
        addMenuActions: scratchpadAddMenuActions && [
          ...scratchpadAddMenuActions,
          { ...browseStreamsAction(workspaceId, collapseOnMobile, "scratchpads"), separatorBefore: true },
        ],
      }
    }
    if (spec.streamType === "channel" && onCreateChannel) {
      return { onAdd: () => void onCreateChannel(), addTooltip: "+ New Channel" }
    }
    if (spec.streamType === "doc" && onCreateDoc) {
      return { onAdd: () => void onCreateDoc(), addTooltip: "+ New Doc" }
    }
    return undefined
  }

  const quickJump = createQuickJumpCollector()

  const sectionElements = resolvedSections.map(({ section, items }) => {
    if (section.spec.kind === "quicklinks") {
      return quickLinksSlot ? <Fragment key={section.id}>{quickLinksSlot}</Fragment> : null
    }

    const presentation = sectionPresentation(section.spec)
    if (presentation.hideWhenEmpty && items.length === 0) return null

    const label = section.spec.kind === "label" ? labelsById.get(section.spec.labelId) : undefined
    if (section.spec.kind === "label" && !label) return null
    const isUnread = section.spec.kind === "unread"
    const isEmptyUnread = isUnread && items.length === 0
    const isInboxSection = isUnread
    const inboxStreamIds = isInboxSection ? items.map((item) => item.id) : []
    const inboxHeldStreamIds = isInboxSection
      ? items.filter((item) => getUnreadCount(item.id) === 0).map((item) => item.id)
      : []
    let titleContent: ReactNode = undefined
    if (label) titleContent = slotted(headerProps, `${section.id}:title`, label, () => <LabelChip label={label} />)
    else if (isUnread) {
      titleContent = slotted(headerProps, `${section.id}:title`, `${presentation.label}|${isEmptyUnread}`, () => (
        <UnreadSectionTitle label={presentation.label} quiet={isEmptyUnread} />
      ))
    }
    let titleHref = label ? `/w/${workspaceId}/labels/${label.id}` : undefined
    let titleActionLabel: string | undefined = undefined
    let filterActive = false
    if (label && boardMode) {
      filterActive = isSoleValue(selection.scopeLabelIds, label.id)
      titleHref = filterActive ? boardMode.clearAxisHref(BOARD_LABEL_PARAM) : boardMode.labelFocusHref(label.id)
      titleActionLabel = filterActive ? `Clear board filter ${label.name}` : `Filter board by ${label.name}`
    }
    const boardType = BOARD_SCOPE_STREAM_TYPES.find(
      (type) => section.spec.kind === "type" && type === section.spec.streamType
    )
    if (boardMode && boardType) {
      filterActive = isSoleValue(selection.scopeStreamTypes, boardType)
      titleHref = filterActive ? boardMode.clearAxisHref(BOARD_TYPE_PARAM) : boardMode.typeFocusHref(boardType)
      titleActionLabel = filterActive
        ? `Clear board filter ${presentation.label}`
        : `Filter board by ${presentation.label}`
    } else if (boardMode && section.spec.kind === "unread") {
      filterActive = unreadFilterOn
      titleHref = filterActive ? boardMode.clearAxisHref(BOARD_UNREAD_PARAM) : boardMode.unreadFocusHref()
      titleActionLabel = filterActive ? "Clear board unread filter" : "Filter board by unread"
    }
    const headerLabel = label ? label.name : presentation.label

    const canScopeAll =
      !!boardMode && (section.spec.kind === "smart" || section.spec.kind === "custom") && items.length > 0
    const dedupedScopeIds = canScopeAll ? Array.from(new Set(items.map(boardScopeStreamId).filter(Boolean))) : []
    const dedupedScopeIdCount = dedupedScopeIds.length
    const scopeIds = dedupedScopeIds.slice(0, MAX_BOARD_SCOPE_STREAMS)
    const scopeAllActive = canScopeAll && sameMembers(selection.scopeStreamIds, scopeIds)
    if (scopeAllActive) filterActive = true
    let scopeAllHref: string | undefined = undefined
    if (canScopeAll) {
      scopeAllHref = scopeAllActive ? boardMode.clearAxisHref(BOARD_SCOPE_PARAM) : boardMode.scopeAllHref(scopeIds)
    }
    let scopeAllTitle: string | undefined = undefined
    if (scopeAllActive) scopeAllTitle = `Clear board scope ${headerLabel}`
    else if (canScopeAll && dedupedScopeIdCount > MAX_BOARD_SCOPE_STREAMS)
      scopeAllTitle = `Scope board to the first ${MAX_BOARD_SCOPE_STREAMS} of ${dedupedScopeIdCount} streams`

    const state = getSectionState(section.id, presentation.defaultCollapse)
    const onToggle = slotted(
      headerProps,
      `${section.id}:toggle`,
      presentation.defaultCollapse,
      () => () => toggleSectionState(section.id, presentation.defaultCollapse)
    )
    const add = slotted(
      headerProps,
      `${section.id}:add`,
      section.spec.kind === "type" ? section.spec.streamType : section.spec.kind,
      () => addWiringFor(section.spec)
    )
    const moreState = getSectionState(moreKey(section.id), MORE_DEFAULT)
    const viewFilter = section.spec.kind === "unread" ? undefined : (section.filter ?? "all")
    const viewOrder = section.order ?? defaultSectionOrder(section.spec)
    const viewReverse = section.reverse ?? false
    const viewOptions: SectionViewOptions | undefined = boardMode
      ? undefined
      : slotted(headerProps, `${section.id}:view`, `${viewFilter}|${viewOrder}|${viewReverse}`, () => ({
          filter: viewFilter,
          order: viewOrder,
          orderOptions: sectionOrderOptions(section.spec),
          reverse: viewReverse,
          onChange: (change) => onSectionViewChange(section.id, change),
          settings: SECTION_SETTINGS[section.spec.kind],
        }))
    if (state !== "collapsed") {
      const { visible: rows } = sectionVisibleItems(items, {
        tiered: presentation.tiered,
        filter: viewOptions?.filter ?? "all",
        moreOpen: moreState === "open",
        isActive: (stream) => isRowActive(stream, getUnreadCount, getMentionCount),
      })
      for (const row of rows) quickJump.add(row.id)
    }
    let unreadAccessory: ReactNode = undefined
    if (isEmptyUnread) {
      unreadAccessory = ALL_CAUGHT_UP
    } else if (isInboxSection) {
      unreadAccessory = slotted(
        headerProps,
        `${section.id}:accessory`,
        `${inboxHeldStreamIds}|${inboxStreamIds}`,
        () => (
          <InboxHeaderActions
            heldCount={inboxHeldStreamIds.length}
            totalCount={inboxStreamIds.length}
            onClearRead={() => onClearInbox(inboxHeldStreamIds)}
            onClearAll={() => onClearInbox(inboxStreamIds)}
          />
        )
      )
    }

    const sectionEl = presentation.tiered ? (
      <TieredStreamSection
        sectionKey={section.id}
        label={headerLabel}
        titleContent={titleContent}
        titleHref={titleHref}
        titleActionLabel={titleActionLabel}
        onTitleNavigate={collapseOnMobile}
        scopeAllHref={scopeAllHref}
        scopeAllTitle={scopeAllTitle}
        filterAffordance={!!boardMode}
        filterActive={filterActive}
        viewOptions={viewOptions}
        icon={presentation.icon}
        items={items}
        streamsById={streamsById}
        workspaceId={workspaceId}
        activeStreamId={activeStreamId}
        getUnreadCount={getUnreadCount}
        getMentionCount={getMentionCount}
        state={state}
        onToggle={onToggle}
        moreState={moreState}
        onToggleMore={() => toggleSectionState(moreKey(section.id), MORE_DEFAULT)}
        compact={presentation.compact}
        showPreviewOnHover={presentation.showPreviewOnHover}
        onAdd={add?.onAdd}
        addTooltip={add?.addTooltip}
        addMenuActions={add?.addMenuActions}
        streamDragEnabled={streamDragEnabled}
        boardMode={boardMode}
      />
    ) : (
      <StreamSection
        label={headerLabel}
        titleContent={titleContent}
        titleHref={titleHref}
        titleActionLabel={titleActionLabel}
        onTitleNavigate={collapseOnMobile}
        scopeAllHref={scopeAllHref}
        scopeAllTitle={scopeAllTitle}
        filterAffordance={!!boardMode}
        filterActive={filterActive}
        viewOptions={viewOptions}
        icon={presentation.icon}
        items={items}
        streamsById={streamsById}
        workspaceId={workspaceId}
        activeStreamId={activeStreamId}
        getUnreadCount={getUnreadCount}
        getMentionCount={getMentionCount}
        state={isEmptyUnread ? undefined : state}
        onToggle={isEmptyUnread ? undefined : onToggle}
        moreState={moreState}
        onToggleMore={() => toggleSectionState(moreKey(section.id), MORE_DEFAULT)}
        headerAccessory={unreadAccessory}
        compact={presentation.compact}
        showPreviewOnHover={presentation.showPreviewOnHover}
        streamDragEnabled={streamDragEnabled}
        homeHintFor={isUnread ? homeHintFor : undefined}
        boardMode={boardMode}
        isInboxSection={isInboxSection}
        onClearInbox={isInboxSection ? onClearInbox : undefined}
        onInboxRowHoverChange={isInboxSection ? onInboxRowHoverChange : undefined}
        clearInboxKeyHint={isInboxSection ? clearInboxKeyHint : undefined}
      />
    )

    if (section.spec.kind === "custom") {
      const sectionId = section.spec.sectionId
      return (
        <StreamDropZone
          key={section.id}
          enabled={streamDragEnabled}
          workspaceId={workspaceId}
          onDropStream={(streamId) => handleDropIntoSection(streamId, sectionId)}
        >
          {sectionEl}
        </StreamDropZone>
      )
    }
    if (section.spec.kind === "label") {
      const labelId = section.spec.labelId
      return (
        <StreamDropZone
          key={section.id}
          enabled={streamDragEnabled}
          workspaceId={workspaceId}
          onDropStream={(streamId) => handleDropOntoLabel(streamId, labelId)}
        >
          {sectionEl}
        </StreamDropZone>
      )
    }
    return <Fragment key={section.id}>{sectionEl}</Fragment>
  })

  return (
    <SidebarLabelsProvider workspaceId={workspaceId}>
      <SidebarRowOpenersProvider>
        <SidebarQuickJumpProvider workspaceId={workspaceId} order={quickJump.ids}>
          <SidebarStreamStepShortcuts
            workspaceId={workspaceId}
            order={quickJump.order}
            activeStreamId={activeStreamId}
          />
          {quickLinksSlot && !resolvedSections.some(({ section }) => section.spec.kind === "quicklinks")
            ? quickLinksSlot
            : null}
          {sectionElements}
        </SidebarQuickJumpProvider>
      </SidebarRowOpenersProvider>
    </SidebarLabelsProvider>
  )
})

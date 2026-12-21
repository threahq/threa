import { memo, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { CircleDot, Eye, EyeOff, FolderInput, GripVertical, Plus, RotateCcw, X } from "@/components/icons"
import {
  DndContext,
  DragOverlay,
  useDndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type CollisionDetection,
} from "@dnd-kit/core"
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import {
  SIDEBAR_SECTION_KEYS,
  SIDEBAR_TYPE_SECTIONS,
  SIDEBAR_BASE_PRESETS,
  MAX_CUSTOM_SECTION_NAME_LENGTH,
  type SidebarSection,
  type SidebarSectionSpec,
  type SidebarQuickLink,
  type SidebarQuickLinkVisibility,
  type SidebarBasePreset,
  quickLinkHasActiveState,
} from "@threahq/types"
import { cn } from "@/lib/utils"
import { useSidebarConfig } from "@/hooks/use-sidebar-config"
import { useWorkspaceLabels } from "@/stores/workspace-store"
import type { CachedLabel } from "@/hooks"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { LabelChip } from "@/components/labels/label-chip"
import { QUICK_LINK_META } from "./quick-link-meta"
import { BADGE_CONFIG } from "./config"
import {
  isPristinePreset,
  moveSection,
  addSection,
  addSectionAt,
  removeSection,
  hasSection,
  sectionPresentation,
  sectionIdForSpec,
  setQuickLinkVisibility,
  moveQuickLink,
  createCustomSection,
  renameCustomSection,
  newCustomSectionId,
} from "./sidebar-config"

const PRESET_LABELS: Record<SidebarBasePreset, string> = { smart: "Smart", all: "All" }

const ADD_PREFIX = "add:"
const SECTIONS_DROPPABLE_ID = "sections-dropzone"
const QUICK_LINKS_DROPPABLE_ID = "quicklinks-dropzone"

type InsertionTarget = { index: number; rowId: string; edge: "before" | "after" }

function insertionTarget(collisions: DragEndEvent["collisions"]): InsertionTarget | undefined {
  return collisions?.[0]?.data?.insertion as InsertionTarget | undefined
}

function insertionCollision(ids: string[], listId: string): CollisionDetection {
  return (args) => {
    const { active, pointerCoordinates, droppableContainers, droppableRects } = args
    const activeIndex = ids.indexOf(String(active.id))
    let target: InsertionTarget
    if (pointerCoordinates) {
      const list = droppableContainers.find((container) => container.id === listId)?.node.current
      const hit = document.elementFromPoint(pointerCoordinates.x, pointerCoordinates.y)
      if (!list || !hit || !list.contains(hit)) return []
      let gap = ids.length
      for (let index = 0; index < ids.length; index++) {
        const rect = droppableRects.get(ids[index]!)
        if (rect && pointerCoordinates.y < rect.top + rect.height / 2) {
          gap = index
          break
        }
      }
      target = {
        index: gap - (activeIndex >= 0 && activeIndex < gap ? 1 : 0),
        rowId: ids[gap] ?? ids.at(-1) ?? listId,
        edge: gap < ids.length || ids.length === 0 ? "before" : "after",
      }
    } else if (ids.length === 0) {
      target = { index: 0, rowId: listId, edge: "before" }
    } else {
      const collision = closestCenter({
        ...args,
        droppableContainers: droppableContainers.filter((container) => ids.includes(String(container.id))),
      })[0]
      if (!collision) return []
      const index = ids.indexOf(String(collision.id))
      target = {
        index,
        rowId: String(collision.id),
        edge: activeIndex >= 0 && index > activeIndex ? "after" : "before",
      }
    }
    const id = target.rowId
    const droppableContainer = droppableContainers.find((container) => container.id === id)
    if (!droppableContainer) return []
    return [{ id, data: { droppableContainer, value: 1, insertion: target } }]
  }
}

function InsertionMarker({ rowId }: { rowId: string }) {
  const { collisions } = useDndContext()
  const target = insertionTarget(collisions)
  if (target?.rowId !== rowId) return null
  return (
    <span
      aria-hidden
      data-testid="sidebar-insertion-marker"
      data-edge={target.edge}
      data-index={target.index}
      className={cn(
        "pointer-events-none absolute inset-x-0 z-10 h-0.5 rounded-full bg-muted-foreground",
        target.edge === "before" ? "-top-0.5 -translate-y-1/2" : "-bottom-0.5 translate-y-1/2"
      )}
    />
  )
}

interface SidebarEditorDialogProps {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const SidebarEditorDialog = memo(function SidebarEditorDialog({
  workspaceId,
  open,
  onOpenChange,
}: SidebarEditorDialogProps) {
  const { config, setConfig, setBasePreset } = useSidebarConfig(workspaceId)
  const editorSectionRef = useRef<HTMLElement>(null)
  const canScroll = (element: Element) => element === editorSectionRef.current?.parentElement
  const labels = useWorkspaceLabels(workspaceId)
  const labelsById = useMemo(() => new Map(labels.map((label) => [label.id, label])), [labels])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const activePreset = isPristinePreset(config)
  const isCustomized = activePreset === null
  const sectionIds = useMemo(() => config.sections.map((s) => s.id), [config.sections])

  const addableSpecs = useMemo<SidebarSectionSpec[]>(() => {
    const specs: SidebarSectionSpec[] = []
    if (!hasSection(config, { kind: "quicklinks" })) specs.push({ kind: "quicklinks" })
    if (!hasSection(config, { kind: "unread" })) specs.push({ kind: "unread" })
    for (const bucket of SIDEBAR_SECTION_KEYS) {
      const spec: SidebarSectionSpec = { kind: "smart", bucket }
      if (!hasSection(config, spec)) specs.push(spec)
    }
    for (const streamType of SIDEBAR_TYPE_SECTIONS) {
      const spec: SidebarSectionSpec = { kind: "type", streamType }
      if (!hasSection(config, spec)) specs.push(spec)
    }
    for (const label of labels) {
      const spec: SidebarSectionSpec = { kind: "label", labelId: label.id }
      if (!hasSection(config, spec)) specs.push(spec)
    }
    return specs
  }, [config, labels])

  const handleSectionsDragEnd = (event: DragEndEvent) => {
    const { active } = event
    const target = insertionTarget(event.collisions)
    if (!target) return
    const activeId = String(active.id)

    if (activeId.startsWith(ADD_PREFIX)) {
      const specId = activeId.slice(ADD_PREFIX.length)
      const spec = addableSpecs.find((s) => sectionIdForSpec(s) === specId)
      if (!spec) return
      setConfig(addSectionAt(config, spec, target.index))
      return
    }

    const overId = config.sections[target.index]?.id
    if (overId && activeId !== overId) setConfig(moveSection(config, activeId, overId))
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange}>
      <ResponsiveDialogContent
        desktopClassName="sm:max-w-md sm:max-h-[80vh] sm:flex flex-col gap-0 p-0"
        drawerClassName="flex flex-col"
      >
        <ResponsiveDialogHeader className="border-b px-4 py-3 sm:px-6">
          <ResponsiveDialogTitle>Customize sidebar</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Drag to reorder, drag in from the tray to add, or remove anything — including Quick links.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <ResponsiveDialogBody className="space-y-5 py-5 sm:py-6">
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <EditorGroupHeading>Preset</EditorGroupHeading>
              <Button
                variant="ghost"
                size="sm"
                disabled={!isCustomized}
                onClick={() => setBasePreset(config.basePreset)}
                className="h-auto gap-1 px-1.5 py-0.5 text-xs font-medium text-muted-foreground"
              >
                <RotateCcw className="h-3 w-3" />
                Reset preset
              </Button>
            </div>
            <div role="group" aria-label="Preset" className="inline-flex gap-1 rounded-control bg-muted p-0.5">
              {SIDEBAR_BASE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={activePreset === preset}
                  onClick={() => setBasePreset(preset)}
                  className={cn(
                    "rounded-control px-3 py-1 text-xs font-medium transition-all",
                    activePreset === preset ? "bg-card text-primary" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {PRESET_LABELS[preset]}
                </button>
              ))}
            </div>
          </section>

          <section ref={editorSectionRef} className="space-y-2">
            <EditorGroupHeading>Sections</EditorGroupHeading>
            <DndContext
              sensors={sensors}
              collisionDetection={insertionCollision(sectionIds, SECTIONS_DROPPABLE_ID)}
              autoScroll={{ canScroll }}
              onDragEnd={handleSectionsDragEnd}
            >
              <SectionsList
                sections={config.sections}
                sectionIds={sectionIds}
                labelsById={labelsById}
                quickLinks={config.quickLinks}
                canScroll={canScroll}
                onRemoveSection={(id) => setConfig(removeSection(config, id))}
                onRenameCustomSection={(sectionId, name) => setConfig(renameCustomSection(config, sectionId, name))}
                onSetQuickLinkVisibility={(key, visibility) =>
                  setConfig(setQuickLinkVisibility(config, key, visibility))
                }
                onMoveQuickLink={(activeKey, overKey) => setConfig(moveQuickLink(config, activeKey, overKey))}
              />

              <EditorDragOverlay />
              <AddTray
                specs={addableSpecs}
                labelsById={labelsById}
                onAdd={(spec) => setConfig(addSection(config, spec))}
              />
            </DndContext>

            <CustomSectionCreator
              onCreate={(name) => setConfig(createCustomSection(config, newCustomSectionId(), name))}
            />
          </section>
        </ResponsiveDialogBody>

        <ResponsiveDialogFooter className="border-t px-4 py-3 sm:px-6">
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
})

function EditorGroupHeading({ children }: { children: React.ReactNode }) {
  return <h3 className="text-sm font-medium">{children}</h3>
}

function SectionsList({
  sections,
  sectionIds,
  labelsById,
  quickLinks,
  canScroll,
  onRemoveSection,
  onRenameCustomSection,
  onSetQuickLinkVisibility,
  onMoveQuickLink,
}: {
  sections: SidebarSection[]
  sectionIds: string[]
  labelsById: Map<string, CachedLabel>
  quickLinks: SidebarQuickLink[]
  canScroll: (element: Element) => boolean
  onRemoveSection: (id: string) => void
  onRenameCustomSection: (sectionId: string, name: string) => void
  onSetQuickLinkVisibility: (key: SidebarQuickLink["key"], visibility: SidebarQuickLinkVisibility) => void
  onMoveQuickLink: (activeKey: string, overKey: string) => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: SECTIONS_DROPPABLE_ID })

  if (sections.length === 0) {
    return (
      <p
        ref={setNodeRef}
        className={cn(
          "relative rounded-surface border border-dashed py-6 text-center text-sm text-muted-foreground",
          isOver && "border-muted-foreground/60 bg-muted-foreground/5"
        )}
      >
        <InsertionMarker rowId={SECTIONS_DROPPABLE_ID} />
        Empty sidebar. Drag an item from below, or reset to a preset.
      </p>
    )
  }

  return (
    <div ref={setNodeRef} className={cn("rounded-surface", isOver && "ring-2 ring-muted-foreground/40")}>
      <SortableContext items={sectionIds} strategy={verticalListSortingStrategy}>
        <ul className="space-y-1">
          {sections.map((section) => (
            <SortableSectionRow
              key={section.id}
              section={section}
              labelsById={labelsById}
              quickLinks={quickLinks}
              canScroll={canScroll}
              onRemove={() => onRemoveSection(section.id)}
              onRenameCustomSection={onRenameCustomSection}
              onSetQuickLinkVisibility={onSetQuickLinkVisibility}
              onMoveQuickLink={onMoveQuickLink}
            />
          ))}
        </ul>
      </SortableContext>
    </div>
  )
}

function SortableSectionRow({
  section,
  labelsById,
  quickLinks,
  canScroll,
  onRemove,
  onRenameCustomSection,
  onSetQuickLinkVisibility,
  onMoveQuickLink,
}: {
  section: SidebarSection
  labelsById: Map<string, CachedLabel>
  quickLinks: SidebarQuickLink[]
  canScroll: (element: Element) => boolean
  onRemove: () => void
  onRenameCustomSection: (sectionId: string, name: string) => void
  onSetQuickLinkVisibility: (key: SidebarQuickLink["key"], visibility: SidebarQuickLinkVisibility) => void
  onMoveQuickLink: (activeKey: string, overKey: string) => void
}) {
  const name = sectionDisplayName(section, labelsById)
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({ id: section.id, data: { label: name } })
  const isQuickLinks = section.spec.kind === "quicklinks"

  return (
    <li ref={setNodeRef} className={cn("relative", isDragging && "opacity-40")}>
      <InsertionMarker rowId={section.id} />
      <div
        className={cn(
          "flex items-center gap-2 rounded-control border bg-card px-2 py-1.5",
          isQuickLinks && "rounded-b-none border-b-0"
        )}
      >
        <DragHandle label={`Reorder ${name}`} attributes={attributes} listeners={listeners} />
        <div className="min-w-0 flex-1">
          <SectionRowContent section={section} labelsById={labelsById} onRenameCustomSection={onRenameCustomSection} />
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name}`}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {isQuickLinks && (
        <QuickLinksSectionBody
          quickLinks={quickLinks}
          canScroll={canScroll}
          onSetVisibility={onSetQuickLinkVisibility}
          onMove={onMoveQuickLink}
        />
      )}
    </li>
  )
}

function QuickLinksSectionBody({
  quickLinks,
  canScroll,
  onSetVisibility,
  onMove,
}: {
  quickLinks: SidebarQuickLink[]
  canScroll: (element: Element) => boolean
  onSetVisibility: (key: SidebarQuickLink["key"], visibility: SidebarQuickLinkVisibility) => void
  onMove: (activeKey: string, overKey: string) => void
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  const keys = useMemo(() => quickLinks.map((l) => l.key), [quickLinks])

  const handleDragEnd = (event: DragEndEvent) => {
    const target = insertionTarget(event.collisions)
    const overKey = target && keys[target.index]
    if (overKey && event.active.id !== overKey) onMove(String(event.active.id), overKey)
  }

  return (
    <div className="rounded-b-control border border-t-0 bg-card/50 py-1.5 pl-3 pr-2">
      <DndContext
        sensors={sensors}
        collisionDetection={insertionCollision(keys, QUICK_LINKS_DROPPABLE_ID)}
        autoScroll={{ canScroll }}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          <QuickLinksDropList>
            {quickLinks.map((link) => (
              <SortableQuickLinkRow
                key={link.key}
                link={link}
                onSetVisibility={(visibility) => onSetVisibility(link.key, visibility)}
              />
            ))}
          </QuickLinksDropList>
        </SortableContext>
        <EditorDragOverlay />
      </DndContext>
    </div>
  )
}

function QuickLinksDropList({ children }: { children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id: QUICK_LINKS_DROPPABLE_ID })
  return (
    <ul ref={setNodeRef} className="space-y-1 border-l border-border pl-3">
      {children}
    </ul>
  )
}

function SortableQuickLinkRow({
  link,
  onSetVisibility,
}: {
  link: SidebarQuickLink
  onSetVisibility: (visibility: SidebarQuickLinkVisibility) => void
}) {
  const { label, icon: Icon } = QUICK_LINK_META[link.key]
  const { attributes, listeners, setNodeRef, isDragging } = useSortable({ id: link.key, data: { label } })

  return (
    <li
      ref={setNodeRef}
      className={cn(
        "relative flex items-center gap-2 rounded-control px-2 py-1.5 hover:bg-muted/40",
        isDragging && "opacity-40"
      )}
    >
      <InsertionMarker rowId={link.key} />
      <DragHandle label={`Reorder ${label}`} attributes={attributes} listeners={listeners} />
      <span
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1.5 text-sm font-medium",
          link.visibility === "hidden" && "text-muted-foreground"
        )}
      >
        <Icon className="h-4 w-4 shrink-0" />
        <span className="truncate">{label}</span>
      </span>
      <QuickLinkVisibilityControl link={link} onSetVisibility={onSetVisibility} />
    </li>
  )
}

function QuickLinkVisibilityControl({
  link,
  onSetVisibility,
}: {
  link: SidebarQuickLink
  onSetVisibility: (visibility: SidebarQuickLinkVisibility) => void
}) {
  const { label } = QUICK_LINK_META[link.key]
  const hasActive = quickLinkHasActiveState(link.key)

  return (
    <ToggleGroup
      type="single"
      variant="outline"
      aria-label={`${label} visibility`}
      value={link.visibility}
      onValueChange={(value) => {
        if (value) onSetVisibility(value as SidebarQuickLinkVisibility)
      }}
      className="shrink-0 gap-0.5"
    >
      <ToggleGroupItem value="show" aria-label={`Show ${label}`} title={`Show ${label}`} className="h-8 w-8 p-0">
        <Eye className="h-3.5 w-3.5" />
      </ToggleGroupItem>
      {hasActive && (
        <ToggleGroupItem
          value="active"
          aria-label={`Show ${label} when active`}
          title={`Show ${label} when active`}
          className="h-8 w-8 p-0"
        >
          <CircleDot className="h-3.5 w-3.5" />
        </ToggleGroupItem>
      )}
      <ToggleGroupItem value="hidden" aria-label={`Hide ${label}`} title={`Hide ${label}`} className="h-8 w-8 p-0">
        <EyeOff className="h-3.5 w-3.5" />
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

type SortableHandle = Pick<ReturnType<typeof useSortable>, "attributes" | "listeners">

function DragHandle({
  label,
  attributes,
  listeners,
}: {
  label: string
  attributes: SortableHandle["attributes"]
  listeners: SortableHandle["listeners"]
}) {
  return (
    <button
      type="button"
      className="flex h-6 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
      aria-label={label}
      data-vaul-no-drag
      {...attributes}
      {...listeners}
    >
      <GripVertical className="h-4 w-4" />
    </button>
  )
}

function SectionRowContent({
  section,
  labelsById,
  onRenameCustomSection,
}: {
  section: SidebarSection
  labelsById: Map<string, CachedLabel>
  onRenameCustomSection: (sectionId: string, name: string) => void
}) {
  if (section.spec.kind === "label") {
    const label = labelsById.get(section.spec.labelId)
    if (!label) return <span className="truncate text-sm italic text-muted-foreground">Unavailable label</span>
    return <LabelChip label={label} />
  }
  if (section.spec.kind === "custom") {
    return (
      <CustomSectionNameInput
        sectionId={section.spec.sectionId}
        name={section.spec.name}
        onRename={onRenameCustomSection}
      />
    )
  }
  const { label, icon } = sectionPresentation(section.spec)
  const TypeIcon = section.spec.kind === "type" ? BADGE_CONFIG[section.spec.streamType].icon : null
  return (
    <span className="flex items-center gap-1.5 truncate text-sm font-medium">
      {TypeIcon ? (
        <TypeIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
      ) : (
        icon && <span aria-hidden>{icon}</span>
      )}
      {label}
    </span>
  )
}

function sectionDisplayName(section: SidebarSection, labelsById: Map<string, CachedLabel>): string {
  if (section.spec.kind === "label") return labelsById.get(section.spec.labelId)?.name ?? "label section"
  if (section.spec.kind === "custom") return section.spec.name
  return sectionPresentation(section.spec).label
}

function CustomSectionNameInput({
  sectionId,
  name,
  onRename,
}: {
  sectionId: string
  name: string
  onRename: (sectionId: string, name: string) => void
}) {
  const [value, setValue] = useState(name)
  useEffect(() => setValue(name), [name])

  const commit = () => {
    const trimmed = value.trim()
    if (!trimmed || trimmed === name) {
      setValue(name)
      return
    }
    onRename(sectionId, trimmed)
  }

  return (
    <span className="flex items-center gap-1.5">
      <FolderInput className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
        maxLength={MAX_CUSTOM_SECTION_NAME_LENGTH}
        aria-label="Section name"
        className="min-w-0 flex-1 rounded-control bg-transparent px-0.5 text-sm font-medium outline-none focus:ring-1 focus:ring-ring"
      />
    </span>
  )
}

function CustomSectionCreator({ onCreate }: { onCreate: (name: string) => void }) {
  const [name, setName] = useState("")

  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    onCreate(trimmed)
    setName("")
  }

  return (
    <div className="space-y-1.5 pt-3">
      <p className="text-xs text-muted-foreground">Create a custom section:</p>
      <div className="flex items-center gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              submit()
            }
          }}
          maxLength={MAX_CUSTOM_SECTION_NAME_LENGTH}
          placeholder="Section name…"
          aria-label="New custom section name"
          className="min-w-0 flex-1 rounded-control border bg-card px-2.5 py-1.5 text-base outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
        />
        <Button type="button" size="sm" variant="outline" onClick={submit} disabled={!name.trim()} className="shrink-0">
          <Plus className="mr-1 h-3.5 w-3.5" />
          Add section
        </Button>
      </div>
    </div>
  )
}

function AddTray({
  specs,
  labelsById,
  onAdd,
}: {
  specs: SidebarSectionSpec[]
  labelsById: Map<string, CachedLabel>
  onAdd: (spec: SidebarSectionSpec) => void
}) {
  if (specs.length === 0) {
    return <p className="pt-3 text-xs text-muted-foreground">Everything's in your sidebar.</p>
  }

  return (
    <div className="space-y-1.5 pt-3">
      <p className="text-xs text-muted-foreground">Available to add:</p>
      <ul className="flex flex-wrap gap-1.5">
        {specs.map((spec) => (
          <AddTrayChip key={sectionIdForSpec(spec)} spec={spec} labelsById={labelsById} onAdd={() => onAdd(spec)} />
        ))}
      </ul>
    </div>
  )
}

function AddTrayChip({
  spec,
  labelsById,
  onAdd,
}: {
  spec: SidebarSectionSpec
  labelsById: Map<string, CachedLabel>
  onAdd: () => void
}) {
  const name = sectionDisplayName({ id: sectionIdForSpec(spec), spec }, labelsById)
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `${ADD_PREFIX}${sectionIdForSpec(spec)}`,
    data: { label: name },
  })
  const label = spec.kind === "label" ? labelsById.get(spec.labelId) : undefined

  return (
    <li>
      <button
        ref={setNodeRef}
        type="button"
        onClick={onAdd}
        aria-label={`Add ${name}`}
        data-vaul-no-drag
        className={cn(
          "flex cursor-pointer touch-none items-center gap-1 rounded-control border border-dashed bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-solid hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing active:bg-muted active:text-foreground",
          isDragging && "opacity-50"
        )}
        {...attributes}
        {...listeners}
      >
        {label ? <LabelChip label={label} className="pointer-events-none" /> : name}
      </button>
    </li>
  )
}

function EditorDragOverlay() {
  const { active } = useDndContext()
  return createPortal(
    <DragOverlay dropAnimation={null} transition="none" style={{ pointerEvents: "none", zIndex: 100 }}>
      {active && (
        <div
          data-testid="sidebar-drag-preview"
          aria-hidden
          className="flex w-fit max-w-full items-center gap-2 rounded-control border bg-card px-2 py-1.5 text-sm font-medium shadow-md"
        >
          <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{active.data.current?.label}</span>
        </div>
      )}
    </DragOverlay>,
    document.body
  )
}

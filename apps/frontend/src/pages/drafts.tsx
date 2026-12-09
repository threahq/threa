import { useState, useCallback, useMemo, useEffect } from "react"
import { useParams, useNavigate } from "react-router-dom"
import { FileText, Hash, MessageSquare, Trash2, FileEdit, Bookmark, StickyNote, ListChecks, X } from "lucide-react"
import { toast } from "sonner"
import { CompanionModes } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { DeleteDraftConfirmDialog } from "@/components/drafts/delete-draft-confirm-dialog"
import { DraftContextMenu } from "@/components/drafts/draft-context-menu"
import { DraftActionDrawer } from "@/components/drafts/draft-action-drawer"
import type { DraftActionContext } from "@/components/drafts/draft-actions"
import { ItemList, type QuickSwitcherItem } from "@/components/quick-switcher"
import { PagePaneHeader } from "@/components/panes"
import { cn } from "@/lib/utils"
import { draftEmptyBodyLabel } from "@/lib/drafts/decryption"
import { useAllDrafts, type UnifiedDraft, type DraftType } from "@/hooks"

const TYPE_ICONS: Record<DraftType, React.ComponentType<{ className?: string }>> = {
  scratchpad: FileText,
  channel: Hash,
  dm: MessageSquare,
  thread: MessageSquare,
}

function stashedRowDescription(draft: UnifiedDraft): string | null {
  return draft.putAway && draft.isStashed ? "Stashed" : null
}

export function DraftsPage() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const navigate = useNavigate()
  const { drafts, isLoading, deleteDraft } = useAllDrafts(workspaceId ?? "")
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [draftToDelete, setDraftToDelete] = useState<UnifiedDraft | null>(null)
  const [drawerDraftId, setDrawerDraftId] = useState<string | null>(null)

  const [batchMode, setBatchMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false)

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const valid = new Set(drafts.map((draft) => draft.id))
      const next = new Set<string>()
      for (const id of prev) if (valid.has(id)) next.add(id)
      return next.size === prev.size ? prev : next
    })
  }, [drafts])

  useEffect(() => {
    setSelectedIndex((prev) => (drafts.length === 0 ? 0 : Math.min(prev, drafts.length - 1)))
  }, [drafts.length])

  const handleSelectDraft = useCallback(
    (href: string | null) => {
      if (href) {
        navigate(href)
      }
    },
    [navigate]
  )

  const handleDeleteClick = useCallback((draft: UnifiedDraft) => {
    setDraftToDelete(draft)
  }, [])

  const handleConfirmDelete = useCallback(async () => {
    if (draftToDelete) {
      const idToDelete = draftToDelete.id
      setDraftToDelete(null)
      await deleteDraft(idToDelete)
    }
  }, [draftToDelete, deleteDraft])

  const handleCancelDelete = useCallback(() => {
    setDraftToDelete(null)
  }, [])

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const enterBatchMode = useCallback(() => setBatchMode(true), [])

  const exitBatchMode = useCallback(() => {
    setBatchMode(false)
    setSelectedIds(new Set())
  }, [])

  useEffect(() => {
    if (!batchMode || bulkConfirmOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") exitBatchMode()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [batchMode, bulkConfirmOpen, exitBatchMode])

  const allSelected = drafts.length > 0 && selectedIds.size === drafts.length
  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => (prev.size === drafts.length ? new Set() : new Set(drafts.map((draft) => draft.id))))
  }, [drafts])

  const selectedCount = selectedIds.size

  const handleConfirmBulkDelete = useCallback(async () => {
    const ids = drafts.filter((draft) => selectedIds.has(draft.id)).map((draft) => draft.id)
    setBulkConfirmOpen(false)
    exitBatchMode()
    const results = await Promise.allSettled(ids.map((id) => deleteDraft(id)))
    const failed = results.filter((result) => result.status === "rejected").length
    if (failed > 0) toast.error(`Failed to delete ${failed} of ${ids.length} drafts`)
  }, [drafts, selectedIds, deleteDraft, exitBatchMode])

  const draftActionContext = useCallback(
    (draft: UnifiedDraft): DraftActionContext => ({
      contentMarkdown: draft.contentMarkdown,
      contentStatus: draft.contentStatus,
      href: draft.href ?? undefined,
      isStashed: draft.isStashed,
      onDelete: () => handleDeleteClick(draft),
    }),
    [handleDeleteClick]
  )

  const items: QuickSwitcherItem[] = useMemo(() => {
    return drafts.map((draft) => {
      let description = draft.preview
      if (draft.attachmentCount > 0) {
        const attachmentSuffix = ` [${draft.attachmentCount} 📎]`
        description = description ? `${description}${attachmentSuffix}` : attachmentSuffix
      }

      const label = draft.isStashed ? draft.preview || draftEmptyBodyLabel(draft.attachmentCount) : draft.displayName
      let icon: React.ComponentType<{ className?: string }>
      if (draft.isStashed) {
        icon = Bookmark
      } else if (draft.type === "scratchpad" && draft.companionMode === CompanionModes.OFF) {
        icon = StickyNote
      } else {
        icon = TYPE_ICONS[draft.type]
      }

      return {
        id: draft.id,
        label,
        description: stashedRowDescription(draft) ?? (draft.isStashed ? undefined : description),
        icon,
        href: draft.href ?? undefined,
        group: draft.groupLabel,
        onSelect: () => handleSelectDraft(draft.href),
        contextMenu: <DraftContextMenu context={draftActionContext(draft)} label={label} />,
        onLongPress: () => setDrawerDraftId(draft.id),
      }
    })
  }, [drafts, handleSelectDraft, draftActionContext])

  const handleSelectItem = useCallback((item: QuickSwitcherItem, withModifier: boolean) => {
    if (withModifier && item.href) {
      window.open(item.href, "_blank")
    } else {
      item.onSelect()
    }
  }, [])

  const drawerDraft = drafts.find((draft) => draft.id === drawerDraftId) ?? null

  if (!workspaceId) {
    return null
  }

  const countPill = (
    <span
      className={cn(
        "inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-full px-1.5 text-xs font-medium tabular-nums tracking-tight transition-colors",
        selectedCount > 0 ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
      )}
      aria-live="polite"
    >
      {selectedCount}
    </span>
  )

  return (
    <>
      <div className="flex h-full flex-col">
        {batchMode ? (
          <PagePaneHeader workspaceId={workspaceId}>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={exitBatchMode}
              aria-label="Cancel selection"
            >
              <X className="h-4 w-4" />
            </Button>
            {countPill}
            <span className="hidden text-sm font-medium sm:inline">selected</span>
            <div className="ml-auto flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0"
                onClick={toggleSelectAll}
                disabled={drafts.length === 0}
              >
                {allSelected ? "Deselect all" : "Select all"}
              </Button>
              <Button
                variant="destructive"
                size="sm"
                className="shrink-0"
                onClick={() => setBulkConfirmOpen(true)}
                disabled={selectedCount === 0}
                aria-label="Delete selected drafts"
              >
                <Trash2 className="h-4 w-4 sm:mr-1.5" />
                <span className="hidden sm:inline">Delete</span>
              </Button>
            </div>
          </PagePaneHeader>
        ) : (
          <PagePaneHeader
            workspaceId={workspaceId}
            back={{ to: `/w/${workspaceId}`, label: "Back to workspace" }}
            icon={<FileEdit className="h-5 w-5 shrink-0 text-muted-foreground" />}
            title="Drafts"
          >
            {!isLoading && drafts.length > 0 && (
              <Button variant="ghost" size="sm" onClick={enterBatchMode} aria-label="Select drafts">
                <ListChecks className="h-4 w-4 sm:mr-1.5" />
                <span className="hidden sm:inline">Select</span>
              </Button>
            )}
          </PagePaneHeader>
        )}
        <main
          className="flex-1 overflow-hidden"
          onKeyDown={(e) => {
            if (drafts.length === 0 || batchMode) return

            const isMod = e.metaKey || e.ctrlKey

            switch (e.key) {
              case "ArrowDown":
                e.preventDefault()
                setSelectedIndex((prev) => Math.min(prev + 1, drafts.length - 1))
                break
              case "ArrowUp":
                e.preventDefault()
                setSelectedIndex((prev) => Math.max(prev - 1, 0))
                break
              case "Enter": {
                e.preventDefault()
                const item = items[selectedIndex]
                if (item) handleSelectItem(item, isMod)
                break
              }
            }
          }}
          tabIndex={batchMode ? -1 : 0}
        >
          <ItemList
            items={items}
            isLoading={isLoading}
            selectedIndex={selectedIndex}
            onSelectIndex={setSelectedIndex}
            onSelectItem={handleSelectItem}
            selection={batchMode ? { enabled: true, selectedIds, onToggle: toggleSelect } : undefined}
            emptyMessage="No drafts"
          />
        </main>
      </div>

      {drawerDraft && (
        <DraftActionDrawer
          open={drawerDraftId !== null}
          onOpenChange={(open) => !open && setDrawerDraftId(null)}
          context={draftActionContext(drawerDraft)}
          label={drawerDraft.isStashed ? drawerDraft.groupLabel : drawerDraft.displayName}
          preview={drawerDraft.preview || undefined}
        />
      )}

      <DeleteDraftConfirmDialog
        open={!!draftToDelete}
        onOpenChange={(open) => !open && handleCancelDelete()}
        onConfirm={handleConfirmDelete}
      />

      <DeleteDraftConfirmDialog
        open={bulkConfirmOpen}
        onOpenChange={setBulkConfirmOpen}
        onConfirm={handleConfirmBulkDelete}
        count={selectedCount}
      />
    </>
  )
}

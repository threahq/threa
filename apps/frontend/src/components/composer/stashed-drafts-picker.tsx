import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import { FileEdit, FilePlus, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { useNavigate } from "react-router-dom"
import { requestConversationReplyOpen } from "@/stores/conversation-reply-open-store"
import { Button } from "@/components/ui/button"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { DeleteDraftConfirmDialog } from "@/components/drafts/delete-draft-confirm-dialog"
import { draftEmptyBodyLabel, draftInlineText, draftPreviewStatusLabel } from "@/lib/drafts/decryption"
import { formatRelativeTime } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { useInputMode } from "@/hooks/use-input-mode"
import { composerPopoverAlign, useComposerActionSide } from "@/hooks/use-composer-action-side"
import { keepEditorFocusProps } from "@/lib/keep-editor-focus"
import { usePreferencesOptional } from "@/contexts"
import { formatKeyBinding, getEffectiveKeyBinding } from "@/lib/keyboard-shortcuts"
import { useRegisterStashedDraftsOpen, useStashedDraftsBridge } from "./stashed-drafts-open-context"
import { useComposerAnchor } from "./use-composer-anchor"
import type { CachedDraft, DraftPreview, StashedDraftRowOrigin } from "@/hooks"
import { RESTORE_REFUSAL_MESSAGE, type DraftRestoreResult } from "@/lib/drafts/restore-refusal"

export interface StashedDraftsPickerProps {
  workspaceId: string
  drafts: CachedDraft[]
  previewById?: Map<string, DraftPreview>
  originById?: Map<string, StashedDraftRowOrigin>
  canStashCurrent: boolean
  onStashCurrent: () => void
  onRestore: (id: string) => void | Promise<DraftRestoreResult | void>
  onDelete: (id: string) => void
  onOpenChange?: (open: boolean) => void
  controlsDisabled?: boolean
  size?: "compact" | "fab"
}

function rowHint(origin: StashedDraftRowOrigin | undefined, preview?: string): string | undefined {
  if (!origin || origin.tier !== "borrowed") return undefined
  const lead = preview !== undefined ? `${preview} — from ${origin.label}.` : `From ${origin.label}.`
  if (origin.openHref) {
    return origin.openCarriesDraft
      ? `${lead} Opens in its own composer.`
      : `${lead} Opens the conversation — pick the draft up from its pile there.`
  }
  const takeOver = origin.checkedOutElsewhere ? " Open in another composer — picking it takes it over." : ""
  return `${lead}${takeOver} Picking it changes where this composer files.`
}

function isPreviewSettled(draft: CachedDraft, previewById?: Map<string, DraftPreview>): boolean {
  if (draft.ciphertext == null) return true
  return previewById?.get(draft.id)?.status === "ready"
}

function rowPreview(draft: CachedDraft, previewById?: Map<string, DraftPreview>): string {
  const preview = previewById?.get(draft.id)
  if (!preview) return draftInlineText(draft.contentJson) || draftEmptyBodyLabel(draft.attachments?.length ?? 0)
  if (preview.status !== "ready") return draftPreviewStatusLabel(preview.status)
  return preview.text || draftEmptyBodyLabel(preview.attachmentCount)
}

export function StashedDraftsPicker({
  workspaceId,
  drafts,
  previewById,
  originById,
  canStashCurrent,
  onStashCurrent,
  onRestore,
  onDelete,
  onOpenChange,
  controlsDisabled = false,
  size = "compact",
}: StashedDraftsPickerProps) {
  const [open, setOpen] = useState(false)
  const [restorePresentation, setRestorePresentation] = useState<{
    drafts: CachedDraft[]
    previewById?: Map<string, DraftPreview>
    originById?: Map<string, StashedDraftRowOrigin>
  } | null>(null)
  const restorePendingRef = useRef(false)
  const handleOpenChange = useCallback((next: boolean) => {
    if (next) setRestorePresentation(null)
    setOpen(next)
  }, [])
  useEffect(() => onOpenChange?.(open), [open, onOpenChange])
  const [deleteRequest, setDeleteRequest] = useState<{ id: string; viaKey: boolean } | null>(null)
  const returnRowIdRef = useRef<string | null>(null)
  const bridge = useStashedDraftsBridge()
  const { setTriggerRef, anchor } = useComposerAnchor(open)
  const contentRef = useRef<HTMLDivElement>(null)
  const suppressCloseFocusRef = useRef(false)

  const openFromShortcut = useCallback(() => handleOpenChange(true), [handleOpenChange])
  useRegisterStashedDraftsOpen(openFromShortcut)

  const keyboardShortcuts = usePreferencesOptional()?.preferences?.keyboardShortcuts ?? {}
  const stashBinding = getEffectiveKeyBinding("draftStash", keyboardShortcuts)
  const stashBindingLabel = stashBinding ? formatKeyBinding(stashBinding) : null
  const isTouch = useInputMode() === "touch"
  const actionSide = useComposerActionSide()
  const presentedDrafts = restorePresentation?.drafts ?? drafts
  const presentedPreviewById = restorePresentation?.previewById ?? previewById
  const presentedOriginById = restorePresentation?.originById ?? originById
  const count = presentedDrafts.length
  const now = useMemo(() => new Date(), [open])

  const handleStashCurrent = useCallback(() => {
    onStashCurrent()
    setOpen(false)
  }, [onStashCurrent])

  const handleRestore = useCallback(
    async (id: string) => {
      if (restorePendingRef.current) return
      restorePendingRef.current = true
      setRestorePresentation({
        drafts: [...drafts],
        previewById: previewById ? new Map(previewById) : undefined,
        originById: originById ? new Map(originById) : undefined,
      })
      let result: Awaited<ReturnType<typeof onRestore>>
      try {
        result = await onRestore(id)
      } catch (err) {
        restorePendingRef.current = false
        setRestorePresentation(null)
        console.error("[stash] restore threw", err)
        toast.error("That draft could not be restored here.")
        return
      }
      restorePendingRef.current = false
      if (result && !result.ok) {
        setRestorePresentation(null)
        toast.error(RESTORE_REFUSAL_MESSAGE[result.reason])
        return
      }
      setOpen(false)
      suppressCloseFocusRef.current = true
      const focusComposer = bridge?.focusComposer
      if (focusComposer) setTimeout(() => focusComposer(), 0)
    },
    [onRestore, bridge, drafts, previewById, originById]
  )

  const navigate = useNavigate()
  const handleOpenElsewhere = useCallback(
    (href: string, conversationId: string | null) => {
      setOpen(false)
      navigate(href)
      if (conversationId) requestConversationReplyOpen(workspaceId, conversationId)
    },
    [navigate, workspaceId]
  )

  const requestDelete = useCallback((id: string, viaKey: boolean) => {
    returnRowIdRef.current = id
    setOpen(false)
    setDeleteRequest({ id, viaKey })
  }, [])

  const confirmDelete = useCallback(() => {
    if (!deleteRequest) return
    const index = drafts.findIndex((draft) => draft.id === deleteRequest.id)
    returnRowIdRef.current = (drafts[index + 1] ?? drafts[index - 1])?.id ?? null
    onDelete(deleteRequest.id)
  }, [deleteRequest, drafts, onDelete])

  const returnFromDeleteConfirm = useCallback(
    (event: Event) => {
      if (isTouch || deleteRequest) return
      event.preventDefault()
      if (returnRowIdRef.current) handleOpenChange(true)
      else bridge?.focusComposer?.()
    },
    [isTouch, deleteRequest, handleOpenChange, bridge]
  )

  const handleContentKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      const rowId = (e.target as HTMLElement).closest<HTMLElement>("[data-draft-row]")?.dataset.draftRow
      if (rowId && e.repeat && (e.key === "Enter" || e.key === "Delete")) {
        e.preventDefault()
        return
      }
      if (e.key === "Delete") {
        if (!rowId) return
        e.preventDefault()
        requestDelete(rowId, true)
        return
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
      const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-draft-row]"))
      if (rows.length === 0) return
      e.preventDefault()
      const idx = rows.indexOf(document.activeElement as HTMLButtonElement)
      const step = e.key === "ArrowDown" ? 1 : -1
      const next = idx === -1 && step === -1 ? rows.length - 1 : (idx + step + rows.length) % rows.length
      rows[next]?.focus()
    },
    [requestDelete]
  )

  const triggerSizeClass = size === "fab" ? "h-[30px] w-[30px] rounded-md bg-background shadow-md" : "h-7 w-7"
  const triggerIconClass = size === "fab" ? "h-4 w-4" : "h-3.5 w-3.5"

  return (
    <>
      <Popover open={open} onOpenChange={handleOpenChange}>
        {anchor && <PopoverAnchor virtualRef={{ current: anchor }} />}
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                ref={setTriggerRef}
                type="button"
                variant={size === "fab" ? "outline" : "ghost"}
                size="icon"
                aria-label={count > 0 ? `Drafts (${count} saved)` : "Drafts"}
                className={cn("relative shrink-0 p-0", triggerSizeClass)}
                disabled={controlsDisabled}
                onPointerDown={size === "fab" ? (e) => e.preventDefault() : undefined}
              >
                <FileEdit className={triggerIconClass} />
                {count > 0 && (
                  <span
                    className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-muted-foreground/60 pointer-events-none"
                    aria-hidden
                  />
                )}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">
            Drafts
          </TooltipContent>
        </Tooltip>

        <PopoverContent
          ref={contentRef}
          align={composerPopoverAlign(actionSide)}
          side="top"
          sideOffset={8}
          className="w-80 p-0"
          {...keepEditorFocusProps(isTouch)}
          onKeyDown={handleContentKeyDown}
          onCloseAutoFocus={(e) => {
            if (isTouch || suppressCloseFocusRef.current) e.preventDefault()
            suppressCloseFocusRef.current = false
          }}
          onOpenAutoFocus={(e) => {
            const returnRowId = returnRowIdRef.current
            returnRowIdRef.current = null
            if (isTouch) {
              e.preventDefault()
              return
            }
            const rows = Array.from(contentRef.current?.querySelectorAll<HTMLButtonElement>("[data-draft-row]") ?? [])
            const row = rows.find((candidate) => candidate.dataset.draftRow === returnRowId) ?? rows[0]
            if (row) {
              e.preventDefault()
              row.focus()
            }
          }}
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b">
            <p className="text-sm font-medium">
              Drafts
              {count > 0 && <span className="text-muted-foreground font-normal ml-1.5">({count})</span>}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 gap-1 text-xs"
              onClick={handleStashCurrent}
              disabled={!canStashCurrent}
            >
              <FilePlus className="h-3.5 w-3.5" />
              <span>Save current</span>
              {!isTouch && stashBindingLabel && <span className="text-muted-foreground ml-1">{stashBindingLabel}</span>}
            </Button>
          </div>

          {presentedDrafts.length === 0 ? (
            <div className="px-3 py-6 text-center text-xs text-muted-foreground">
              {isTouch || !stashBindingLabel ? (
                <>
                  No saved drafts yet. {isTouch ? "Tap" : "Use"} "Save current" to stash what you're typing and start
                  fresh.
                </>
              ) : (
                <>
                  No saved drafts yet. Press <span className="font-medium text-foreground">{stashBindingLabel}</span> to
                  stash what you're typing and start fresh.
                </>
              )}
            </div>
          ) : (
            <ul className="max-h-64 overflow-y-auto py-1" role="list">
              {presentedDrafts.map((draft, index) => {
                const preview = rowPreview(draft, presentedPreviewById)
                const attachmentCount = draft.attachments?.length ?? 0
                const origin = presentedOriginById?.get(draft.id)
                const isBorrowed = origin?.tier === "borrowed"
                const startsBorrowedGroup =
                  isBorrowed &&
                  (index === 0 || presentedOriginById?.get(presentedDrafts[index - 1]!.id)?.tier !== "borrowed")
                return (
                  <Fragment key={draft.id}>
                    {startsBorrowedGroup && (
                      <li
                        role="presentation"
                        data-testid="stashed-drafts-borrowed-separator"
                        className="flex items-center gap-2 px-3 pt-2 pb-1"
                      >
                        <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                          From elsewhere
                        </span>
                        <span className="h-px flex-1 bg-border" aria-hidden />
                      </li>
                    )}
                    <li className="group/row reveal-host">
                      <div className="flex items-start gap-2 px-3 py-2 hover:bg-muted/60 focus-within:bg-muted/60">
                        <button
                          type="button"
                          data-draft-row={draft.id}
                          aria-keyshortcuts="Delete"
                          // eslint-disable-next-line threa/no-button-navigation -- frozen: one row button restores here or opens the draft's conversation elsewhere; a Link would change the row markup (deferred)
                          onClick={() =>
                            origin?.openHref
                              ? handleOpenElsewhere(origin.openHref, origin.openConversationId ?? null)
                              : void handleRestore(draft.id)
                          }
                          title={rowHint(origin)}
                          aria-label={rowHint(origin, preview)}
                          className="flex-1 min-w-0 text-left focus:outline-none"
                        >
                          <p
                            className={cn(
                              "text-sm leading-5 line-clamp-2 break-words",
                              !isPreviewSettled(draft, presentedPreviewById) && "min-h-10"
                            )}
                          >
                            {preview}
                          </p>
                          <p className="mt-0.5 flex items-baseline gap-1.5 h-4 text-[11px] leading-4 text-muted-foreground">
                            {isBorrowed && (
                              <>
                                <span data-draft-origin className="min-w-0 truncate">
                                  {origin.label}
                                </span>
                                <span className="shrink-0" aria-hidden>
                                  ·
                                </span>
                              </>
                            )}
                            <span className="shrink-0">
                              {formatRelativeTime(new Date(draft.clientUpdatedAt), now, undefined, { terse: true })}
                              {attachmentCount > 0 && <span className="ml-1.5">· {attachmentCount} 📎</span>}
                            </span>
                            {origin?.openHref ? (
                              <span data-draft-opens-elsewhere className="shrink-0 truncate">
                                · opens there
                              </span>
                            ) : (
                              origin?.checkedOutElsewhere && (
                                <span data-draft-open-elsewhere className="shrink-0 truncate">
                                  · open elsewhere
                                </span>
                              )
                            )}
                          </p>
                        </button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Delete saved draft"
                          className="h-7 w-7 shrink-0 reveal-actions"
                          onClick={(e) => {
                            e.stopPropagation()
                            requestDelete(draft.id, false)
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </li>
                  </Fragment>
                )
              })}
            </ul>
          )}
        </PopoverContent>
      </Popover>

      <DeleteDraftConfirmDialog
        open={deleteRequest !== null}
        onOpenChange={(o) => !o && setDeleteRequest(null)}
        onConfirm={confirmDelete}
        onCloseAutoFocus={returnFromDeleteConfirm}
        focusConfirm={deleteRequest?.viaKey}
      />
    </>
  )
}

import { useEffect, useMemo, useState } from "react"
import { LoaderCircle, Search } from "@/components/icons"
import { Link } from "react-router-dom"
import { Checkbox } from "@/components/ui/checkbox"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { useIsOnline } from "@/components/layout/connection-status"
import { rankMatches } from "@/lib/match-score"
import { FadeScroll } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import { LabelGlyph } from "./label-chip"
import { useAssignLabel, useLabelsView, useResourceLabelAssignments, useUnassignLabel, type CachedLabel } from "@/hooks"
import type { LabelableResourceType } from "@threahq/types"

interface LabelPickerProps {
  workspaceId: string
  resourceType: LabelableResourceType
  resourceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

const LOADING_DELAY_MS = 300

function NoLabelsYet({ workspaceId }: { workspaceId: string }) {
  return (
    <span className="text-sm text-muted-foreground">
      No labels yet.{" "}
      <Link to={`/w/${workspaceId}/labels`} className="font-medium text-foreground underline">
        Create one
      </Link>
    </span>
  )
}

function LabelRow({
  label,
  checked,
  disabled,
  pending,
  onToggle,
}: {
  label: CachedLabel
  checked: boolean
  disabled: boolean
  pending: boolean
  onToggle: (label: CachedLabel) => void
}) {
  const id = `label-option-${label.id}`
  const [showSpinner, setShowSpinner] = useState(false)

  useEffect(() => {
    if (!pending) {
      setShowSpinner(false)
      return
    }
    const timer = setTimeout(() => setShowSpinner(true), LOADING_DELAY_MS)
    return () => clearTimeout(timer)
  }, [pending])

  return (
    <div
      className={cn(
        "flex items-center gap-3 rounded-control px-2 transition-colors",
        disabled ? "opacity-50" : "hover:bg-row-hover active:bg-muted"
      )}
    >
      {showSpinner ? (
        <LoaderCircle
          role="status"
          aria-label="Saving"
          className="h-4 w-4 shrink-0 animate-spin text-muted-foreground"
        />
      ) : (
        <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={() => onToggle(label)} />
      )}
      <label
        htmlFor={id}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2.5 py-2.5 text-sm",
          disabled ? "cursor-not-allowed" : "cursor-pointer"
        )}
      >
        <LabelGlyph label={label} className="h-5 w-5 text-xs" fallback="tag" />
        <span className="min-w-0 flex-1 truncate">{label.name}</span>
      </label>
    </div>
  )
}

export function LabelPicker({ workspaceId, resourceType, resourceId, open, onOpenChange }: LabelPickerProps) {
  const isOnline = useIsOnline()
  const { myLabels } = useLabelsView(workspaceId)
  const { myLabelIds } = useResourceLabelAssignments(workspaceId, resourceType, resourceId)
  const assign = useAssignLabel(workspaceId)
  const unassign = useUnassignLabel(workspaceId)
  const [query, setQuery] = useState("")
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set())

  const toggle = (label: CachedLabel) => {
    const labelId = label.id
    setPendingIds((prev) => new Set(prev).add(labelId))
    const onSettled = () =>
      setPendingIds((prev) => {
        const next = new Set(prev)
        next.delete(labelId)
        return next
      })
    const mutation = myLabelIds.has(labelId) ? unassign : assign
    mutation.mutate({ labelId, resourceType, resourceId }, { onSettled })
  }

  const filtered = useMemo(
    () => rankMatches(myLabels, query.trim(), (label) => ({ labels: [label.name] })),
    [myLabels, query]
  )

  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} disableSnapPoints>
      <ResponsiveDialogContent
        desktopClassName="sm:max-w-sm gap-0 p-0"
        drawerClassName="flex max-h-[80dvh] flex-col gap-0 pb-[env(safe-area-inset-bottom)]"
      >
        <ResponsiveDialogHeader className="px-4 py-3 text-left">
          <ResponsiveDialogTitle className="text-base">Labels</ResponsiveDialogTitle>
          <ResponsiveDialogDescription className="sr-only">
            Apply or remove labels for this {resourceType}.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        {myLabels.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <NoLabelsYet workspaceId={workspaceId} />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b px-4 py-2.5">
              <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search labels…"
                aria-label="Search labels"
                className="w-full bg-transparent text-base outline-hidden placeholder:text-muted-foreground sm:text-sm"
              />
            </div>
            <FadeScroll className="max-h-[min(60vh,360px)] min-h-0 flex-1 overscroll-contain p-2">
              {filtered.length === 0 ? (
                <p className="px-2 py-6 text-center text-sm text-muted-foreground">No labels found.</p>
              ) : (
                filtered.map((label) => (
                  <LabelRow
                    key={label.id}
                    label={label}
                    checked={myLabelIds.has(label.id)}
                    disabled={!isOnline}
                    pending={pendingIds.has(label.id)}
                    onToggle={toggle}
                  />
                ))
              )}
            </FadeScroll>
          </div>
        )}

        {!isOnline && (
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            You're offline. Labels need a live connection.
          </p>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

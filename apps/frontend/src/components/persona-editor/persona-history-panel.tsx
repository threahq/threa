import { useState } from "react"
import { History, RotateCcw } from "@/components/icons"
import { toast } from "sonner"
import type { PersonaConfigPatch, PersonaConfigRevision, PersonaKind } from "@threahq/types"
import { ApiError } from "@/api/client"
import type { PersonaCustomConflict, PersonaOverrideConflict } from "@/api"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogTrigger,
} from "@/components/ui/responsive-dialog"
import { useActors } from "@/hooks/use-actors"
import { useRestoreRevision, useRevisions, useUpdatePersonaOverride } from "@/hooks/use-personas"
import { formatFullDateTime, formatRelativeTime } from "@/lib/dates"
import { changedPatchFields, PERSONA_FIELD_LABELS } from "./persona-form"
import { RULED_ROWS } from "@/components/ui/ruled-rows"

interface PersonaHistoryPanelProps {
  workspaceId: string
  personaId: string
  kind: PersonaKind
  expectedUpdatedAt: string | null
  onOverrideConflict: (current: PersonaOverrideConflict | PersonaCustomConflict | null) => void
}

function changeSummary(patch: PersonaConfigPatch, prevPatch: PersonaConfigPatch): string {
  const fields = changedPatchFields(prevPatch, patch)
  if (fields.length === 0) return "No field changes"
  return `Changed: ${fields.map((field) => PERSONA_FIELD_LABELS[field]).join(", ")}`
}

interface PersonaRevisionRowProps {
  revision: PersonaConfigRevision
  prevPatch: PersonaConfigPatch
  isCurrent: boolean
  who: string
  restorePending: boolean
  onRestore: (revision: PersonaConfigRevision) => void
}

function PersonaRevisionRow({
  revision,
  prevPatch,
  isCurrent,
  who,
  restorePending,
  onRestore,
}: PersonaRevisionRowProps) {
  const createdAt = new Date(revision.createdAt)
  return (
    <li className="py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">Version {revision.version}</span>
        </div>
        {isCurrent && <span className="text-xs text-muted-foreground">Current</span>}
        {!isCurrent && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={restorePending}
                aria-label={`Restore version ${revision.version}`}
              >
                <RotateCcw className="mr-1 h-3 w-3" />
                Restore
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Restore version {revision.version}?</AlertDialogTitle>
                <AlertDialogDescription>
                  Makes this version the persona&apos;s active configuration. It&apos;s saved as a new revision, so the
                  current one stays in history.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => onRestore(revision)}>Restore</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      <p className="mt-1 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span>{who}</span>
        <time dateTime={revision.createdAt} title={formatFullDateTime(createdAt)}>
          {formatRelativeTime(createdAt)}
        </time>
      </p>
      <p className="mt-1 text-xs">{changeSummary(revision.patch, prevPatch)}</p>
    </li>
  )
}

function PersonaDefaultRow({
  isCurrent,
  restorePending,
  onRestore,
}: {
  isCurrent: boolean
  restorePending: boolean
  onRestore: () => void
}) {
  return (
    <li className="py-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">Built-in default</span>
        </div>
        {isCurrent && <span className="text-xs text-muted-foreground">Current</span>}
        {!isCurrent && (
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={restorePending}
                aria-label="Restore built-in defaults"
              >
                <RotateCcw className="mr-1 h-3 w-3" />
                Restore
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Restore built-in defaults?</AlertDialogTitle>
                <AlertDialogDescription>
                  Removes this workspace&apos;s customizations and returns the persona to its built-in configuration.
                  Your earlier versions stay in history.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={onRestore}>Restore defaults</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">The persona&apos;s built-in configuration.</p>
    </li>
  )
}

export function PersonaHistoryPanel({
  workspaceId,
  personaId,
  kind,
  expectedUpdatedAt,
  onOverrideConflict,
}: PersonaHistoryPanelProps) {
  const [open, setOpen] = useState(false)
  const { getActorName } = useActors(workspaceId)
  const revisionsQuery = useRevisions(workspaceId, personaId, { enabled: open })
  const restore = useRestoreRevision(workspaceId, personaId, kind)
  const resetToDefault = useUpdatePersonaOverride(workspaceId, personaId)
  const revisions = revisionsQuery.data ?? []
  const atDefault = kind === "builtin" && expectedUpdatedAt === null
  const restorePending = restore.isPending || resetToDefault.isPending

  const handleCommitError = (error: unknown, notFoundMessage: string) => {
    if (ApiError.isApiError(error) && error.code === "PERSONA_OVERRIDE_CONFLICT") {
      onOverrideConflict((error.details?.current ?? null) as PersonaOverrideConflict | PersonaCustomConflict | null)
      setOpen(false)
      return
    }
    if (ApiError.isApiError(error) && error.code === "PERSONA_REVISION_INCOMPATIBLE") {
      toast.error("This revision is out of date and can no longer be restored.")
      return
    }
    toast.error(error instanceof Error ? error.message : notFoundMessage)
  }

  const handleRestore = (revision: PersonaConfigRevision) => {
    if (restorePending) return
    restore.mutate(
      { revisionId: revision.id, patch: revision.patch, expectedUpdatedAt },
      {
        onSuccess: () => setOpen(false),
        onError: (error) => handleCommitError(error, "Failed to restore revision"),
      }
    )
  }

  const handleResetToDefault = () => {
    if (restorePending) return
    resetToDefault.mutate(
      { patch: {}, expectedUpdatedAt },
      {
        onSuccess: () => setOpen(false),
        onError: (error) => handleCommitError(error, "Failed to restore defaults"),
      }
    )
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={setOpen}>
      <ResponsiveDialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground">
          <History className="mr-1 h-3.5 w-3.5" />
          History
        </Button>
      </ResponsiveDialogTrigger>
      <ResponsiveDialogContent className="flex max-h-[80vh] flex-col sm:max-w-lg">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Revision history</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Earlier versions, newest first. Restoring makes one current and keeps the rest in history.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody className="py-2">
          {revisionsQuery.isLoading && <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>}
          {!revisionsQuery.isLoading && (
            <ul className={RULED_ROWS}>
              {revisions.map((revision, index) => (
                <PersonaRevisionRow
                  key={revision.id}
                  revision={revision}
                  prevPatch={revisions[index + 1]?.patch ?? {}}
                  isCurrent={!atDefault && index === 0}
                  who={getActorName(revision.createdById, revision.createdByKind === "persona" ? "persona" : "user")}
                  restorePending={restorePending}
                  onRestore={handleRestore}
                />
              ))}
              {kind === "builtin" && (
                <PersonaDefaultRow
                  isCurrent={atDefault}
                  restorePending={restorePending}
                  onRestore={handleResetToDefault}
                />
              )}
            </ul>
          )}
        </ResponsiveDialogBody>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

import { useId, useState, type ReactNode } from "react"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { SETTING_CONTROL_HEIGHT, ScrollEdgeShadows, SettingFieldError } from "@/components/settings/setting-primitives"
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import { useScrollEdges } from "@/hooks/use-scroll-edges"
import {
  ADMIN_API_KEY_MAX_EXPIRY_DAYS,
  API_KEY_NAME_MAX_LENGTH,
  CURRENT_API_VERSION,
  WORKSPACE_PERMISSIONS,
  adminApiKeyExpiryViolation,
  adminApiKeyMaxExpiry,
  apiKeyEligibleScopes,
  isApiKeyAdminScope,
  isApiKeyEligibleScope,
  type ApiKeyKind,
  type CreateApiKeyInput,
  type UserApiKey,
  type WorkspacePermissionSlug,
} from "@threahq/types"
import { ApiKeyVersionControl } from "./api-key-version-control"
import { ApiKeyPermissionPicker } from "./api-key-permission-picker"
import { eligibleCount } from "./api-key-scopes"

export const SCOPE_LABELS: Record<string, string> = Object.fromEntries(
  WORKSPACE_PERMISSIONS.map((p) => [p.slug, p.name])
)

const COPY_SUFFIX = " (copy)"

interface ApiKeyDraft {
  name: string
  scopes: ReadonlySet<WorkspacePermissionSlug>
  apiVersion?: string | null
  droppedScopes: readonly WorkspacePermissionSlug[]
  expiresOn?: string
}

export const NEW_API_KEY_DRAFT: ApiKeyDraft = { name: "", scopes: new Set(), droppedScopes: [] }

export function draftFromKey(kind: ApiKeyKind, key: Pick<UserApiKey, "name" | "scopes" | "apiVersion">): ApiKeyDraft {
  return {
    name: key.name.slice(0, API_KEY_NAME_MAX_LENGTH - COPY_SUFFIX.length) + COPY_SUFFIX,
    scopes: new Set(key.scopes.filter((scope) => isApiKeyEligibleScope(kind, scope))),
    apiVersion: key.apiVersion,
    droppedScopes: key.scopes.filter((scope) => !isApiKeyEligibleScope(kind, scope)),
  }
}

function toLocalDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function fromLocalDate(value: string): Date | null {
  const date = new Date(`${value}T00:00:00`)
  return Number.isNaN(date.getTime()) ? null : date
}

export function holdsAdminScope(scopes: Iterable<WorkspacePermissionSlug>): boolean {
  return [...scopes].some(isApiKeyAdminScope)
}

function adminExpiryFromDraft(draft: ApiKeyDraft, now: Date): Date | null {
  const expiresAt = draft.expiresOn ? fromLocalDate(draft.expiresOn) : null
  if (!expiresAt || expiresAt.getTime() <= now.getTime()) return null
  return adminApiKeyExpiryViolation(draft.scopes, expiresAt, now) ? null : expiresAt
}

export const API_KEY_DIALOG_DESKTOP_CLASS = "max-w-xl sm:flex sm:flex-col sm:gap-0 sm:overflow-hidden sm:p-0"
export const API_KEY_DIALOG_HEADER_CLASS = "sm:px-6 sm:pb-4 sm:pt-6"
export const API_KEY_DIALOG_FOOTER_CLASS = "sm:items-center sm:px-6 sm:py-4"

export function ApiKeyDialogBody({ children }: { children: ReactNode }) {
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(body)
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <ResponsiveDialogBody ref={setBody} className="min-h-0 space-y-5 pb-5 pt-1 sm:pt-2">
        {children}
      </ResponsiveDialogBody>
      <ScrollEdgeShadows {...edges} />
    </div>
  )
}

export function PermissionCount({ kind, scopes }: { kind: ApiKeyKind; scopes: ReadonlySet<string> }) {
  return (
    <p aria-live="polite" className="text-sm text-muted-foreground max-sm:text-center sm:mr-auto">
      {eligibleCount(kind, scopes)} of {apiKeyEligibleScopes(kind).length} permissions
    </p>
  )
}

function createInputFromDraft(draft: ApiKeyDraft, now: Date): CreateApiKeyInput | null {
  const name = draft.name.trim()
  if (!name || draft.scopes.size === 0) return null
  const input: CreateApiKeyInput = { name, scopes: [...draft.scopes], apiVersion: draft.apiVersion }
  if (!holdsAdminScope(draft.scopes)) return input
  const expiresAt = adminExpiryFromDraft(draft, now)
  return expiresAt ? { ...input, expiresAt: expiresAt.toISOString() } : null
}

export function useApiKeyCreateForm<TCreated extends { key: { name: string }; value: string }>({
  create,
  onCreated,
}: {
  create: (input: CreateApiKeyInput) => Promise<TCreated>
  onCreated: (created: TCreated) => void
}) {
  const [draft, setDraft] = useState<ApiKeyDraft | null>(null)
  const mutation = useActionMutation({
    mutationFn: create,
    showResult: (created) => {
      setDraft(null)
      onCreated(created)
    },
  })

  const open = (next: ApiKeyDraft) => {
    mutation.reset()
    setDraft(next)
  }

  const form: ApiKeyCreateFormState | null = draft && {
    draft,
    onDraftChange: (next) => {
      if (mutation.isError) mutation.reset()
      setDraft(next)
    },
    isPending: mutation.isPending,
    error: mutation.error,
    onCancel: () => setDraft(null),
    onCreate: (input) => mutation.mutate(input),
  }

  return { isPending: mutation.isPending, open, form }
}

interface ApiKeyCreateFormState {
  draft: ApiKeyDraft
  onDraftChange: (draft: ApiKeyDraft) => void
  isPending: boolean
  error: Error | null
  onCancel: () => void
  onCreate: (input: CreateApiKeyInput) => void
}

interface ApiKeyCreateDialogProps {
  kind: ApiKeyKind
  grantableAdminScopes: readonly WorkspacePermissionSlug[]
  form: ApiKeyCreateFormState | null
  nameLabel: string
  namePlaceholder: string
}

export function ApiKeyCreateDialog({
  kind,
  grantableAdminScopes,
  form,
  nameLabel,
  namePlaceholder,
}: ApiKeyCreateDialogProps) {
  return (
    <ResponsiveDialog
      open={form !== null}
      onOpenChange={(open) => !open && form && !form.isPending && form.onCancel()}
      disableSnapPoints
      historyEntry={false}
    >
      <ResponsiveDialogContent desktopClassName={API_KEY_DIALOG_DESKTOP_CLASS} drawerClassName="max-h-[92dvh]">
        {form && (
          <ApiKeyCreateFields
            {...form}
            kind={kind}
            grantableAdminScopes={grantableAdminScopes}
            nameLabel={nameLabel}
            namePlaceholder={namePlaceholder}
          />
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function ApiKeyCreateFields({
  kind,
  grantableAdminScopes,
  draft,
  onDraftChange,
  nameLabel,
  namePlaceholder,
  isPending,
  error,
  onCancel,
  onCreate,
}: ApiKeyCreateFormState & {
  kind: ApiKeyKind
  grantableAdminScopes: readonly WorkspacePermissionSlug[]
  nameLabel: string
  namePlaceholder: string
}) {
  const nameId = useId()
  const droppedNoteId = useId()
  const expiryId = useId()
  const expiryNoteId = useId()
  const hasDroppedScopes = draft.droppedScopes.length > 0
  const now = new Date()
  const input = createInputFromDraft(draft, now)
  const needsExpiry = holdsAdminScope(draft.scopes)

  return (
    <>
      <ResponsiveDialogHeader className={API_KEY_DIALOG_HEADER_CLASS}>
        <ResponsiveDialogTitle>New API key</ResponsiveDialogTitle>
        <div className="space-y-2 pt-3 text-left">
          <Label htmlFor={nameId}>{nameLabel}</Label>
          <Input
            id={nameId}
            placeholder={namePlaceholder}
            value={draft.name}
            onChange={(e) => onDraftChange({ ...draft, name: e.target.value })}
            disabled={isPending}
            aria-describedby={hasDroppedScopes ? droppedNoteId : undefined}
            className={SETTING_CONTROL_HEIGHT}
          />
        </div>
      </ResponsiveDialogHeader>

      <ApiKeyDialogBody>
        <ApiKeyPermissionPicker
          kind={kind}
          grantableAdminScopes={grantableAdminScopes}
          scopes={draft.scopes}
          onChange={(scopes) => onDraftChange({ ...draft, scopes })}
          disabled={isPending}
        />
        {needsExpiry && (
          <div className="space-y-2">
            <Label htmlFor={expiryId}>Expires</Label>
            <Input
              id={expiryId}
              type="date"
              required
              min={toLocalDate(new Date(now.getTime() + 24 * 60 * 60 * 1000))}
              max={toLocalDate(adminApiKeyMaxExpiry(now))}
              value={draft.expiresOn ?? ""}
              onChange={(e) => onDraftChange({ ...draft, expiresOn: e.target.value })}
              disabled={isPending}
              aria-describedby={expiryNoteId}
              className={SETTING_CONTROL_HEIGHT}
            />
            <p id={expiryNoteId} className={SETTING_MUTED_NOTE_TEXT}>
              Keys with admin permissions expire within {ADMIN_API_KEY_MAX_EXPIRY_DAYS} days.
            </p>
          </div>
        )}
        {hasDroppedScopes && (
          <p id={droppedNoteId} className={SETTING_MUTED_NOTE_TEXT}>
            Not copied, no longer available for keys:{" "}
            {draft.droppedScopes.map((scope) => SCOPE_LABELS[scope] ?? scope).join(", ")}
          </p>
        )}

        <ApiKeyVersionControl
          apiVersion={draft.apiVersion === undefined ? CURRENT_API_VERSION : draft.apiVersion}
          onChange={(apiVersion) => onDraftChange({ ...draft, apiVersion })}
          disabled={isPending}
        />

        {error && <SettingFieldError>{error.message || "Couldn't create the key. Try again."}</SettingFieldError>}
      </ApiKeyDialogBody>

      <ResponsiveDialogFooter className={API_KEY_DIALOG_FOOTER_CLASS}>
        <PermissionCount kind={kind} scopes={draft.scopes} />
        <Button size="lg" variant="outline" onClick={onCancel} disabled={isPending}>
          Cancel
        </Button>
        <Button size="lg" onClick={() => input && onCreate(input)} disabled={!input || isPending}>
          {isPending ? "Creating…" : "Create key"}
        </Button>
      </ResponsiveDialogFooter>
    </>
  )
}

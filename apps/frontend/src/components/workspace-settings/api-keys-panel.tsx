import { useState, type ReactNode } from "react"
import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { OverflowIcon } from "@/components/icons"
import {
  ADMIN_API_KEY_MAX_EXPIRY_DAYS,
  adminApiKeyExpiryViolation,
  type ApiKeyKind,
  type CreateApiKeyInput,
  type UserApiKey,
  type WorkspacePermissionSlug,
} from "@threahq/types"
import { Button } from "@/components/ui/button"
import { MetaLine } from "@/components/ui/meta-line"
import { Skeleton } from "@/components/ui/skeleton"
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import {
  SettingAddButton,
  SettingEmptyNote,
  SettingFieldError,
  SettingsDisclosureTrigger,
  SETTING_ITEM_DIVIDERS,
} from "@/components/settings/setting-primitives"
import { SETTING_ICON_BUTTON, SETTING_MUTED_NOTE_TEXT, SETTING_NOTE_TEXT } from "@/components/settings/setting-text"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { cn } from "@/lib/utils"
import { ApiKeyVersionControl } from "./api-key-version-control"
import { NewApiKeyNotice } from "./new-api-key-notice"
import { ApiKeyPermissionPicker, ApiKeyScopeSummary } from "./api-key-permission-picker"
import { eligibleCount } from "./api-key-scopes"
import {
  API_KEY_DIALOG_DESKTOP_CLASS,
  API_KEY_DIALOG_FOOTER_CLASS,
  API_KEY_DIALOG_HEADER_CLASS,
  ApiKeyCreateDialog,
  ApiKeyDialogBody,
  PermissionCount,
  NEW_API_KEY_DRAFT,
  SCOPE_LABELS,
  draftFromKey,
  useApiKeyCreateForm,
} from "./api-key-create-form"

type ApiKey = Pick<
  UserApiKey,
  "id" | "name" | "keyPrefix" | "scopes" | "apiVersion" | "lastUsedAt" | "expiresAt" | "revokedAt" | "createdAt"
>

interface ApiKeysSource {
  kind: ApiKeyKind
  grantableAdminScopes: readonly WorkspacePermissionSlug[]
  queryKey: QueryKey
  secretPrefix: string
  list: () => Promise<ApiKey[]>
  create: (input: CreateApiKeyInput) => Promise<{ key: { name: string }; value: string }>
  updateScopes: (keyId: string, scopes: WorkspacePermissionSlug[]) => Promise<unknown>
  updateVersion: (keyId: string, apiVersion: string | null) => Promise<unknown>
  revoke: (keyId: string) => Promise<unknown>
}

export function ApiKeysPanel({
  source,
  readOnly = false,
  nameLabel,
  namePlaceholder,
  children,
}: {
  source: ApiKeysSource
  readOnly?: boolean
  nameLabel: string
  namePlaceholder: string
  children: (slots: { newKeyButton: ReactNode; list: ReactNode }) => ReactNode
}) {
  const queryClient = useQueryClient()
  const { formatDate } = useFormattedDate()
  const { data: keys = [], isLoading } = useQuery({ queryKey: source.queryKey, queryFn: source.list })
  const invalidate = () => queryClient.invalidateQueries({ queryKey: source.queryKey })

  const [createdKey, setCreatedKey] = useState<{ name: string; value: string } | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null)
  const [scopesTarget, setScopesTarget] = useState<ApiKey | null>(null)

  const createForm = useApiKeyCreateForm({
    create: source.create,
    onCreated: (created) => {
      setCreatedKey({ name: created.key.name, value: created.value })
      invalidate()
    },
  })

  const updateVersionMutation = useActionMutation({
    mutationFn: (params: { keyId: string; apiVersion: string | null }) =>
      source.updateVersion(params.keyId, params.apiVersion),
    resultShownBy: "refetch: onSuccess invalidates the API keys",
    onSuccess: invalidate,
  })

  const revokeMutation = useActionMutation({
    mutationFn: (keyId: string) => source.revoke(keyId),
    resultShownBy: "refetch: onSuccess invalidates the API keys",
    onSuccess: () => {
      setRevokeTarget(null)
      invalidate()
    },
    onError: () => setRevokeTarget(null),
  })

  const activeKeys = keys.filter((k) => !k.revokedAt)
  const revokedKeys = keys.filter((k) => k.revokedAt)

  const newKeyButton = !isLoading && !readOnly && (
    <SettingAddButton onClick={() => createForm.open(NEW_API_KEY_DRAFT)}>New key</SettingAddButton>
  )

  const list = isLoading ? (
    <div className="space-y-2" aria-hidden>
      <Skeleton className="h-14 w-full" />
      <Skeleton className="h-14 w-full" />
    </div>
  ) : (
    <div className="space-y-3">
      {createdKey && (
        <NewApiKeyNotice name={createdKey.name} value={createdKey.value} onDismiss={() => setCreatedKey(null)} />
      )}

      {activeKeys.length > 0 ? (
        <ul className={SETTING_ITEM_DIVIDERS}>
          {activeKeys.map((key) => (
            <li key={key.id} className="flex min-h-11 items-start justify-between gap-2 py-2">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="truncate text-sm font-medium">{key.name}</span>
                  <code className={cn("font-mono", SETTING_MUTED_NOTE_TEXT)}>
                    {source.secretPrefix}
                    {key.keyPrefix}…
                  </code>
                </div>
                <div className="mt-1">
                  <ApiKeyScopeSummary scopes={key.scopes} labels={SCOPE_LABELS} />
                </div>
                <MetaLine
                  className={cn("mt-1 flex", SETTING_MUTED_NOTE_TEXT)}
                  parts={[
                    `Created ${formatDate(new Date(key.createdAt))}`,
                    key.lastUsedAt && `Last used ${formatDate(new Date(key.lastUsedAt))}`,
                  ]}
                />
                <ApiKeyVersionControl
                  apiVersion={key.apiVersion}
                  disabled={updateVersionMutation.isPending}
                  onChange={(apiVersion) => updateVersionMutation.mutate({ keyId: key.id, apiVersion })}
                />
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-lg"
                    className={SETTING_ICON_BUTTON}
                    aria-label={`Actions for ${key.name}`}
                  >
                    <OverflowIcon aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {!readOnly && (
                    <DropdownMenuItem
                      disabled={createForm.isPending}
                      onSelect={() => createForm.open(draftFromKey(source.kind, key))}
                    >
                      Duplicate
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => setScopesTarget(key)}>Edit permissions</DropdownMenuItem>
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={() => setRevokeTarget(key)}
                  >
                    Revoke
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          ))}
        </ul>
      ) : (
        <SettingEmptyNote>No API keys yet.</SettingEmptyNote>
      )}

      <RevokedList
        noun="key"
        items={revokedKeys.map((key) => ({
          id: key.id,
          name: key.name,
          detail: (
            <code className={cn("font-mono", SETTING_NOTE_TEXT)}>
              {source.secretPrefix}
              {key.keyPrefix}…
            </code>
          ),
        }))}
      />

      {updateVersionMutation.error && (
        <SettingFieldError>Couldn&apos;t change the API version. Try again.</SettingFieldError>
      )}
      {revokeMutation.error && <SettingFieldError>Couldn&apos;t revoke the key. Try again.</SettingFieldError>}

      <ApiKeyCreateDialog
        kind={source.kind}
        grantableAdminScopes={source.grantableAdminScopes}
        form={createForm.form}
        nameLabel={nameLabel}
        namePlaceholder={namePlaceholder}
      />

      <ApiKeyScopesDialog
        kind={source.kind}
        grantableAdminScopes={source.grantableAdminScopes}
        target={scopesTarget}
        onClose={() => setScopesTarget(null)}
        save={source.updateScopes}
        onSaved={invalidate}
      />

      <AlertDialog open={!!revokeTarget} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke API key</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently revoke <strong className="text-foreground">{revokeTarget?.name}</strong>. Any
              applications using this key will lose access immediately. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => revokeTarget && revokeMutation.mutate(revokeTarget.id)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {revokeMutation.isPending ? "Revoking…" : "Revoke key"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )

  return <>{children({ newKeyButton, list })}</>
}

export function RevokedList({
  noun,
  items,
}: {
  noun: string
  items: { id: string; name: string; detail: ReactNode }[]
}) {
  if (items.length === 0) return null
  return (
    <Collapsible>
      <SettingsDisclosureTrigger heading={`${items.length} revoked ${noun}${items.length > 1 ? "s" : ""}`} />
      <CollapsibleContent>
        <ul className={SETTING_ITEM_DIVIDERS}>
          {items.map((item) => (
            <li key={item.id} className="flex min-h-11 items-center gap-2 py-2 text-muted-foreground">
              <span className="truncate text-sm line-through">{item.name}</span>
              {item.detail}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

function ApiKeyScopesDialog({
  kind,
  grantableAdminScopes,
  target,
  onClose,
  save,
  onSaved,
}: {
  kind: ApiKeyKind
  grantableAdminScopes: readonly WorkspacePermissionSlug[]
  target: ApiKey | null
  onClose: () => void
  save: (keyId: string, scopes: WorkspacePermissionSlug[]) => Promise<unknown>
  onSaved: () => void
}) {
  return (
    <ResponsiveDialog
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      disableSnapPoints
      historyEntry={false}
    >
      <ResponsiveDialogContent desktopClassName={API_KEY_DIALOG_DESKTOP_CLASS} drawerClassName="max-h-[92dvh]">
        {target && (
          <ApiKeyScopesForm
            key={target.id}
            kind={kind}
            grantableAdminScopes={grantableAdminScopes}
            target={target}
            onClose={onClose}
            save={save}
            onSaved={onSaved}
          />
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function ApiKeyScopesForm({
  kind,
  grantableAdminScopes,
  target,
  onClose,
  save,
  onSaved,
}: {
  kind: ApiKeyKind
  grantableAdminScopes: readonly WorkspacePermissionSlug[]
  target: ApiKey
  onClose: () => void
  save: (keyId: string, scopes: WorkspacePermissionSlug[]) => Promise<unknown>
  onSaved: () => void
}) {
  const [scopes, setScopes] = useState<Set<WorkspacePermissionSlug>>(() => new Set(target.scopes))
  const expiryViolation = adminApiKeyExpiryViolation(
    scopes,
    target.expiresAt ? new Date(target.expiresAt) : null,
    new Date()
  )
  const mutation = useActionMutation({
    mutationFn: () => save(target.id, [...scopes]),
    resultShownBy: "refetch: the parent's onSaved invalidates the API keys",
    onSuccess: () => {
      onSaved()
      onClose()
    },
  })

  return (
    <>
      <ResponsiveDialogHeader className={API_KEY_DIALOG_HEADER_CLASS}>
        <ResponsiveDialogTitle>Edit permissions</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>{target.name}</ResponsiveDialogDescription>
      </ResponsiveDialogHeader>
      <ApiKeyDialogBody>
        <ApiKeyPermissionPicker
          kind={kind}
          grantableAdminScopes={grantableAdminScopes}
          scopes={scopes}
          onChange={setScopes}
          disabled={mutation.isPending}
        />
        {expiryViolation && (
          <SettingFieldError>
            Admin permissions need a key that expires within {ADMIN_API_KEY_MAX_EXPIRY_DAYS} days. Create a new key for
            them.
          </SettingFieldError>
        )}
        {mutation.error && <SettingFieldError>Couldn&apos;t save the permissions. Try again.</SettingFieldError>}
      </ApiKeyDialogBody>
      <ResponsiveDialogFooter className={API_KEY_DIALOG_FOOTER_CLASS}>
        <PermissionCount kind={kind} scopes={scopes} />
        <Button size="lg" variant="outline" onClick={onClose} disabled={mutation.isPending}>
          Cancel
        </Button>
        <Button
          size="lg"
          onClick={() => mutation.mutate()}
          disabled={eligibleCount(kind, scopes) === 0 || expiryViolation !== null || mutation.isPending}
        >
          {mutation.isPending ? "Saving…" : "Save permissions"}
        </Button>
      </ResponsiveDialogFooter>
    </>
  )
}

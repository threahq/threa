import { useEffect, useRef, useState } from "react"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { Link as LinkIcon } from "@/components/icons"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { Button } from "@/components/ui/button"
import { CopyableLink } from "@/components/copyable-link"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { invitationsApi } from "@/api/invitations"
import { WORKSPACE_ROLE_SLUGS } from "@threahq/types"
import {
  defaultInviteExpiry,
  InviteLinkSettingsFields,
  localDateTimeToIso,
  validateInviteLinkSettings,
  type InviteLinkSettingsValue,
} from "./invite-link-settings-fields"

interface CreateInviteLinkDialogProps {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
  onTokenCreated?: (invitationId: string, token: string) => void
}

function buildJoinUrl(token: string): string {
  if (typeof window === "undefined") return `/join/${token}`
  return `${window.location.origin}/join/${token}`
}

function initialSettings(): InviteLinkSettingsValue {
  return { unlimited: false, maxUses: "1", neverExpires: false, expiresAt: defaultInviteExpiry() }
}

export function CreateInviteLinkDialog({
  workspaceId,
  open,
  onOpenChange,
  onSuccess,
  onTokenCreated,
}: CreateInviteLinkDialogProps) {
  const [note, setNote] = useState("")
  const [settings, setSettings] = useState<InviteLinkSettingsValue>(initialSettings)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [createdToken, setCreatedToken] = useState<string | null>(null)
  const generationRef = useRef(0)

  const createMutation = useActionMutation({
    mutationFn: () =>
      invitationsApi.createLink(workspaceId, {
        role: WORKSPACE_ROLE_SLUGS.MEMBER,
        note: note.trim() || undefined,
        maxUses: settings.unlimited ? null : Number(settings.maxUses),
        expiresAt: settings.neverExpires ? null : localDateTimeToIso(settings.expiresAt),
      }),
    resultShownBy: "the caller shows the created link from the answer; the parent refetches the invitations list",
    onSuccess: (data) => {
      onTokenCreated?.(data.invitation.id, data.token)
      onSuccess()
    },
  })

  useEffect(() => {
    if (open) return
    generationRef.current += 1
    setNote("")
    setSettings(initialSettings())
    setValidationError(null)
    setCreatedToken(null)
    createMutation.reset()
  }, [open])

  const close = () => onOpenChange(false)

  const submit = () => {
    const error = validateInviteLinkSettings(settings)
    setValidationError(error)
    if (error) return
    const generation = generationRef.current
    createMutation.mutate(undefined, {
      onSuccess: (data) => {
        if (generation !== generationRef.current) return
        setCreatedToken(data.token)
      },
    })
  }

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(nextOpen) => !nextOpen && close()}
      disableSnapPoints
      historyEntry={false}
    >
      <ResponsiveDialogContent desktopClassName="max-w-md" drawerClassName="max-h-[92dvh] overflow-y-auto">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>{createdToken ? "Invite link ready" : "Create invite link"}</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>

        {createdToken ? (
          <div className="space-y-5 px-4 sm:px-6">
            <CopyableLink url={buildJoinUrl(createdToken)} label="Share link" />
            <p className="text-sm text-muted-foreground">
              Copy this link now. It cannot be shown again after you close this dialog.
            </p>
            <ResponsiveDialogFooter>
              <Button size="lg" onClick={close}>
                Done
              </Button>
            </ResponsiveDialogFooter>
          </div>
        ) : (
          <div className="space-y-5 px-4 sm:px-6">
            <InviteLinkSettingsFields value={settings} onChange={setSettings} />
            <div className="space-y-2">
              <Label htmlFor="link-note">
                Note <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input id="link-note" value={note} onChange={(event) => setNote(event.target.value)} maxLength={200} />
            </div>
            {(validationError || createMutation.error) && (
              <p role="alert" className="text-sm text-destructive">
                {validationError ??
                  (createMutation.error instanceof Error ? createMutation.error.message : "Failed to create link.")}
              </p>
            )}
            <ResponsiveDialogFooter>
              <Button size="lg" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button size="lg" onClick={submit} disabled={createMutation.isPending}>
                <LinkIcon className="mr-2 h-4 w-4" />
                {createMutation.isPending ? "Creating..." : "Create link"}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

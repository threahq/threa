import { useState } from "react"
import { useActionMutation } from "@/hooks/use-action-mutation"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogFooter,
} from "@/components/ui/responsive-dialog"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { invitationsApi } from "@/api/invitations"
import {
  roleDisplayName,
  WORKSPACE_INVITABLE_ROLES,
  WORKSPACE_ROLE_SLUGS,
  type SendInvitationsResponse,
  type WorkspaceInvitableRole,
} from "@threahq/types"

interface InviteDialogProps {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
}

export function InviteDialog({ workspaceId, open, onOpenChange, onSuccess }: InviteDialogProps) {
  const [emailsText, setEmailsText] = useState("")
  const [role, setRole] = useState<WorkspaceInvitableRole>(WORKSPACE_ROLE_SLUGS.MEMBER)
  const [result, setResult] = useState<SendInvitationsResponse | null>(null)

  const sendMutation = useActionMutation({
    mutationFn: () => {
      const emails = emailsText
        .split(/[,\n]/)
        .map((e) => e.trim())
        .filter((e) => e.length > 0)

      return invitationsApi.send(workspaceId, { emails, role })
    },
    showResult: (data) => {
      setResult(data)
      onSuccess()
    },
  })

  const handleClose = () => {
    setEmailsText("")
    setRole(WORKSPACE_ROLE_SLUGS.MEMBER)
    setResult(null)
    onOpenChange(false)
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => !o && handleClose()}>
      <ResponsiveDialogContent desktopClassName="max-w-md">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Invite Users</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>

        {result ? (
          <div className="space-y-4 px-4 sm:px-6">
            {result.sent.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium">
                  Sent {result.sent.length} invitation{result.sent.length !== 1 ? "s" : ""}
                </p>
                {result.sent.map((inv) => (
                  <p key={inv.id} className="text-sm text-muted-foreground">
                    {inv.email}
                  </p>
                ))}
              </div>
            )}

            {result.skipped.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm font-medium">Skipped {result.skipped.length}</p>
                {result.skipped.map((s, i) => (
                  <p key={i} className="text-sm text-muted-foreground">
                    {s.email} — {s.reason === "already_user" ? "Already a user" : "Invitation already pending"}
                  </p>
                ))}
              </div>
            )}

            <ResponsiveDialogFooter>
              <Button size="lg" onClick={handleClose} className="w-full sm:w-auto">
                Done
              </Button>
            </ResponsiveDialogFooter>
          </div>
        ) : (
          <div className="space-y-4 px-4 sm:px-6">
            <div className="space-y-2">
              <Label htmlFor="emails">Email addresses</Label>
              <Textarea
                id="emails"
                placeholder="Enter emails, one per line or comma-separated"
                value={emailsText}
                onChange={(e) => setEmailsText(e.target.value)}
                rows={4}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="role">Role</Label>
              <Select value={role} onValueChange={(v) => setRole(v as WorkspaceInvitableRole)}>
                <SelectTrigger id="role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WORKSPACE_INVITABLE_ROLES.map((slug) => (
                    <SelectItem key={slug} value={slug}>
                      {roleDisplayName(slug)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <ResponsiveDialogFooter>
              <Button size="lg" variant="outline" onClick={handleClose}>
                Cancel
              </Button>
              <Button
                size="lg"
                onClick={() => sendMutation.mutate()}
                disabled={sendMutation.isPending || !emailsText.trim()}
              >
                {sendMutation.isPending ? "Sending..." : "Send Invitations"}
              </Button>
            </ResponsiveDialogFooter>
          </div>
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

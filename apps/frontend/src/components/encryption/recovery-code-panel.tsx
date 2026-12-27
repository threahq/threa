import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Check, Copy, Download } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Surface } from "@/components/ui/surface"
import { formatFullDateTime } from "@/lib/dates"
import { downloadBlob } from "@/lib/image-utils"
import { useWorkspaceFromStore } from "@/stores/workspace-store"

const COPIED_FOR_MS = 2000

function recoveryFileText(code: string, workspaceName: string | undefined): string {
  return [
    "Threa recovery code for encrypted scratchpads",
    workspaceName ? `Workspace: ${workspaceName}` : null,
    "",
    code,
    "",
    "If you lose your passkey or forget your passphrase, this code unlocks your encrypted scratchpads.",
    "Anyone with it can read them, so keep it somewhere only you can reach.",
    "Creating a new code in Settings stops this one from working.",
    "",
    `Created ${formatFullDateTime(new Date())}`,
    "",
  ]
    .filter((line) => line !== null)
    .join("\n")
}

function recoveryFileName(workspaceSlug: string | undefined): string {
  const slug = workspaceSlug?.replace(/[^a-z0-9-]/gi, "").toLowerCase()
  return slug ? `threa-recovery-code-${slug}.txt` : "threa-recovery-code.txt"
}

export function RecoveryCodePanel({
  workspaceId,
  code,
  saved,
  onSavedChange,
}: {
  workspaceId: string
  code: string
  saved: boolean
  onSavedChange: (saved: boolean) => void
}) {
  const workspace = useWorkspaceFromStore(workspaceId)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_FOR_MS)
    return () => clearTimeout(timer)
  }, [copied])

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
    } catch {
      toast.error("Couldn't copy the code. Select it and copy it by hand, or download it.")
    }
  }

  const handleDownload = () => {
    downloadBlob(
      new Blob([recoveryFileText(code, workspace?.name)], { type: "text/plain" }),
      recoveryFileName(workspace?.slug)
    )
  }

  return (
    <div className="space-y-3">
      <Surface kind="sunken" className="px-4 py-3">
        <div
          role="group"
          aria-label="Recovery code"
          data-testid="e2e-recovery-code"
          className="grid select-all grid-cols-4 gap-x-3 gap-y-1 font-mono text-base tracking-wider text-foreground"
        >
          {code.split("-").map((group, index) => (
            <span key={index}>{group}</span>
          ))}
        </div>
      </Surface>
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" size="lg" className="gap-1.5" onClick={() => void handleCopy()}>
          {copied ? <Check aria-hidden className="h-4 w-4" /> : <Copy aria-hidden className="h-4 w-4" />}
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button type="button" variant="outline" size="lg" className="gap-1.5" onClick={handleDownload}>
          <Download aria-hidden className="h-4 w-4" />
          Download
        </Button>
      </div>
      <div className="flex items-start gap-2 text-sm">
        <Checkbox
          id="e2e-recovery-saved"
          checked={saved}
          onCheckedChange={(checked) => onSavedChange(checked === true)}
          className="mt-0.5"
        />
        <Label htmlFor="e2e-recovery-saved" className="cursor-pointer font-normal leading-snug">
          I've saved my recovery code
        </Label>
      </div>
    </div>
  )
}

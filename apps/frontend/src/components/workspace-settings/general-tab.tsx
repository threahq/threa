import { useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { formatSizeLimit } from "@/lib/file-size"
import {
  WORKSPACE_ICON_ACCEPTED_MIME_TYPES,
  WORKSPACE_ICON_MAX_FILE_BYTES,
  WORKSPACE_NAME_MAX_LENGTH,
} from "@threahq/types"
import { WorkspaceIcon } from "@/components/workspace-icon"
import { Button } from "@/components/ui/button"
import { ApiError } from "@/api/client"
import { useWorkspaceFromStore } from "@/stores/workspace-store"
import { useRemoveWorkspaceIcon, useRenameWorkspace, useUploadWorkspaceIcon } from "@/hooks/use-workspaces"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { formatRegion } from "@/lib/regions"
import { Input } from "@/components/ui/input"
import {
  SETTING_CONTROL_HEIGHT,
  SETTING_CONTROL_WIDTH,
  SettingRow,
  SettingValue,
  SettingsSection,
  settingIds,
  SaveError,
  SaveIndicator,
} from "@/components/settings/setting-primitives"
import { useCommittedText, type SaveState } from "@/components/settings/committed-field"
import { BillingTimezoneSection } from "./billing-timezone-section"
import { GatedControl, accessDescription, useWorkspaceAccess } from "./workspace-permission"

interface GeneralTabProps {
  workspaceId: string
}

export function GeneralTab({ workspaceId }: GeneralTabProps) {
  const { formatDate } = useFormattedDate()
  const workspace = useWorkspaceFromStore(workspaceId)
  const access = useWorkspaceAccess(workspaceId)
  const name = workspace?.name ?? ""
  const iconKey = workspace?.iconKey ?? null

  return (
    <SettingsSection section="workspace-identity">
      <SettingRow
        setting="workspace-icon"
        labelFor={false}
        description={accessDescription("workspace-icon", access, { reason: "Only admins can change the icon." })}
        control={
          <GatedControl
            access={access}
            readOnly={<WorkspaceIcon workspaceId={workspaceId} iconKey={iconKey} size={ICON_PREVIEW_SIZE} />}
          >
            <WorkspaceIconField workspaceId={workspaceId} iconKey={iconKey} disabled={!workspace} />
          </GatedControl>
        }
      />
      <SettingRow
        setting="workspace-name"
        labelFor={access.allowed}
        description={accessDescription("workspace-name", access, { reason: "Only admins can rename the workspace." })}
        control={
          <GatedControl access={access} readOnly={name}>
            <WorkspaceNameField workspaceId={workspaceId} name={name} disabled={!workspace} />
          </GatedControl>
        }
      />
      <SettingRow
        setting="workspace-region"
        labelFor={false}
        control={
          <SettingValue placeholder="Not assigned" className={SETTING_CONTROL_WIDTH}>
            {workspace?.region ? formatRegion(workspace.region) : null}
          </SettingValue>
        }
      />
      <BillingTimezoneSection workspaceId={workspaceId} />
      <SettingRow
        setting="workspace-created"
        labelFor={false}
        control={
          <SettingValue placeholder="—" className={SETTING_CONTROL_WIDTH}>
            {workspace?.createdAt ? formatDate(new Date(workspace.createdAt)) : null}
          </SettingValue>
        }
      />
    </SettingsSection>
  )
}

function WorkspaceNameField({ workspaceId, name, disabled }: { workspaceId: string; name: string; disabled: boolean }) {
  const ids = settingIds("workspace-name")
  const errorId = `${ids.control}-error`
  const rename = useRenameWorkspace(workspaceId)
  const field = useCommittedText<HTMLInputElement>({
    saved: name,
    required: true,
    failureMessage: "Couldn't rename the workspace",
    commit: (draft) => rename.mutateAsync(draft),
  })

  return (
    <div className={cn("space-y-1.5", SETTING_CONTROL_WIDTH)}>
      <div className="relative">
        <Input
          ref={field.fieldRef}
          id={ids.control}
          value={field.value}
          maxLength={WORKSPACE_NAME_MAX_LENGTH}
          autoComplete="off"
          enterKeyHint="done"
          disabled={disabled}
          required
          aria-invalid={field.state.kind === "error" || undefined}
          aria-errormessage={field.state.kind === "error" ? errorId : undefined}
          onChange={(event) => field.onChange(event.target.value)}
          onBlur={() => void field.save()}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return
            event.preventDefault()
            void field.save()
          }}
          className={cn("w-full pr-9", SETTING_CONTROL_HEIGHT)}
        />
        <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center">
          <SaveIndicator state={field.state} />
        </span>
      </div>
      <SaveError state={field.state} id={errorId} />
    </div>
  )
}

const ICON_PREVIEW_SIZE = 40
const ICON_ACCEPT = WORKSPACE_ICON_ACCEPTED_MIME_TYPES.join(",")
const IDLE: SaveState = { kind: "idle" }
const ICON_FILE_SIZE_ERROR = `That image is too large. The limit is ${formatSizeLimit(WORKSPACE_ICON_MAX_FILE_BYTES)}.`
const ICON_UPLOAD_ERRORS: Record<string, string> = {
  WORKSPACE_ICON_INVALID: "That file isn't an image Threa can read.",
  WORKSPACE_ICON_TOO_LARGE: "That image is too large to process.",
  INVALID_FILE_TYPE: "Use a JPEG, PNG, WebP, GIF or SVG image.",
  LIMIT_FILE_SIZE: ICON_FILE_SIZE_ERROR,
}

function iconUploadFailure(error: unknown): string {
  return (ApiError.isApiError(error) && ICON_UPLOAD_ERRORS[error.code]) || "Couldn't upload the icon"
}

function WorkspaceIconField({
  workspaceId,
  iconKey,
  disabled,
}: {
  workspaceId: string
  iconKey: string | null
  disabled: boolean
}) {
  const ids = settingIds("workspace-icon")
  const errorId = `${ids.control}-error`
  const fileInputRef = useRef<HTMLInputElement>(null)
  const upload = useUploadWorkspaceIcon(workspaceId)
  const remove = useRemoveWorkspaceIcon(workspaceId)
  const [state, setState] = useState<SaveState>(IDLE)
  const busy = state.kind === "saving"

  const uploadId = `${ids.control}-upload`
  const removeId = `${ids.control}-remove`

  const run = async (action: () => Promise<unknown>, describeFailure: (error: unknown) => string) => {
    setState({ kind: "saving" })
    try {
      await action()
      setState(IDLE)
    } catch (error) {
      setState({ kind: "error", message: describeFailure(error) })
    }
  }

  const handleFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    if (file.size > WORKSPACE_ICON_MAX_FILE_BYTES) {
      setState({ kind: "error", message: ICON_FILE_SIZE_ERROR })
      return
    }
    void run(() => upload.mutateAsync(file), iconUploadFailure)
  }

  return (
    <div className={cn("space-y-1.5", SETTING_CONTROL_WIDTH)}>
      <div className="flex flex-wrap items-center gap-3">
        <WorkspaceIcon workspaceId={workspaceId} iconKey={iconKey} size={ICON_PREVIEW_SIZE} />
        <SaveIndicator state={state} />
        <input
          ref={fileInputRef}
          id={ids.control}
          type="file"
          accept={ICON_ACCEPT}
          className="hidden"
          tabIndex={-1}
          onChange={handleFile}
        />
        <Button
          id={uploadId}
          variant="outline"
          size="sm"
          className={cn("ml-auto", SETTING_CONTROL_HEIGHT)}
          aria-labelledby={`${ids.label} ${uploadId}`}
          aria-describedby={state.kind === "error" ? errorId : undefined}
          disabled={disabled || busy}
          aria-busy={busy || undefined}
          onClick={() => fileInputRef.current?.click()}
        >
          {iconKey ? "Replace" : "Upload"}
        </Button>
        {iconKey && (
          <Button
            id={removeId}
            variant="ghost"
            size="sm"
            className={cn("text-muted-foreground", SETTING_CONTROL_HEIGHT)}
            aria-labelledby={`${ids.label} ${removeId}`}
            disabled={disabled || busy}
            onClick={() =>
              void run(
                () => remove.mutateAsync(),
                () => "Couldn't remove the icon"
              )
            }
          >
            Remove
          </Button>
        )}
      </div>
      <SaveError state={state} id={errorId} />
    </div>
  )
}

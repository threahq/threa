import type { ReactNode } from "react"
import { WORKSPACE_PERMISSION_SCOPES, type WorkspacePermissionSlug } from "@threahq/types"
import { useViewerPermissions } from "@/hooks/use-workspaces"
import { hasPermission } from "@/lib/permissions"
import { settingDef, type SettingId } from "@/components/settings/settings-registry"
import {
  DisabledReason,
  SETTING_CONTROL_WIDTH,
  SettingControlSkeleton,
  SettingValue,
} from "@/components/settings/setting-primitives"

export interface WorkspaceAccess {
  known: boolean
  allowed: boolean
}

export function useWorkspaceAccess(
  workspaceId: string,
  scope: WorkspacePermissionSlug = WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN
): WorkspaceAccess {
  const permissions = useViewerPermissions(workspaceId)
  return { known: permissions !== undefined, allowed: hasPermission(permissions, scope) }
}

const ADMIN_ONLY_REASON = "Only workspace admins can change this."

export function accessDescription(
  setting: SettingId,
  access: WorkspaceAccess,
  { base, reason = ADMIN_ONLY_REASON }: { base?: ReactNode; reason?: string } = {}
): ReactNode | undefined {
  if (!access.known || access.allowed) return base
  const description = base ?? settingDef(setting).description
  return (
    <>
      {description}
      <DisabledReason>{reason}</DisabledReason>
    </>
  )
}

export function GatedControl({
  access,
  readOnly,
  skeletonClassName = SETTING_CONTROL_WIDTH,
  children,
}: {
  access: WorkspaceAccess
  readOnly: ReactNode
  skeletonClassName?: string
  children: ReactNode
}) {
  if (!access.known) return <SettingControlSkeleton className={skeletonClassName} />
  if (access.allowed) return <>{children}</>
  return <SettingValue className={skeletonClassName}>{readOnly}</SettingValue>
}

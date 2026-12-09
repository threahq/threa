import { z } from "zod"
import type { ConnectedWorkspace } from "./stream-connections"

export const WORKSPACE_NAME_MAX_LENGTH = 100

export const workspaceNameSchema = z.string().trim().min(1).max(WORKSPACE_NAME_MAX_LENGTH)

export const updateWorkspaceSchema = z.object({ name: workspaceNameSchema }).strict()

export interface WorkspaceNameUpdatedPayload {
  workspaceId: string
  name: string
}

export interface WorkspaceIconUpdatedPayload {
  workspaceId: string
  iconKey: string | null
}

export interface OtherWorkspaceUpdatedPayload {
  workspaceId: string
  otherWorkspace: ConnectedWorkspace
}

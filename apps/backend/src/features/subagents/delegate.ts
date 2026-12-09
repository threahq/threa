import type { UserPreferences, WorkspaceSettings } from "@threahq/types"
import { resolveSubagentModels } from "./models"
import { SubagentAlreadyActiveError } from "./repository"
import type { CreateSubagentParams, SubagentService } from "./service"

export type StartSubagentOutcome =
  | { ok: true; subagentId: string; threadStreamId: string; model: string }
  | { ok: false; reason: "already_active" }
  | { ok: false; reason: "model_not_allowed"; allowedModels: string[] }

export type ReportBackOutcome = { ok: true; subagentId: string } | { ok: false; reason: "already_closed" }

export interface SubagentDelegationDeps {
  subagentService: SubagentService
  loadModelOffer: (workspaceId: string) => Promise<(model: string) => boolean>
  loadWorkspaceSettings: (workspaceId: string) => Promise<Pick<WorkspaceSettings, "subagentModels">>
  loadUserPreferences: (params: {
    workspaceId: string
    userId: string
  }) => Promise<Pick<UserPreferences, "subagentModels">>
}

export async function startSubagent(
  deps: SubagentDelegationDeps,
  params: CreateSubagentParams
): Promise<StartSubagentOutcome> {
  const [workspaceSettings, userPreferences, isOffered] = await Promise.all([
    deps.loadWorkspaceSettings(params.workspaceId),
    deps.loadUserPreferences({ workspaceId: params.workspaceId, userId: params.createdBy }),
    deps.loadModelOffer(params.workspaceId),
  ])
  const allowedModels = resolveSubagentModels({ workspaceSettings, userPreferences, isOffered })
  if (!allowedModels.includes(params.model)) {
    return { ok: false, reason: "model_not_allowed", allowedModels }
  }

  try {
    const { run, threadStreamId } = await deps.subagentService.create(params)
    return { ok: true, subagentId: run.id, threadStreamId, model: run.model }
  } catch (error) {
    if (error instanceof SubagentAlreadyActiveError) return { ok: false, reason: "already_active" }
    throw error
  }
}

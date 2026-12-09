import type { UserPreferences, WorkspaceSettings } from "@threahq/types"
import type { Querier } from "../../db"
import { UserPreferencesRepository } from "../user-preferences"
import { WorkspaceSettingsRepository } from "../workspace-settings"
import { PersonaRepository, type Persona } from "./persona-repository"

const DEFAULT_COMPANION_PERSONA_KEY = "defaultCompanionPersonaId" satisfies keyof UserPreferences &
  keyof WorkspaceSettings

export async function resolveDefaultPersona(
  db: Querier,
  workspaceId: string,
  ownerUserId?: string
): Promise<Persona | null> {
  if (ownerUserId) {
    const userOverride = await UserPreferencesRepository.findOverride(
      db,
      workspaceId,
      ownerUserId,
      DEFAULT_COMPANION_PERSONA_KEY
    )
    const userPersona = await resolvePointer(db, userOverride?.value, workspaceId)
    if (userPersona) return userPersona
  }

  const workspaceOverride = await WorkspaceSettingsRepository.findOverride(
    db,
    workspaceId,
    DEFAULT_COMPANION_PERSONA_KEY
  )
  const workspacePersona = await resolvePointer(db, workspaceOverride?.value, workspaceId)
  if (workspacePersona) return workspacePersona

  return PersonaRepository.getSystemDefault(db, workspaceId)
}

async function resolvePointer(db: Querier, value: unknown, workspaceId: string): Promise<Persona | null> {
  if (typeof value !== "string" || value.length === 0) return null
  const persona = await PersonaRepository.findById(db, workspaceId, value)
  return persona?.status === "active" ? persona : null
}

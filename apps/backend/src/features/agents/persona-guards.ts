import type { Querier } from "../../db"
import { HttpError } from "../../lib/errors"
import { PersonaRepository } from "./persona-repository"

export async function assertAssignablePersona(
  db: Querier,
  personaId: string | null | undefined,
  workspaceId: string,
  opts?: { callerUserId?: string }
): Promise<void> {
  if (personaId == null) return
  const persona = await PersonaRepository.findById(db, workspaceId, personaId)
  if (!persona || persona.status !== "active") {
    throw new HttpError("Persona not available", { status: 400, code: "PERSONA_NOT_AVAILABLE" })
  }
  if (persona.managedBy === "user" && persona.ownerUserId !== opts?.callerUserId) {
    throw new HttpError("Persona not available", { status: 400, code: "PERSONA_NOT_AVAILABLE" })
  }
}

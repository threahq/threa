import type { Querier } from "../../db"
import { UserRepository } from "../workspaces"
import { PersonaRepository } from "./persona-repository"

export async function resolveActorNames(
  db: Querier,
  workspaceId: string,
  actorIds: Iterable<string>
): Promise<Map<string, string>> {
  const ids = [...new Set(actorIds)]
  if (ids.length === 0) return new Map()

  const [users, personas] = await Promise.all([
    UserRepository.findByIds(db, workspaceId, ids),
    PersonaRepository.findByIds(db, workspaceId, ids),
  ])

  const out = new Map<string, string>()
  for (const u of users) out.set(u.id, u.name)
  for (const p of personas) out.set(p.id, p.name)
  return out
}

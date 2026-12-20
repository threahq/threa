import { authorTypeOfId } from "@threahq/backend-common"
import { AuthorTypes, type AuthorType } from "@threahq/types"
import type { Querier } from "../../db"
import { BotRepository } from "../public-api"
import { UserRepository } from "../workspaces"
import { PersonaRepository } from "./persona-repository"

export async function resolveActorNames(
  db: Querier,
  workspaceId: string,
  actorIds: Iterable<string>
): Promise<Map<string, string>> {
  const ids = [...new Set(actorIds)]
  const idsOf = (type: AuthorType) => ids.filter((id) => authorTypeOfId(id) === type)
  const [userIds, personaIds, botIds] = [idsOf(AuthorTypes.USER), idsOf(AuthorTypes.PERSONA), idsOf(AuthorTypes.BOT)]

  const actors = await Promise.all([
    userIds.length > 0 ? UserRepository.findByIds(db, workspaceId, userIds) : [],
    personaIds.length > 0 ? PersonaRepository.findByIds(db, workspaceId, personaIds) : [],
    botIds.length > 0 ? BotRepository.findByIds(db, workspaceId, botIds) : [],
  ])

  return new Map(actors.flat().map((actor) => [actor.id, actor.name]))
}

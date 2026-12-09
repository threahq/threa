import { useWorkspaceEmoji } from "./use-workspace-emoji"
import {
  useWorkspaceUsers,
  useWorkspacePersonas,
  useWorkspaceBots,
  useWorkspaceActorCopies,
} from "@/stores/workspace-store"
import { getActorLookup } from "@/stores/actor-lookup"

import type { ActorLookup } from "@/stores/actor-lookup"

export { actorTypeFromId } from "@/stores/actor-lookup"
export type { ActorLookup } from "@/stores/actor-lookup"

export function useActors(workspaceId: string): ActorLookup {
  const { toEmoji } = useWorkspaceEmoji(workspaceId)

  const users = useWorkspaceUsers(workspaceId)
  const personas = useWorkspacePersonas(workspaceId)
  const bots = useWorkspaceBots(workspaceId)
  const actorCopies = useWorkspaceActorCopies(workspaceId)

  return getActorLookup(workspaceId, users, personas, bots, actorCopies, toEmoji)
}

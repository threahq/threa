import { EXTERNAL_SEALED_DELIVERY, type SealingContext } from "@threahq/agent-runtime"
import type { Querier } from "../../db"
import { E2eStreamsRepository } from "./repository"
import { E2eStreamActorsRepository } from "./actor-repository"

export type SealingActorRef = { kind: "companion" } | { kind: "enclave" } | { kind: "bot"; botId: string }

export async function resolveSealingContext(
  db: Querier,
  params: { workspaceId: string; streamId: string; actor: SealingActorRef }
): Promise<SealingContext> {
  const { workspaceId, streamId, actor } = params
  const streamIsE2e = await E2eStreamsRepository.isE2eStream(db, workspaceId, streamId)
  if (!streamIsE2e || actor.kind === "companion") {
    return { streamIsE2e, actorHasGrant: false, externalSealedDelivery: EXTERNAL_SEALED_DELIVERY }
  }
  const actors = await E2eStreamActorsRepository.listForStream(db, workspaceId, streamId)
  const actorHasGrant =
    actor.kind === "enclave"
      ? actors.some((a) => a.kind === "enclave")
      : actors.some((a) => a.kind === "bot" && a.actorId === actor.botId)
  return { streamIsE2e, actorHasGrant, externalSealedDelivery: EXTERNAL_SEALED_DELIVERY }
}

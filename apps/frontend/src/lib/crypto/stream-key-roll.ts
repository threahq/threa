import { toast } from "sonner"
import type { E2eActorKind, E2eKeyRoll } from "@threahq/types"
import { rekeyStream } from "@/lib/crypto/stream-key-cache"
import type { E2eSessionState } from "@/stores/e2e-session-store"

export const E2E_ACTOR_LABELS: Record<E2eActorKind, string> = {
  enclave: "Ariadne",
  bot: "Agent",
}

export interface StreamKeyOwner {
  keyId: string
  publicKey: Uint8Array
}

export function streamKeyOwner(session: E2eSessionState): StreamKeyOwner | null {
  return session.status === "unlocked" && session.keyId && session.publicKey
    ? { keyId: session.keyId, publicKey: session.publicKey }
    : null
}

interface KeyRollTarget {
  workspaceId: string
  streamId: string
  keyRoll: E2eKeyRoll | null
  owner: StreamKeyOwner | null
}

export async function rollStreamKeyToActors({
  workspaceId,
  streamId,
  keyRoll,
  owner,
}: KeyRollTarget): Promise<boolean> {
  if (!keyRoll) return true
  if (!owner) return false
  await rekeyStream({
    workspaceId,
    streamId,
    nextGeneration: keyRoll.nextGeneration,
    ownerKeyId: owner.keyId,
    ownerPublicKey: owner.publicKey,
    actorRecipients: keyRoll.recipients,
  })
  return true
}

export function warnInvitedUnwrapped(kind: E2eActorKind): void {
  toast.warning(`${E2E_ACTOR_LABELS[kind]} invited — unlock this scratchpad's encryption to grant it access.`)
}

export async function wrapStreamKeyToNewBot(target: KeyRollTarget): Promise<void> {
  try {
    if (!(await rollStreamKeyToActors(target))) warnInvitedUnwrapped("bot")
  } catch (err) {
    toast.error(err instanceof Error ? err.message : `Failed to invite ${E2E_ACTOR_LABELS.bot}`)
  }
}

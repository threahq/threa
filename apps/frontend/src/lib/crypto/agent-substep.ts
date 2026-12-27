import { db } from "@/db"
import { isSessionUnlocked, resolveDecryptContext } from "@/lib/crypto/decrypt-context"
import { tryDecryptMessagePayload } from "@/lib/crypto/message-envelope"
import { getE2eSessionState } from "@/stores/e2e-session-store"

export async function decryptAgentSubstepText(
  payload: { streamId: string; ciphertext: string; envelope: unknown },
  context: { workspaceId: string; userId: string }
): Promise<string | null> {
  const session = getE2eSessionState(context.workspaceId, context.userId)
  if (!isSessionUnlocked(session)) return null
  const row = await db.streams.get([context.workspaceId, payload.streamId])
  const ctx = resolveDecryptContext(context.workspaceId, payload.streamId, session, row ?? { rootStreamId: null })
  if (!ctx.ready) return null
  const decrypted = await tryDecryptMessagePayload(
    { contentMarkdown: "", ciphertext: payload.ciphertext, envelope: payload.envelope, sealedFor: null },
    ctx.opts
  ).catch(() => null)
  return decrypted?.contentMarkdown || null
}

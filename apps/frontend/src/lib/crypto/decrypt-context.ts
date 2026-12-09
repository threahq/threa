import type { CachedStream } from "@/db"
import type { E2eSessionState } from "@/stores/e2e-session-store"
import type { DecryptMessageFields, DecryptMessageOpts } from "./message-envelope"

interface UnlockedSession extends E2eSessionState {
  status: "unlocked"
  privateKey: CryptoKey
  keyId: string
}

export function isSessionUnlocked(session: E2eSessionState): session is UnlockedSession {
  return session.status === "unlocked" && session.privateKey !== null && session.keyId !== null
}

type DecryptStreamFields = Pick<CachedStream, "rootStreamId">

export function pickDecryptStreamFields(row: CachedStream): DecryptStreamFields {
  return { rootStreamId: row.rootStreamId }
}

export type DecryptContext =
  | { ready: false; reason: "locked" | "unhydrated" }
  | { ready: true; opts: DecryptMessageOpts }

export function resolveDecryptContext(
  workspaceId: string,
  streamId: string,
  session: E2eSessionState,
  streamRow: DecryptStreamFields | undefined
): DecryptContext {
  if (!isSessionUnlocked(session)) return { ready: false, reason: "locked" }
  if (streamRow === undefined) return { ready: false, reason: "unhydrated" }
  return {
    ready: true,
    opts: gatePassed({
      privateKey: session.privateKey,
      recipientKeyId: session.keyId,
      workspaceId,
      streamId,
      rootStreamId: streamRow.rootStreamId ?? undefined,
    }),
  }
}

function gatePassed(fields: DecryptMessageFields): DecryptMessageOpts {
  return fields as DecryptMessageOpts
}

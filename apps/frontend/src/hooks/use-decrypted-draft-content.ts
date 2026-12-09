import { useEffect, useSyncExternalStore } from "react"
import { getCachedDecryption, subscribeToDecryption, type DecryptCacheEntry } from "@/lib/crypto/decrypt-cache"
import { useE2eSession } from "@/stores/e2e-session-store"
import type { CachedDraft } from "@/db"
import {
  isE2eUnlocked,
  requestDraftDecryption,
  resolveDraftDecryption,
  type DraftDecryption,
} from "@/lib/drafts/decryption"
import { useCurrentWorkspaceUserId } from "./use-current-workspace-user-id"

export function useDecryptedDraftContent(
  workspaceId: string,
  draft: CachedDraft | undefined,
  rootStreamId: string | null | undefined
): DraftDecryption {
  const userId = useCurrentWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const draftId = draft?.id

  const cached = useSyncExternalStore<DecryptCacheEntry | undefined>(
    (listener) => (draftId ? subscribeToDecryption(draftId, listener) : () => {}),
    () => (draftId ? getCachedDecryption(draftId) : undefined),
    () => undefined
  )

  useEffect(() => {
    if (draft) requestDraftDecryption(draft, session, workspaceId, rootStreamId)
  }, [draft, session.status, session.privateKey, session.keyId, workspaceId, rootStreamId])

  return resolveDraftDecryption(draft, isE2eUnlocked(session), cached)
}

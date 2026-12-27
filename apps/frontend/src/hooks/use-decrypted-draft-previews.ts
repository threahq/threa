import { useEffect, useMemo } from "react"
import { getCachedDecryption } from "@/lib/crypto/decrypt-cache"
import { useE2eSession } from "@/stores/e2e-session-store"
import type { CachedDraft } from "@/db"
import {
  draftDecryptionToPreview,
  isE2eUnlocked,
  requestDraftDecryption,
  resolveDraftDecryption,
  type DraftPreview,
} from "@/lib/drafts/decryption"
import { useCurrentWorkspaceUserId } from "./use-current-workspace-user-id"
import { useDecryptionsVersion } from "./use-decryptions-version"

export type { DraftPreview, DraftPreviewStatus } from "@/lib/drafts/decryption"

export interface DraftPreviewInput {
  draft: CachedDraft
  rootStreamId: string | null | undefined
}

export function useDecryptedDraftPreviews(workspaceId: string, inputs: DraftPreviewInput[]): Map<string, DraftPreview> {
  const userId = useCurrentWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const unlocked = isE2eUnlocked(session)

  const draftIds = useMemo(() => inputs.map(({ draft }) => draft.id), [inputs])
  const cacheVersion = useDecryptionsVersion(draftIds)

  useEffect(() => {
    for (const { draft, rootStreamId } of inputs) requestDraftDecryption(draft, session, workspaceId, rootStreamId)
  }, [inputs, session.status, session.privateKey, session.keyId, workspaceId])

  return useMemo(() => {
    const map = new Map<string, DraftPreview>()
    for (const { draft } of inputs) {
      map.set(
        draft.id,
        draftDecryptionToPreview(resolveDraftDecryption(draft, unlocked, getCachedDecryption(draft.id)))
      )
    }
    return map
  }, [inputs, unlocked, cacheVersion])
}

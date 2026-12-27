import { useCallback } from "react"
import { useCurrentWorkspaceUser } from "@/hooks/use-workspaces"
import {
  PasskeyAlreadyAddedError,
  PasskeyCancelledError,
  PasskeyPrfUnsupportedError,
  registerPasskey,
  type PasskeyRegistration,
} from "@/lib/crypto/passkey"
import { passkeyCredentialIds } from "@/stores/e2e-session-store"
import { useWorkspaceFromStore } from "@/stores/workspace-store"

export function useRegisterPasskey(workspaceId: string, userId: string): () => Promise<PasskeyRegistration> {
  const user = useCurrentWorkspaceUser(workspaceId)
  const workspace = useWorkspaceFromStore(workspaceId)
  const person = user?.email ?? user?.name ?? userId
  const workspaceName = workspace?.name
  return useCallback(
    () =>
      registerPasskey({
        userHandle: userId,
        userName: workspaceName ? `${person} (${workspaceName})` : person,
        displayName: workspaceName ? `Encrypted scratchpads in ${workspaceName}` : "Encrypted scratchpads",
        excludeCredentialIds: passkeyCredentialIds(workspaceId, userId),
      }),
    [workspaceId, userId, person, workspaceName]
  )
}

export function passkeyFailureMessage(err: unknown, fallback: string): string | null {
  if (err instanceof PasskeyCancelledError) return null
  if (err instanceof PasskeyAlreadyAddedError) return "That passkey can already unlock encryption."
  if (err instanceof PasskeyPrfUnsupportedError) {
    return "That passkey can't unlock encryption. Try a different passkey manager, or use another way."
  }
  return fallback
}

import { useCallback } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  CompanionModes,
  StreamTypes,
  type Stream,
  type StreamMember,
  type WorkspaceBootstrap,
  type StreamWithPreview,
} from "@threahq/types"
import { toast } from "sonner"
import { db } from "@/db"
import { useStreamService } from "@/contexts"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { getE2eSessionState } from "@/stores/e2e-session-store"
import { provisionOwnerStreamKey } from "@/lib/crypto/stream-key-cache"
import { useSyncEngine } from "@/sync/sync-engine"
import { inviteActorToStream } from "@/hooks/use-e2e-actors"
import { newScratchpadAgent } from "@/hooks/use-draft-scratchpads"
import { showScratchpadAgentAnswer } from "@/hooks/use-streams"

export function useCreateEncryptedScratchpad(workspaceId: string, currentUserId: string | null) {
  const streamService = useStreamService()
  const queryClient = useQueryClient()
  const syncEngine = useSyncEngine()

  return useCallback(
    async (withAriadne: boolean = true): Promise<string> => {
      if (!currentUserId) {
        throw new Error("Workspace user not resolved yet — try again in a moment")
      }
      const session = getE2eSessionState(workspaceId, currentUserId)
      if (session.status !== "unlocked" || !session.keyId || !session.publicKey) {
        throw new Error("createEncryptedScratchpad called without an unlocked E2E session")
      }
      const ownerKeyId = session.keyId
      const ownerPublicKey = session.publicKey
      const { agentBotId, agentModel } = withAriadne
        ? await newScratchpadAgent(db, workspaceId, CompanionModes.ON)
        : { agentBotId: null, agentModel: null }
      const stream = await streamService.create(workspaceId, {
        type: StreamTypes.SCRATCHPAD,
        e2eEnabled: true,
        e2eOwnerKeyId: ownerKeyId,
        ...(agentBotId ? { companionMode: CompanionModes.OFF } : {}),
      })

      await provisionOwnerStreamKey({ workspaceId, streamId: stream.id, ownerKeyId, ownerPublicKey })

      void syncEngine.subscribeStream(stream.id)

      const membership: StreamMember = {
        streamId: stream.id,
        memberId: stream.createdBy,
        notificationLevel: null,
        joinedAt: stream.createdAt,
      }

      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        const exists = old.streams?.some((s: Stream) => s.id === stream.id)
        if (exists) return old
        const withPreview: StreamWithPreview = { ...stream, lastMessagePreview: null }
        return {
          ...old,
          streams: [...(old.streams ?? []), withPreview],
          streamMemberships: [...(old.streamMemberships ?? []), membership],
        }
      })

      const now = Date.now()
      await Promise.all([
        db.streams.put({ ...stream, lastMessagePreview: null, _cachedAt: now }),
        db.streamMemberships.put({
          id: `${workspaceId}:${stream.id}`,
          workspaceId,
          streamId: stream.id,
          memberId: stream.createdBy,
          notificationLevel: null,
          joinedAt: stream.createdAt,
          _cachedAt: now,
        }),
      ])

      if (!withAriadne) return stream.id
      const owner = { keyId: ownerKeyId, publicKey: ownerPublicKey }

      if (agentBotId) {
        try {
          const answer = await streamService.setAgent(workspaceId, stream.id, { botId: agentBotId, model: agentModel })
          await showScratchpadAgentAnswer(queryClient, workspaceId, answer, owner)
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Failed to update agent")
        }
        return stream.id
      }

      try {
        await inviteActorToStream({ workspaceId, streamId: stream.id, kind: "enclave", queryClient, owner })
      } catch (err) {
        const message = err instanceof Error ? err.message : "Couldn't enable Ariadne for this scratchpad"
        toast.error(message)
      }

      return stream.id
    },
    [workspaceId, currentUserId, streamService, queryClient, syncEngine]
  )
}

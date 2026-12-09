import { useCallback, useSyncExternalStore } from "react"
import type { Conversation } from "@threahq/types"
import { useStreamFromStore } from "@/stores/stream-store"
import { getCachedStreamName, streamNameCacheKey, subscribeStreamName } from "@/lib/crypto/stream-name-cache"
import { effectiveConversationTitle } from "@/lib/conversations/title"
import { useStreamNameDecrypting } from "./use-decrypted-stream-name"

interface ConversationTitleDetails {
  title: string | null
  isE2e: boolean
  pending: boolean
}

type TitledConversation = Pick<Conversation, "streamId" | "topicSummary">

function useTitledStream(workspaceId: string, conversation: TitledConversation) {
  const stream = useStreamFromStore(workspaceId, conversation.streamId)
  const nameKey =
    stream?.e2eEnabled && stream.sealedNameCiphertext
      ? streamNameCacheKey(workspaceId, stream.id, stream.sealedNameCiphertext)
      : null
  const subscribe = useCallback(
    (listener: () => void) => (nameKey ? subscribeStreamName(nameKey, listener) : () => {}),
    [nameKey]
  )
  const readName = useCallback(() => (nameKey ? getCachedStreamName(nameKey) : null), [nameKey])
  const decryptedTitle = useSyncExternalStore(subscribe, readName, readName)
  return { stream, title: effectiveConversationTitle(conversation, stream, decryptedTitle) }
}

export function useConversationTitleDetails(
  workspaceId: string,
  conversation: TitledConversation
): ConversationTitleDetails {
  const { stream, title } = useTitledStream(workspaceId, conversation)
  const pending = useStreamNameDecrypting(workspaceId, stream)
  return { title, isE2e: stream?.e2eEnabled === true, pending }
}

export function useConversationTitle(workspaceId: string, conversation: TitledConversation): string | null {
  return useTitledStream(workspaceId, conversation).title
}

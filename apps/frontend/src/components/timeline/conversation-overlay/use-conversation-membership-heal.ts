import { useEffect, useRef } from "react"

export function useConversationMembershipHeal({
  enabled,
  latestOwnMessageId,
  conversationIdByMessageId,
  refetch,
}: {
  enabled: boolean
  latestOwnMessageId: string | null
  conversationIdByMessageId: ReadonlyMap<string, string>
  refetch: () => void
}): void {
  const healedForRef = useRef<string | null>(null)
  useEffect(() => {
    if (!enabled || !latestOwnMessageId) return
    if (conversationIdByMessageId.has(latestOwnMessageId)) {
      healedForRef.current = latestOwnMessageId
      return
    }
    if (healedForRef.current === latestOwnMessageId) return
    healedForRef.current = latestOwnMessageId
    refetch()
  }, [enabled, latestOwnMessageId, conversationIdByMessageId, refetch])
}

import type { ReactNode } from "react"
import { createSelectorContext } from "@/lib/selector-context"

const MessageConversationContext = createSelectorContext<ReadonlyMap<string, string> | null>(null)

export function MessageConversationProvider({
  conversationIdByMessageId,
  children,
}: {
  conversationIdByMessageId: ReadonlyMap<string, string>
  children: ReactNode
}) {
  return (
    <MessageConversationContext.Provider value={conversationIdByMessageId}>
      {children}
    </MessageConversationContext.Provider>
  )
}

export function useMessageConversationId(messageId: string): string | null {
  return MessageConversationContext.useSelector((map) => map?.get(messageId) ?? null)
}

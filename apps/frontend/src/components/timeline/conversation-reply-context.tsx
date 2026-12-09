import { createContext, useContext, useCallback, useMemo, useRef } from "react"
import type { ReactNode } from "react"

export interface ConversationReplyData {
  conversationId: string
}

interface ConversationReplyContextValue {
  triggerReplyInConversation: (data: ConversationReplyData) => void
  registerHandler: (handler: (data: ConversationReplyData) => void) => () => void
}

const ConversationReplyCtx = createContext<ConversationReplyContextValue | null>(null)

export function ConversationReplyProvider({ children }: { children: ReactNode }) {
  const handlerRef = useRef<((data: ConversationReplyData) => void) | null>(null)

  const registerHandler = useCallback((handler: (data: ConversationReplyData) => void) => {
    handlerRef.current = handler
    return () => {
      handlerRef.current = null
    }
  }, [])

  const triggerReplyInConversation = useCallback((data: ConversationReplyData) => {
    handlerRef.current?.(data)
  }, [])

  const value = useMemo(
    () => ({ triggerReplyInConversation, registerHandler }),
    [triggerReplyInConversation, registerHandler]
  )

  return <ConversationReplyCtx.Provider value={value}>{children}</ConversationReplyCtx.Provider>
}

export function useConversationReply(): ConversationReplyContextValue | null {
  return useContext(ConversationReplyCtx)
}

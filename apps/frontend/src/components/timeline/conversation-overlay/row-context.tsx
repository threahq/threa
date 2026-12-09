import { createContext, useContext, useMemo, type ReactNode } from "react"
import type { ConversationOverlayContext, ConversationRowAnnotation } from "./model"

export interface ConversationOverlayRowState {
  overlay: ConversationOverlayContext
  annotation: ConversationRowAnnotation
}

const ConversationOverlayRowContext = createContext<ConversationOverlayRowState | null>(null)

export function ConversationOverlayRowProvider({
  overlay,
  annotation,
  children,
}: ConversationOverlayRowState & { children: ReactNode }) {
  const value = useMemo(() => ({ overlay, annotation }), [overlay, annotation])
  return <ConversationOverlayRowContext.Provider value={value}>{children}</ConversationOverlayRowContext.Provider>
}

export function useConversationOverlayRow(): ConversationOverlayRowState | null {
  return useContext(ConversationOverlayRowContext)
}

import { createContext, useContext } from "react"

export interface EditLastMessageContextValue {
  registerMessage: (messageId: string, openEdit: () => void) => () => void
  triggerEditLast: () => string | null
  scrollToMessage?: (messageId: string) => boolean
}

export const EditLastMessageContext = createContext<EditLastMessageContextValue | null>(null)

export function useEditLastMessage() {
  return useContext(EditLastMessageContext)
}

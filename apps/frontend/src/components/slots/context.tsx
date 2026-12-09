import { createContext, useContext, useMemo, type ReactNode } from "react"
import { sharedMessageSlotKey, type ContentRange, type SharedMessageSlot, type SlotMap } from "@threahq/types"

interface SlotsContextValue {
  getSharedMessage: (messageId: string, version: number | null, range: ContentRange | null) => SharedMessageSlot | null
}

const SlotsCtx = createContext<SlotsContextValue | null>(null)

export function SlotsProvider({ map, children }: { map: SlotMap | undefined | null; children: ReactNode }) {
  const value = useMemo<SlotsContextValue>(() => {
    const snapshot = map ?? {}
    return {
      getSharedMessage: (messageId: string, version: number | null, range: ContentRange | null) => {
        const slot = snapshot[sharedMessageSlotKey(messageId, version, range)]
        return slot && slot.type === "sharedMessage" ? slot : null
      },
    }
  }, [map])
  return <SlotsCtx.Provider value={value}>{children}</SlotsCtx.Provider>
}

export function useSharedMessageSlot(
  messageId: string,
  version: number | null = null,
  range: ContentRange | null = null
): SharedMessageSlot | null {
  const ctx = useContext(SlotsCtx)
  if (!ctx) return null
  return ctx.getSharedMessage(messageId, version, range)
}

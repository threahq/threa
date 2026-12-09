import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react"

let externalHeld = false
const holdListeners = new Set<() => void>()

export function setDictationExternalHold(held: boolean): void {
  if (held === externalHeld) return
  externalHeld = held
  for (const listener of holdListeners) listener()
}

export function isDictationExternalHeld(): boolean {
  return externalHeld
}

interface DictationCoordinatorContextValue {
  activate: (stop: () => void) => void
  deactivate: (stop: () => void) => void
}

const DictationCoordinatorContext = createContext<DictationCoordinatorContextValue | null>(null)

const NOOP_COORDINATOR: DictationCoordinatorContextValue = {
  activate: () => {},
  deactivate: () => {},
}

export function DictationCoordinatorProvider({ children }: { children: ReactNode }) {
  const activeStopRef = useRef<(() => void) | null>(null)

  const activate = useCallback((stop: () => void) => {
    const previous = activeStopRef.current
    activeStopRef.current = stop
    if (previous && previous !== stop) previous()
  }, [])

  const deactivate = useCallback((stop: () => void) => {
    if (activeStopRef.current === stop) activeStopRef.current = null
  }, [])

  useEffect(() => {
    const onHoldChange = () => {
      if (isDictationExternalHeld()) activeStopRef.current?.()
    }
    holdListeners.add(onHoldChange)
    return () => {
      holdListeners.delete(onHoldChange)
    }
  }, [])

  const value = useMemo<DictationCoordinatorContextValue>(() => ({ activate, deactivate }), [activate, deactivate])

  return <DictationCoordinatorContext.Provider value={value}>{children}</DictationCoordinatorContext.Provider>
}

export function useDictationCoordinator(): DictationCoordinatorContextValue {
  return useContext(DictationCoordinatorContext) ?? NOOP_COORDINATOR
}

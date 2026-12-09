import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react"

export const FLOATING_COMPOSER_HEIGHT_VAR = "--floating-composer-height"

interface FloatingComposerAnchor {
  el: HTMLElement
  claimantId: string | null
  claim: (id: string) => void
  release: (id: string) => void
}

const FloatingComposerAnchorContext = createContext<FloatingComposerAnchor | null>(null)

export function FloatingComposerAnchorProvider({ el, children }: { el: HTMLElement | null; children: ReactNode }) {
  const [claimantId, setClaimantId] = useState<string | null>(null)
  const claim = useCallback((id: string) => setClaimantId(id), [])
  const release = useCallback((id: string) => setClaimantId((current) => (current === id ? null : current)), [])
  const value = useMemo<FloatingComposerAnchor | null>(
    () => (el ? { el, claimantId, claim, release } : null),
    [el, claimantId, claim, release]
  )
  return <FloatingComposerAnchorContext.Provider value={value}>{children}</FloatingComposerAnchorContext.Provider>
}

export function useFloatingComposerAnchor(): FloatingComposerAnchor | null {
  return useContext(FloatingComposerAnchorContext)
}

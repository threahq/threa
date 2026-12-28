import { useCallback, useEffect, useRef, useState } from "react"

export const ANCHOR_LOAD_MAX_MS = 4000

export type AnchorLoadStatus = "idle" | "loading" | "failed"

interface AnchorLoad {
  opening: object
  targetId: string
  status: Exclude<AnchorLoadStatus, "idle">
}

interface UseAnchorLoadOptions {
  opening: object
  jumpToEvent: (targetId: string) => Promise<boolean | "superseded">
  exitJumpMode: () => void
  cancelPendingJump: (expectedGeneration?: number) => void
  currentJumpGeneration: () => number
}

interface UseAnchorLoadReturn {
  anchorLoad: AnchorLoadStatus
  startAnchorLoad: (targetId: string) => void
  endAnchorLoad: () => void
  giveUpAnchorLoad: () => void
}

export function useAnchorLoad({
  opening,
  jumpToEvent,
  exitJumpMode,
  cancelPendingJump,
  currentJumpGeneration,
}: UseAnchorLoadOptions): UseAnchorLoadReturn {
  const [stored, setStored] = useState<AnchorLoad | null>(null)
  const load = stored?.opening === opening ? stored : null
  const loading = load?.status === "loading" ? load : null
  const giveUpRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (!loading) return
    const fail = () => setStored((current) => (current === loading ? { ...loading, status: "failed" } : current))
    const jump = jumpToEvent(loading.targetId)
    const generation = currentJumpGeneration()
    const giveUp = () => {
      if (currentJumpGeneration() === generation) {
        cancelPendingJump(generation)
        exitJumpMode()
      }
      fail()
    }
    giveUpRef.current = giveUp
    jump.then((result) => {
      if (result !== true) fail()
    }, fail)
    const timer = window.setTimeout(giveUp, ANCHOR_LOAD_MAX_MS)
    return () => {
      window.clearTimeout(timer)
      giveUpRef.current = null
      cancelPendingJump(generation)
    }
  }, [loading, jumpToEvent, exitJumpMode, cancelPendingJump, currentJumpGeneration])

  const startAnchorLoad = useCallback(
    (targetId: string) =>
      setStored((current) => (current?.opening === opening ? current : { opening, targetId, status: "loading" })),
    [opening]
  )
  const endAnchorLoad = useCallback(() => setStored(null), [])
  const giveUpAnchorLoad = useCallback(() => giveUpRef.current?.(), [])

  return { anchorLoad: load?.status ?? "idle", startAnchorLoad, endAnchorLoad, giveUpAnchorLoad }
}

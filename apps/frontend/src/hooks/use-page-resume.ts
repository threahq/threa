import { useEffect, useRef } from "react"

const DEFAULT_AWAY_THRESHOLD_MS = 10_000

export function usePageResume(
  onResume: (awayDurationMs: number) => void,
  awayThresholdMs: number = DEFAULT_AWAY_THRESHOLD_MS
): void {
  const onResumeRef = useRef(onResume)
  onResumeRef.current = onResume

  useEffect(() => {
    let awaySince: number | null = null

    const markAway = () => {
      if (awaySince === null) awaySince = Date.now()
    }

    const markBack = () => {
      if (document.visibilityState !== "visible") return
      const awayDurationMs = awaySince === null ? null : Date.now() - awaySince
      if (awayDurationMs !== null && awayDurationMs >= awayThresholdMs) {
        onResumeRef.current(awayDurationMs)
      }
      awaySince = null
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") markAway()
      else markBack()
    }

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) markBack()
    }

    document.addEventListener("visibilitychange", handleVisibilityChange)
    window.addEventListener("blur", markAway)
    window.addEventListener("focus", markBack)
    window.addEventListener("pagehide", markAway)
    window.addEventListener("pageshow", handlePageShow)
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange)
      window.removeEventListener("blur", markAway)
      window.removeEventListener("focus", markBack)
      window.removeEventListener("pagehide", markAway)
      window.removeEventListener("pageshow", handlePageShow)
    }
  }, [awayThresholdMs])
}

import { createContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from "react"
import {
  NO_CAPTURE,
  PerfCapture,
  armPerfCapture,
  getPerfArmingSources,
  isCaptureArmed,
  isPerfConsentRemembered,
  setPerfConsentArmed,
  setPerfDevArmed,
  shouldArmCapture,
  subscribePerfArming,
  type PerfCaptureLike,
} from "./capture"
import { installCaptureWindowHandle } from "./export"
import { startObservers } from "./observers"

const PerfCaptureContext = createContext<PerfCaptureLike>(NO_CAPTURE)

export function PerfCaptureProvider({ children }: { children: ReactNode }) {
  const sources = useSyncExternalStore(subscribePerfArming, getPerfArmingSources, getPerfArmingSources)

  useEffect(() => {
    setPerfDevArmed(isCaptureArmed())
    if (isPerfConsentRemembered()) setPerfConsentArmed(true)
  }, [])

  const captureRef = useRef<PerfCapture | null>(null)
  const consentRef = useRef(sources.consent)
  if (consentRef.current !== sources.consent) {
    consentRef.current = sources.consent
    captureRef.current = null
  }
  const armed = shouldArmCapture(sources)
  if (armed && captureRef.current === null) captureRef.current = new PerfCapture()
  const capture: PerfCaptureLike = armed && captureRef.current ? captureRef.current : NO_CAPTURE

  useEffect(() => {
    if (capture === NO_CAPTURE) return
    armPerfCapture(capture)
    installCaptureWindowHandle(capture)
    const dispose = startObservers(capture)
    return () => {
      dispose()
      armPerfCapture(NO_CAPTURE)
      capture.clear()
      if (captureRef.current === capture) captureRef.current = null
      if (typeof window !== "undefined") delete (window as Window & { __threaPerfCapture?: unknown }).__threaPerfCapture
    }
  }, [capture])

  return <PerfCaptureContext.Provider value={capture}>{children}</PerfCaptureContext.Provider>
}

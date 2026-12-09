import { useEffect } from "react"
import { usePreferencesOptional } from "@/contexts"
import { rememberPerfConsent, setPerfConsentArmed } from "./capture"

export function PerfCaptureConsentGate({ workspaceId }: { workspaceId: string }) {
  const preferences = usePreferencesOptional()?.preferences
  const consented = preferences ? (preferences.performanceDiagnosticsOptIn ?? false) : null

  useEffect(() => () => setPerfConsentArmed(false), [workspaceId])

  useEffect(() => {
    if (consented === null) return
    setPerfConsentArmed(consented)
    rememberPerfConsent(workspaceId, consented)
  }, [consented, workspaceId])

  return null
}

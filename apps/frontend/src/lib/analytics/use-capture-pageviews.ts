import { useEffect } from "react"
import { useLocation } from "react-router-dom"
import { capture } from "./posthog"

export function useCapturePageviews(): void {
  const { pathname } = useLocation()

  useEffect(() => {
    capture("$pageview")
  }, [pathname])
}

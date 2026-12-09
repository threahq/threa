import { useEffect, useRef } from "react"

interface UseScrollToElementOptions {
  enabled?: boolean
  selector?: string
  behavior?: ScrollBehavior
  block?: ScrollLogicalPosition
  resetKey?: string
}

export function useScrollToElement(options: UseScrollToElementOptions = {}) {
  const { enabled = true, selector, behavior = "smooth", block = "center", resetKey } = options

  const hasScrolled = useRef(false)
  const elementRef = useRef<HTMLElement>(null)

  useEffect(() => {
    hasScrolled.current = false
  }, [resetKey])

  useEffect(() => {
    if (!enabled || hasScrolled.current) return

    const element = selector ? document.querySelector(selector) : elementRef.current

    if (element) {
      element.scrollIntoView({ behavior, block })
      hasScrolled.current = true
    }
  }, [enabled, selector, behavior, block])

  return elementRef
}

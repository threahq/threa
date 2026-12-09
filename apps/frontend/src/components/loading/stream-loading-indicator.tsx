import { useState, useEffect } from "react"
import { cn } from "@/lib/utils"

const INDICATOR_DELAY_MS = 200

interface StreamLoadingIndicatorProps {
  isLoading: boolean
  className?: string
}

export function StreamLoadingIndicator({ isLoading, className }: StreamLoadingIndicatorProps) {
  const [showIndicator, setShowIndicator] = useState(false)

  useEffect(() => {
    if (!isLoading) {
      setShowIndicator(false)
      return
    }

    const timer = setTimeout(() => {
      setShowIndicator(true)
    }, INDICATOR_DELAY_MS)

    return () => clearTimeout(timer)
  }, [isLoading])

  if (!showIndicator) {
    return null
  }

  return (
    <div
      data-testid="stream-loading-indicator"
      className={cn("absolute bottom-0 left-0 right-0 h-0.5 overflow-hidden", className)}
    >
      <div className="h-full w-1/3 animate-indeterminate-progress bg-primary/60" />
    </div>
  )
}

import { type CSSProperties, type ReactNode, useEffect, useState } from "react"
import { cn } from "@/lib/utils"

export const GROW_MS = 450
export const SHRINK_MS = 300

function startArrival(arrivedAt: number | undefined) {
  const elapsed = arrivedAt === undefined ? GROW_MS : performance.now() - arrivedAt
  return { arrivedAt, elapsed, growing: elapsed < GROW_MS }
}

interface PopInProps {
  arrivedAt: number | undefined
  axis?: "x" | "y"
  leaving?: boolean
  className?: string
  children: ReactNode
}

export function PopIn({ arrivedAt, axis = "y", leaving = false, className, children }: PopInProps) {
  const [arrival, setArrival] = useState(() => startArrival(arrivedAt))
  if (arrivedAt !== undefined && arrivedAt !== arrival.arrivedAt) setArrival(startArrival(arrivedAt))
  const { elapsed, growing } = arrival

  useEffect(() => {
    if (!arrival.growing) return
    const timer = window.setTimeout(() => setArrival({ ...arrival, growing: false }), GROW_MS - arrival.elapsed)
    return () => window.clearTimeout(timer)
  }, [arrival])

  const style = growing ? ({ "--pop-in-elapsed": `${Math.round(elapsed)}ms` } as CSSProperties) : undefined
  let motion: string | undefined
  let fx: string | undefined
  if (leaving) {
    motion = axis === "x" ? "pop-out-x" : "pop-out"
    fx = "pop-out-fx"
  } else if (growing) {
    motion = axis === "x" ? "pop-in-grow-x" : "pop-in-grow"
    fx = "pop-in-fx"
  }
  return (
    <div className={cn(className, axis === "x" && "pop-in-x", motion)} style={leaving ? undefined : style}>
      <div className={fx}>{children}</div>
    </div>
  )
}

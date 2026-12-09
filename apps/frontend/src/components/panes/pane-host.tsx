import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react"
import { flushSync } from "react-dom"
import { RevealOnReady } from "@/contexts"
import { cn } from "@/lib/utils"
import { paneLanding, usePaneGlide } from "./pane-glide"

interface PaneHostProps extends HTMLAttributes<HTMLDivElement> {
  columns: string
  rows: string
  glide: boolean
  reshapes: boolean
  ref: RefObject<HTMLDivElement | null>
}

export function PaneHost({ columns, rows, glide, reshapes, className, style, ref, ...rest }: PaneHostProps) {
  usePaneGlide(ref, glide)
  return (
    <PaneGlideContext.Provider value={reshapes}>
      <div
        ref={ref}
        className={cn("relative grid h-full min-h-0", className)}
        style={{ ...style, gridTemplateColumns: columns, gridTemplateRows: rows }}
        {...rest}
      />
    </PaneGlideContext.Provider>
  )
}

interface PaneProps extends HTMLAttributes<HTMLDivElement> {
  area: string
  covered?: boolean
  inert?: boolean
}

const PaneGlideContext = createContext(false)
const PaneCoveredContext = createContext(false)
type Landing = "shown" | "gliding" | "landed" | "revealed"

const PaneLandedContext = createContext<{ landing: Landing; reveal: () => void }>({
  landing: "shown",
  reveal: () => {},
})

export function usePaneCovered(): boolean {
  return useContext(PaneCoveredContext)
}

export function PaneLanded({ fallback, children }: { fallback: ReactNode; children: ReactNode }) {
  const { landing, reveal } = useContext(PaneLandedContext)
  if (landing === "gliding") return fallback
  if (landing === "shown") return children
  return (
    <RevealOnReady revealed={landing === "revealed"} onReveal={reveal} fallback={fallback}>
      {children}
    </RevealOnReady>
  )
}

export function Pane({ area, covered = false, inert = false, className, style, ...rest }: PaneProps) {
  const hidden = usePaneCovered() || covered || inert
  const ref = useRef<HTMLDivElement>(null)
  const [landing, setLanding] = useState<Landing>(useContext(PaneGlideContext) ? "gliding" : "shown")
  useLayoutEffect(() => {
    if (landing !== "gliding") return
    let live = true
    queueMicrotask(() => {
      const glide = live && ref.current ? paneLanding(ref.current) : null
      if (!live) return
      if (!glide) flushSync(() => setLanding("shown"))
      else
        void glide.then(() => {
          if (live) setLanding("landed")
        })
    })
    return () => {
      live = false
    }
  }, [landing])
  const reveal = useCallback(() => setLanding("revealed"), [])
  const landed = useMemo(() => ({ landing, reveal }), [landing, reveal])
  return (
    <PaneCoveredContext.Provider value={hidden}>
      <PaneLandedContext.Provider value={landed}>
        <div
          ref={ref}
          className={cn("min-h-0 min-w-0 overflow-hidden", covered && "invisible", className)}
          style={{ ...style, gridArea: area }}
          inert={covered || inert || undefined}
          {...rest}
        />
      </PaneLandedContext.Provider>
    </PaneCoveredContext.Provider>
  )
}

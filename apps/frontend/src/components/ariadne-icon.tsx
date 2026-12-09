import { cn } from "@/lib/utils"

type IconSize = "xs" | "sm" | "md" | "lg"

const SIZE_MAP: Record<IconSize, number> = {
  xs: 14,
  sm: 18,
  md: 24,
  lg: 32,
}

const STROKE_WIDTH_MAP: Record<IconSize, number> = {
  xs: 6,
  sm: 5,
  md: 4,
  lg: 3,
}

const RIPPLE_STROKE_MAP: Record<IconSize, number> = {
  xs: 4,
  sm: 3,
  md: 2.5,
  lg: 2,
}

interface AriadneIconProps {
  size?: IconSize | number
  animated?: boolean
  loading?: boolean
  className?: string
}

const HEART_PATH =
  "M 50 18 C 28 18, 20 35, 28 48 C 36 61, 50 55, 50 50 C 50 45, 64 39, 72 48 C 80 57, 72 70, 50 82 C 28 70, 20 57, 28 48"

function getStrokeWidth(size: IconSize | number): number {
  if (typeof size !== "number") {
    return STROKE_WIDTH_MAP[size]
  }

  if (size <= 16) return 6
  if (size <= 20) return 5
  if (size <= 28) return 4
  return 3
}

function getRippleStrokeWidth(size: IconSize | number): number {
  if (typeof size !== "number") {
    return RIPPLE_STROKE_MAP[size]
  }

  if (size <= 16) return 4
  if (size <= 20) return 3
  if (size <= 28) return 2.5
  return 2
}

export function AriadneIcon({ size = "md", animated = false, loading = false, className }: AriadneIconProps) {
  const pixelSize = typeof size === "number" ? size : SIZE_MAP[size]

  const strokeWidth = getStrokeWidth(size)
  const rippleStrokeWidth = getRippleStrokeWidth(size)

  if (!animated && !loading) {
    return (
      <svg
        viewBox="0 0 100 100"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        width={pixelSize}
        height={pixelSize}
        className={cn("text-current", className)}
        aria-label="Ariadne"
        role="img"
      >
        <path d={HEART_PATH} stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" fill="none" />
      </svg>
    )
  }

  return (
    <span
      className={cn("relative inline-flex items-center justify-center", className)}
      style={{ width: pixelSize, height: pixelSize }}
      role="img"
      aria-label={loading ? "Ariadne is thinking" : "Ariadne"}
    >
      {loading && (
        <svg
          viewBox="0 0 100 100"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          width={pixelSize}
          height={pixelSize}
          className="absolute inset-0 animate-ariadne-ripple"
        >
          <circle cx="50" cy="50" r="42" stroke="currentColor" strokeWidth={rippleStrokeWidth} fill="none" />
        </svg>
      )}

      <svg
        viewBox="0 0 100 100"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        width={pixelSize}
        height={pixelSize}
        className="animate-ariadne-breathe"
      >
        <path d={HEART_PATH} stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" fill="none" />
      </svg>
    </span>
  )
}

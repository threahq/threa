import { cn } from "@/lib/utils"

type LogoSize = "xs" | "sm" | "md" | "lg" | "xl" | "2xl"

const SIZE_MAP: Record<LogoSize, number> = {
  xs: 16,
  sm: 24,
  md: 32,
  lg: 48,
  xl: 64,
  "2xl": 128,
}

const STROKE_WEIGHTS: Record<LogoSize, { vesica: number; thread: number }> = {
  xs: { vesica: 5, thread: 6 },
  sm: { vesica: 4, thread: 5 },
  md: { vesica: 3.5, thread: 4 },
  lg: { vesica: 3, thread: 3.5 },
  xl: { vesica: 2.5, thread: 3 },
  "2xl": { vesica: 2.5, thread: 3 },
}

interface ThreaLogoProps {
  size?: LogoSize | number
  className?: string
  color?: "auto" | "dark" | "light"
}

function getStrokeColorClass(color: "auto" | "dark" | "light"): string {
  if (color === "auto") return "stroke-[hsl(var(--primary))]"
  if (color === "dark") return "stroke-[#C8A055]"
  return "stroke-[#8B7332]"
}

export function ThreaLogo({ size = "md", className, color = "auto" }: ThreaLogoProps) {
  const pixelSize = typeof size === "number" ? size : SIZE_MAP[size]
  const sizeKey = typeof size === "number" ? getSizeKeyForPixels(size) : size
  const weights = STROKE_WEIGHTS[sizeKey]
  const colorClass = getStrokeColorClass(color)

  return (
    <svg
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      width={pixelSize}
      height={pixelSize}
      className={cn(colorClass, className)}
      aria-label="Threa logo"
      role="img"
    >
      {/* Vesica piscis - the needle's eye */}
      <path
        d="M 50 24 C 64 30, 72 42, 72 50 C 72 58, 64 70, 50 76 C 36 70, 28 58, 28 50 C 28 42, 36 30, 50 24 Z"
        strokeWidth={weights.vesica}
        fill="none"
      />
      {/* Thread - the S-curve passing through */}
      <path
        d="M 50 14 C 47 26, 46 38, 50 50 C 54 62, 53 74, 50 86"
        strokeWidth={weights.thread}
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  )
}

function getSizeKeyForPixels(pixels: number): LogoSize {
  if (pixels <= 16) return "xs"
  if (pixels <= 24) return "sm"
  if (pixels <= 32) return "md"
  if (pixels <= 48) return "lg"
  if (pixels <= 64) return "xl"
  return "2xl"
}

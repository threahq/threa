import type { ReactNode } from "react"
import type { GitHubPrPreviewData } from "@threahq/types"
import { SettingsGearLink } from "@/components/in-context-settings/settings-gear-link"
import { cn } from "@/lib/utils"

export const PREVIEW_CARD_WIDTH = "w-80 max-w-full"

export const GITHUB_OPEN_COLOR = "#22c55e"
export const GITHUB_DONE_COLOR = "#a855f7"
export const GITHUB_CLOSED_COLOR = "#ef4444"

export const PR_STATE_LABELS = { merged: "Merged", closed: "Closed", open: "Open" } as const

export function prStateColor(state: GitHubPrPreviewData["state"]): string {
  if (state === "merged") return GITHUB_DONE_COLOR
  if (state === "closed") return GITHUB_CLOSED_COLOR
  return GITHUB_OPEN_COLOR
}

export function colorWithAlpha(hex: string, alpha: number): string {
  const clean = hex.replace(/^#/, "")
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return `rgba(149, 162, 179, ${alpha})`
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

export function StateLabel({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium leading-tight text-foreground">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
      {children}
    </span>
  )
}

export function MonoTag({ children }: { children: ReactNode }) {
  return <span className="font-mono text-xs text-muted-foreground">{children}</span>
}

export function LabelChip({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-foreground/80">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
      {children}
    </span>
  )
}

export function FieldGrid({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid grid-cols-2 gap-x-4 gap-y-2 text-xs", className)}>{children}</div>
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="mt-0.5 truncate font-medium text-foreground/90">{children}</div>
    </div>
  )
}

export function PreviewSettingsLink() {
  return <SettingsGearLink setting="link-preview-count" label="Link preview settings" />
}

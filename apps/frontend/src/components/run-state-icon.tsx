import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  LoaderCircle,
  type LucideIcon,
} from "@/components/icons"
import { cn } from "@/lib/utils"
import type { RunState } from "@/lib/run-state"

const RUN_STATE_FACE: Record<RunState, { icon: LucideIcon; className: string }> = {
  queued: { icon: CircleDashed, className: "text-muted-foreground" },
  running: { icon: LoaderCircle, className: "text-muted-foreground animate-spin" },
  attention: { icon: CircleAlert, className: "text-primary" },
  done: { icon: CircleCheck, className: "text-emerald-600 dark:text-emerald-400" },
  failed: { icon: CircleX, className: "text-destructive" },
  stopped: { icon: CircleMinus, className: "text-muted-foreground" },
}

export function RunStateIcon({ state, label, className }: { state: RunState; label?: string; className?: string }) {
  const { icon: Icon, className: tone } = RUN_STATE_FACE[state]
  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true }
  return <Icon {...a11y} className={cn("h-4 w-4 shrink-0", tone, className)} />
}

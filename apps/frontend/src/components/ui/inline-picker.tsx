import type { ReactNode } from "react"
import { Select, SelectTrigger } from "@/components/ui/select"

export const INLINE_TRIGGER =
  "relative inline-flex h-auto w-auto rounded-sm border-0 bg-transparent p-0 text-[length:inherit] underline decoration-muted-foreground/60 underline-offset-4 outline-none ring-ring ring-offset-background after:absolute after:-inset-x-2 after:-inset-y-2.5 hover:decoration-current focus:ring-0 focus:ring-offset-0 focus-visible:ring-2 focus-visible:ring-offset-2 [&>svg]:hidden"

export function InlinePicker({
  label,
  value,
  shown,
  onPick,
  children,
}: {
  label: string
  value: string | undefined
  shown: string
  onPick: (value: string) => void
  children: ReactNode
}) {
  return (
    <Select value={value} onValueChange={onPick}>
      <SelectTrigger aria-label={label} className={INLINE_TRIGGER}>
        {shown}
      </SelectTrigger>
      {children}
    </Select>
  )
}

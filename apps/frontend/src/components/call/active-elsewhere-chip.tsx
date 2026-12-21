import { PhoneCall } from "@/components/icons"

export function ActiveElsewhereChip() {
  return (
    <div className="flex items-center gap-2 rounded-control border bg-card px-3 py-1.5 text-xs text-muted-foreground shadow-sm">
      <PhoneCall className="h-3.5 w-3.5" aria-hidden />
      Call active in another tab
    </div>
  )
}

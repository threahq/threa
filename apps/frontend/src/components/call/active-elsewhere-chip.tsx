import { PhoneCall } from "lucide-react"

export function ActiveElsewhereChip() {
  return (
    <div className="flex items-center gap-2 rounded-full border bg-background px-3 py-1.5 text-xs text-muted-foreground shadow-lg">
      <PhoneCall className="h-3.5 w-3.5" aria-hidden />
      Call active in another tab
    </div>
  )
}

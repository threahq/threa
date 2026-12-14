import { LayoutGrid, Users } from "lucide-react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useCallPrefs, setCallLayout } from "@/stores/call-prefs-store"

interface LayoutToggleProps {
  className?: string
}

export function LayoutToggle({ className }: LayoutToggleProps) {
  const { layout } = useCallPrefs()
  return (
    <ToggleGroup
      type="single"
      variant="segmented"
      size="sm"
      role="radiogroup"
      value={layout}
      onValueChange={(next) => {
        if (next === "speaker" || next === "grid") setCallLayout(next)
      }}
      aria-label="Call layout"
      className={className}
    >
      <ToggleGroupItem value="speaker" aria-label="Speaker" title="Speaker layout" className="h-7">
        <Users aria-hidden="true" />
        <span>Speaker</span>
      </ToggleGroupItem>
      <ToggleGroupItem value="grid" aria-label="Grid" title="Grid layout" className="h-7">
        <LayoutGrid aria-hidden="true" />
        <span>Grid</span>
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

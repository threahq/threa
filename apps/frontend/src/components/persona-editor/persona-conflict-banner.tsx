import { Notice } from "@/components/ui/notice"

export function PersonaConflictBanner({ onLoadTheirs }: { onLoadTheirs: () => void }) {
  return (
    <Notice tone="danger">
      Someone else updated this persona while you were editing. Save again to overwrite their version, or{" "}
      <button type="button" className="font-medium underline underline-offset-2" onClick={onLoadTheirs}>
        load their changes
      </button>{" "}
      to start from it.
    </Notice>
  )
}

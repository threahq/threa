export function PersonaConflictBanner({ onLoadTheirs }: { onLoadTheirs: () => void }) {
  return (
    <p className="rounded-control bg-destructive/10 px-3 py-2 text-xs text-destructive">
      Someone else updated this persona while you were editing. Save again to overwrite their version, or{" "}
      <button type="button" className="font-medium underline underline-offset-2" onClick={onLoadTheirs}>
        load their changes
      </button>{" "}
      to start from it.
    </p>
  )
}

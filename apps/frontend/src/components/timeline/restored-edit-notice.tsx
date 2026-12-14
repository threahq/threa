export function RestoredEditNotice({ onDiscard }: { onDiscard: () => void }) {
  return (
    <p role="status" className="mb-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
      Unsaved changes restored
      <span aria-hidden className="text-muted-foreground/30">
        ·
      </span>
      <button
        type="button"
        aria-label="Discard restored changes"
        className="-my-2 px-1 py-2 font-medium hover:text-foreground focus-visible:text-foreground focus-visible:underline focus-visible:outline-none"
        onClick={onDiscard}
      >
        Discard
      </button>
    </p>
  )
}

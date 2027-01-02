export function RestoredEditNotice({ onDiscard }: { onDiscard: () => void }) {
  return (
    <p role="status" className="mb-1 flex items-center gap-2 text-[11px] text-muted-foreground">
      Unsaved changes restored
      <button
        type="button"
        aria-label="Discard restored changes"
        className="-my-2 px-1 py-2 font-medium hover:text-foreground focus-visible:text-foreground focus-visible:underline focus-visible:outline-hidden"
        onClick={onDiscard}
      >
        Discard
      </button>
    </p>
  )
}

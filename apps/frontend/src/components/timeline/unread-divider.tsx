interface UnreadDividerProps {
  isDimmed?: boolean
}

export function UnreadDivider({ isDimmed }: UnreadDividerProps) {
  return (
    <div
      data-unread-divider
      className={`absolute inset-x-timeline-gutter top-3 -translate-y-1/2 z-10 flex items-center gap-3 pointer-events-none transition-colors duration-500 ${
        isDimmed ? "text-muted-foreground" : "text-destructive"
      }`}
    >
      <div className="flex-1 border-t border-current" />
      <span className="text-xs font-medium px-2">New</span>
      <div className="flex-1 border-t border-current" />
    </div>
  )
}

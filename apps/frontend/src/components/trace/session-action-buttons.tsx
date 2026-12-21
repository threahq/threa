import { CircleStop, MessageSquarePlus } from "@/components/icons"

const STOP_HOVER = {
  border: "hsl(0 72% 51% / 0.45)",
  bg: "hsl(0 72% 51% / 0.08)",
  fg: "hsl(0 72% 51%)",
}
const REDIRECT_HOVER = {
  border: "hsl(var(--primary) / 0.45)",
  bg: "hsl(var(--primary) / 0.08)",
  fg: "hsl(var(--primary))",
}

interface SessionActionButtonProps {
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void
  stopPropagation?: boolean
}

function SessionActionButton({
  onClick,
  stopPropagation,
  hover,
  title,
  label,
  icon,
}: SessionActionButtonProps & {
  hover: { border: string; bg: string; fg: string }
  title: string
  label: string
  icon: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={(e) => {
        if (stopPropagation) {
          e.preventDefault()
          e.stopPropagation()
        }
        onClick(e)
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = hover.border
        e.currentTarget.style.backgroundColor = hover.bg
        e.currentTarget.style.color = hover.fg
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = ""
        e.currentTarget.style.backgroundColor = ""
        e.currentTarget.style.color = ""
      }}
      className="shrink-0 inline-flex items-center gap-1.5 rounded-control border border-border/80 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-all duration-150"
      title={title}
    >
      {icon}
      <span className="max-sm:hidden">{label}</span>
    </button>
  )
}

export function StopSessionButton({ onClick, stopPropagation }: SessionActionButtonProps) {
  return (
    <SessionActionButton
      onClick={onClick}
      stopPropagation={stopPropagation}
      hover={STOP_HOVER}
      title="Stop this session — the agent wraps up with what it has so far"
      label="Stop"
      icon={<CircleStop className="h-3.5 w-3.5" />}
    />
  )
}

export function RedirectSessionButton({ onClick, stopPropagation }: SessionActionButtonProps) {
  return (
    <SessionActionButton
      onClick={onClick}
      stopPropagation={stopPropagation}
      hover={REDIRECT_HOVER}
      title="Steer this session with your next message"
      label="Redirect"
      icon={<MessageSquarePlus className="h-3.5 w-3.5" />}
    />
  )
}

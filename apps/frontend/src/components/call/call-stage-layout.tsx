import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { cn } from "@/lib/utils"
import { useWorkspaceUsers } from "@/stores/workspace-store"
import type { CallRosterParticipant } from "@/stores/call-store"
import type { CallFilmstripSide, CallLayout } from "@/stores/call-prefs-store"
import { CallTile } from "./call-tile"

interface CallStageLayoutProps {
  layout: CallLayout
  filmstripSide: CallFilmstripSide
  participants: CallRosterParticipant[]
  currentUserId: string | null
  workspaceId: string | null
  pinnedUserId: string | null
  onPin: (userId: string) => void
  backgroundClassName?: string
}

function gridColsClass(count: number): string {
  if (count <= 1) return "grid-cols-1"
  if (count <= 4) return "grid-cols-2"
  return "grid-cols-3"
}

function SelfPip({ participant, workspaceId }: { participant: CallRosterParticipant; workspaceId: string | null }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const drag = useRef<{ dx: number; dy: number } | null>(null)

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    drag.current = { dx: e.clientX - box.left, dy: e.clientY - box.top }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    const stage = e.currentTarget.parentElement
    if (!d || !stage) return
    const bounds = stage.getBoundingClientRect()
    const box = e.currentTarget.getBoundingClientRect()
    const x = Math.min(Math.max(e.clientX - d.dx - bounds.left, 0), Math.max(bounds.width - box.width, 0))
    const y = Math.min(Math.max(e.clientY - d.dy - bounds.top, 0), Math.max(bounds.height - box.height, 0))
    setPos({ x, y })
  }
  const onPointerUp = () => {
    drag.current = null
  }

  return (
    <div
      className="absolute h-24 w-16 touch-none overflow-hidden rounded-surface shadow-lg"
      style={pos ? { left: pos.x, top: pos.y } : { right: 12, top: 12 }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      data-testid="call-self-pip"
    >
      <CallTile participant={participant} workspaceId={workspaceId} isSelf stage fill />
    </div>
  )
}

export function CallStageLayout({
  layout,
  filmstripSide,
  participants,
  currentUserId,
  workspaceId,
  pinnedUserId,
  onPin,
  backgroundClassName = "bg-call-stage",
}: CallStageLayoutProps) {
  const users = useWorkspaceUsers(workspaceId ?? undefined)
  const joined = participants.filter((p) => p.participantStatus === "joined")
  const self = joined.find((p) => p.userId === currentUserId) ?? null
  const nameFor = (userId: string) => users.find((u) => u.id === userId)?.name ?? "participant"

  if (layout === "grid") {
    return (
      <div
        className={cn(
          "grid min-h-0 flex-1 auto-rows-[minmax(7rem,1fr)] gap-2 overflow-y-auto p-3",
          backgroundClassName,
          gridColsClass(joined.length)
        )}
        data-testid="call-stage-grid"
      >
        {joined.map((p) => (
          <button
            key={p.userId}
            type="button"
            onClick={() => onPin(p.userId)}
            aria-label={`Pin ${nameFor(p.userId)}`}
            data-testid="call-grid-tile"
            className="min-h-0 overflow-hidden rounded-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white"
          >
            <CallTile participant={p} workspaceId={workspaceId} isSelf={p.userId === currentUserId} stage fill />
          </button>
        ))}
      </div>
    )
  }

  const defaultSpeaker = joined.find((p) => p.userId !== currentUserId) ?? self
  const speaker = joined.find((p) => p.userId === pinnedUserId) ?? defaultSpeaker
  const selfPip = self && self !== speaker ? self : null
  const filmstrip = joined.filter((p) => p !== speaker && p !== selfPip)

  return (
    <div
      className={cn("flex min-h-0 flex-1", backgroundClassName, filmstripSide === "side" ? "flex-row" : "flex-col")}
      data-testid="call-stage-speaker"
      data-filmstrip-side={filmstripSide}
    >
      <div className="relative min-h-0 flex-1" data-testid="call-stage-main">
        {speaker && (
          <CallTile
            participant={speaker}
            workspaceId={workspaceId}
            isSelf={speaker.userId === currentUserId}
            stage
            fill
          />
        )}
        {selfPip && <SelfPip participant={selfPip} workspaceId={workspaceId} />}
      </div>

      {filmstrip.length > 0 && (
        <div
          className={cn(
            "flex shrink-0 gap-2",
            filmstripSide === "side" ? "flex-col overflow-y-auto px-2 py-3" : "overflow-x-auto px-3 py-2"
          )}
          data-testid="call-filmstrip"
        >
          {filmstrip.map((p) => (
            <button
              key={p.userId}
              type="button"
              onClick={() => onPin(p.userId)}
              aria-label={`Pin ${nameFor(p.userId)}`}
              data-testid="call-filmstrip-tile"
              className="h-20 w-32 shrink-0 overflow-hidden rounded-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-white"
            >
              <CallTile participant={p} workspaceId={workspaceId} isSelf={p.userId === currentUserId} stage fill />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

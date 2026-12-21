import { useCallback, useRef, useState } from "react"
import { ChevronDown, ChevronUp, LoaderCircle } from "@/components/icons"
import { cn } from "@/lib/utils"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useViewportFrames, type TimelineStripSource } from "./conversation-strip"
import {
  anchorOf,
  rememberedSteps,
  screenSteps,
  type ConversationPart,
  type PartAnchor,
  type PartSteps,
} from "./parts-model"
import type { JumpResult, JumpState } from "./jump"

export interface PartStepperState {
  position: number
  canStep: { previous: boolean; next: boolean }
  count: number
  announcement: string
  step: (direction: -1 | 1) => void
}

interface PartMemory {
  conversationId: string | null
  held: PartAnchor | null
  heldSince: number | string | null
  settled: PartAnchor | null
}

const NO_STEPS: PartSteps = { position: -1, previous: null, next: null }

function partLabel(position: number, count: number): string {
  return position < 0 ? `${count} parts` : `Part ${position + 1} of ${count}`
}

export function usePartStepper({
  conversationId,
  parts,
  source,
  onStep,
}: {
  conversationId: string | null
  parts: readonly ConversationPart[] | null
  source: TimelineStripSource | undefined
  onStep: (part: ConversationPart) => Promise<JumpResult>
}): { stepper: PartStepperState | null; release: () => void } {
  const [steps, setSteps] = useState(NO_STEPS)
  const [announcement, setAnnouncement] = useState("")
  const memoryRef = useRef<PartMemory>({ conversationId, held: null, heldSince: null, settled: null })
  if (memoryRef.current.conversationId !== conversationId) {
    memoryRef.current = { conversationId, held: null, heldSince: null, settled: null }
  }
  const [announcedFor, setAnnouncedFor] = useState(conversationId)
  if (announcedFor !== conversationId) {
    setAnnouncedFor(conversationId)
    setAnnouncement("")
  }

  const show = useCallback(
    (scrolled: boolean) => {
      if (!parts || !source) return
      const memory = memoryRef.current
      if (scrolled && memory.heldSince !== null && memory.heldSince !== source.navigationMark()) memory.held = null
      const remembered = memory.held ?? (scrolled ? null : memory.settled)
      const recalled = remembered && rememberedSteps(parts, source.items, remembered)
      const next = recalled ?? screenSteps(parts, source.readViewport())
      if (!recalled) memory.settled = anchorOf(parts, next)
      setSteps((current) =>
        current.position === next.position && current.previous === next.previous && current.next === next.next
          ? current
          : next
      )
    },
    [parts, source]
  )

  useViewportFrames(source, show)
  const showLatest = useStableCallback(show)

  const release = useStableCallback(() => {
    if (memoryRef.current.held === null) return
    memoryRef.current.held = null
    showLatest(true)
  })

  if (!parts || !source || parts.length < 2) return { stepper: null, release }
  const count = parts.length
  const step = (direction: -1 | 1) => {
    const target = direction < 0 ? steps.previous : steps.next
    if (target === null) return
    const part = parts[target]!
    const anchor: PartAnchor = { messageId: part.key, day: part.day, restart: false }
    memoryRef.current.held = anchor
    memoryRef.current.heldSince = null
    setSteps(rememberedSteps(parts, source.items, anchor) ?? NO_STEPS)
    setAnnouncement(partLabel(target, count))
    void onStep(part).then((result) => {
      const memory = memoryRef.current
      if (memory.held !== anchor) return
      if (result === "shown") {
        memory.settled = anchor
        memory.heldSince = source.navigationMark()
        return
      }
      const failed = result === "unreachable"
      memory.held = failed ? memory.settled : null
      showLatest(!failed)
    })
  }
  return {
    stepper: {
      position: steps.position,
      canStep: { previous: steps.previous !== null, next: steps.next !== null },
      count,
      announcement,
      step,
    },
    release,
  }
}

export function PartStepper({
  stepper,
  jump,
  title,
  compact = false,
}: {
  stepper: PartStepperState
  jump: JumpState | null
  title: string
  compact?: boolean
}) {
  const { position, canStep, count, announcement, step } = stepper
  const button =
    "flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-35 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10"
  return (
    <div
      role="group"
      aria-label={`Parts of ${title}`}
      data-panel-control=""
      aria-busy={jump === "pending"}
      className={cn("flex min-w-0 items-center gap-0.5", !compact && "flex-col items-stretch pb-1 pl-6 pr-1")}
    >
      <div className="flex items-center gap-0.5">
        {!compact && (
          <span aria-hidden className="flex-1 text-[11px] text-muted-foreground">
            Part
          </span>
        )}
        <button
          type="button"
          aria-label="Previous part"
          disabled={!canStep.previous}
          onClick={() => step(-1)}
          className={button}
        >
          <ChevronUp className="h-3.5 w-3.5" aria-hidden />
        </button>
        <span
          data-testid="part-position"
          className="flex min-w-[3.2rem] items-center justify-center gap-1 text-center text-[11px] tabular-nums text-foreground"
        >
          {jump === "pending" && <LoaderCircle aria-hidden className="h-3 w-3 animate-spin text-muted-foreground" />}
          <span className="sr-only">{partLabel(position, count)}</span>
          <span aria-hidden>{position < 0 ? `${count} parts` : `${position + 1} of ${count}`}</span>
        </span>
        <button
          type="button"
          aria-label="Next part"
          disabled={!canStep.next}
          onClick={() => step(1)}
          className={button}
        >
          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
      {jump === "failed" && (
        <span aria-hidden className="truncate text-[11px] text-muted-foreground">
          {compact ? "Couldn't load" : "Couldn't load that part"}
        </span>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {jump === "failed" ? "Couldn't load that part" : announcement}
      </span>
    </div>
  )
}

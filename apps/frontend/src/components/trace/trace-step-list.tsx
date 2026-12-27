import { useRef, useEffect, useMemo, useState, type ReactNode } from "react"
import {
  PI_TOOL_TRACE_FORMAT,
  PiToolTraceSectionLabels,
  type AgentSessionStep,
  type AgentStepType,
} from "@threahq/types"
import type { StreamingSubstep } from "@/hooks/use-agent-trace"
import { getCachedDecryption } from "@/lib/crypto/decrypt-cache"
import { useDecryptionsVersion } from "@/hooks/use-decryptions-version"
import { TraceStep } from "./trace-step"
import { cn } from "@/lib/utils"
import { formatDuration } from "@/lib/dates"
import { STEP_DISPLAY_CONFIG } from "@/lib/step-config"
import { useIsMobile } from "@/hooks/use-mobile"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ChevronRight, LoaderCircle, SquareTerminal } from "@/components/icons"

const WORK_CONFIG = STEP_DISPLAY_CONFIG.tool_call
const workHue = (alpha?: number) =>
  `hsl(${WORK_CONFIG.hue} ${WORK_CONFIG.saturation}% ${WORK_CONFIG.lightness}%${alpha === undefined ? "" : ` / ${alpha}`})`

const MAX_TOOL_CHIPS = 3
const MAX_TOOL_CHIPS_MOBILE = 2

interface TraceStepListProps {
  steps: AgentSessionStep[]
  highlightMessageId: string | null
  workspaceId: string
  streamId: string
  userId?: string | null
  personaId?: string | null
  streamingSubsteps?: Partial<Record<AgentStepType, StreamingSubstep[]>>
  isSessionRunning?: boolean
  onStopSession?: () => void
  onRedirectSession?: () => void
}

type TraceStepDisplayItem =
  | { kind: "step"; step: AgentSessionStep }
  | { kind: "phase"; id: string; tools: AgentSessionStep[] }

export function TraceStepList({
  steps,
  highlightMessageId,
  workspaceId,
  streamId,
  userId,
  personaId,
  streamingSubsteps,
  isSessionRunning = false,
  onStopSession,
  onRedirectSession,
}: TraceStepListProps) {
  const highlightRef = useRef<HTMLDivElement>(null)
  useDecryptionsVersion(sealedStepIds(steps))
  const displayItems = groupBotWorkByThinking(steps)
  let latestPhaseIndex = -1
  for (let index = displayItems.length - 1; index >= 0; index--) {
    if (displayItems[index]?.kind === "phase") {
      latestPhaseIndex = index
      break
    }
  }
  const newerThinkingExists = displayItems
    .slice(latestPhaseIndex + 1)
    .some((item) => item.kind === "step" && item.step.stepType === "thinking")
  const latestPhase = latestPhaseIndex >= 0 ? displayItems[latestPhaseIndex] : undefined
  const activePhaseId =
    isSessionRunning && latestPhase?.kind === "phase" && !newerThinkingExists ? latestPhase.id : null

  useEffect(() => {
    if (highlightMessageId && highlightRef.current) {
      setTimeout(() => {
        highlightRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })
      }, 100)
    }
  }, [highlightMessageId, steps])

  if (steps.length === 0) {
    return <div className="p-6 text-center text-muted-foreground">No steps recorded yet.</div>
  }

  const renderStep = (step: AgentSessionStep, collapsible = false) => {
    const isHighlighted = highlightMessageId !== null && step.messageId === highlightMessageId
    const isInProgress = !step.completedAt
    const liveSubsteps = isInProgress ? streamingSubsteps?.[step.stepType] : undefined
    return (
      <div
        key={step.id}
        ref={isHighlighted ? highlightRef : undefined}
        className={cn(isHighlighted && "ring-2 ring-primary/20 ring-inset")}
      >
        <TraceStep
          step={step}
          collapsible={collapsible}
          highlighted={isHighlighted}
          workspaceId={workspaceId}
          streamId={streamId}
          userId={userId}
          personaId={personaId}
          liveSubsteps={liveSubsteps}
          onStopSession={onStopSession}
          onRedirectSession={onRedirectSession}
        />
      </div>
    )
  }

  return (
    <div>
      {displayItems.map((item) => {
        if (item.kind === "step") return renderStep(item.step, item.step.stepType !== "thinking")
        return (
          <BotWorkingSection
            key={item.id}
            tools={item.tools}
            active={item.id === activePhaseId}
            sessionRunning={isSessionRunning}
            highlightedMessageId={highlightMessageId}
            renderStep={renderStep}
          />
        )
      })}
    </div>
  )
}

function BotWorkingSection({
  tools,
  active,
  sessionRunning,
  highlightedMessageId,
  renderStep,
}: {
  tools: AgentSessionStep[]
  active: boolean
  sessionRunning: boolean
  highlightedMessageId: string | null
  renderStep: (step: AgentSessionStep) => ReactNode
}) {
  const isMobile = useIsMobile()
  const errorCount = tools.filter((step) => step.stepType === "tool_error").length
  const containsHighlight =
    highlightedMessageId !== null && tools.some((step) => step.messageId === highlightedMessageId)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const open = containsHighlight || detailsOpen
  const lastTool = tools.at(-1)!
  const running = active || (sessionRunning && tools.some((step) => !step.completedAt))
  const preview = running ? toolPreview(resolveStepContent(lastTool)) : null

  const calls = useMemo(() => deriveToolCalls(tools), [tools])
  const callCount = calls.length
  const toolLabel = `${callCount} tool ${callCount === 1 ? "call" : "calls"}`
  const totalDurationMs = calls.reduce((sum, call) => sum + (call.durationMs ?? 0), 0)
  const allChips = dedupeChips(calls)
  const chips = allChips.slice(0, isMobile ? MAX_TOOL_CHIPS_MOBILE : MAX_TOOL_CHIPS)
  const hiddenChipCount = allChips.length - chips.length

  return (
    <div className="border-b border-border" style={{ background: workHue(open ? 0.05 : 0.035) }}>
      <Collapsible open={open} onOpenChange={setDetailsOpen}>
        <CollapsibleTrigger className="group flex min-h-11 w-full flex-wrap items-center gap-x-2.5 gap-y-1 py-2 pl-6 pr-4 text-left transition-colors hover:bg-foreground/[0.03]">
          <span
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-control"
            style={{ background: workHue(0.12), color: workHue(), boxShadow: `inset 0 0 0 1px ${workHue(0.22)}` }}
          >
            {running ? (
              <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <SquareTerminal className="h-3.5 w-3.5" />
            )}
          </span>
          <span className="shrink-0 text-xs font-medium" style={{ color: workHue() }}>
            Working
          </span>
          <span className="sr-only">{running ? "Working in progress" : "Working complete"}</span>
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{toolLabel}</span>
          {totalDurationMs > 0 && (
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
              {formatDuration(totalDurationMs)}
            </span>
          )}
          {errorCount > 0 && (
            <span className="shrink-0 text-[11px] font-medium text-destructive">
              {errorCount} {errorCount === 1 ? "error" : "errors"}
            </span>
          )}

          {preview && (
            <span className="order-last flex min-w-0 basis-full flex-col gap-0.5 sm:order-none sm:basis-0 sm:flex-1 sm:flex-row sm:items-baseline sm:gap-2">
              <span className="truncate font-mono text-[11.5px] text-foreground/90">{preview.headline}</span>
              {preview.detail && <span className="truncate text-[11px] text-muted-foreground">{preview.detail}</span>}
            </span>
          )}
          {!preview && !open && (
            <span className="order-last flex min-w-0 basis-full items-center gap-1.5 overflow-hidden sm:order-none sm:basis-0 sm:flex-1">
              {chips.map((chip) => (
                <ToolChip key={chip.key} chip={chip} />
              ))}
              {hiddenChipCount > 0 && (
                <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">+{hiddenChipCount}</span>
              )}
            </span>
          )}

          <ChevronRight
            className="ml-auto h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-90"
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="border-t bg-background/60" style={{ borderColor: workHue(0.18) }}>
            {tools.map((step) => renderStep(step))}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function ToolChip({ chip }: { chip: ToolChipItem }) {
  const isError = chip.isError
  const label = chip.count > 1 ? `${chip.headline} ×${chip.count}` : chip.headline
  return (
    <span
      className={cn(
        "max-w-[42vw] shrink-0 truncate rounded-inline px-2 py-0.5 font-mono text-[10.5px] leading-[1.45] sm:max-w-[180px]",
        isError ? "bg-destructive/10 text-destructive ring-1 ring-inset ring-destructive/25" : "text-foreground/75"
      )}
      style={isError ? undefined : { background: workHue(0.09), boxShadow: `inset 0 0 0 1px ${workHue(0.22)}` }}
    >
      {label}
    </span>
  )
}

interface ToolCall {
  key: string
  headline: string
  isError: boolean
  durationMs?: number
}

type ToolChipItem = ToolCall & { count: number }

function deriveToolCalls(tools: AgentSessionStep[]): ToolCall[] {
  const calls: ToolCall[] = []
  const openIndices: number[] = []

  for (const step of tools) {
    const content = resolveStepContent(step)
    const headline = toolPreview(content)?.headline ?? "Tool call"
    const role = toolStepRole(content)
    const isError = step.stepType === "tool_error"

    if (role === "single" || (role === "use" && !step.completedAt)) {
      calls.push({ key: step.id, headline, isError, durationMs: step.duration })
      continue
    }

    if (role === "result" && openIndices.length > 0) {
      const matchAt = openIndices.findIndex((index) => calls[index].headline === headline)
      const [closedIndex] = openIndices.splice(matchAt >= 0 ? matchAt : 0, 1)
      if (isError) calls[closedIndex].isError = true
      continue
    }
    if (role === "unknown" && openIndices.length === 0) {
      const last = calls.at(-1)
      if (last && last.headline === headline) {
        if (isError) last.isError = true
        continue
      }
    }
    calls.push({ key: step.id, headline, isError })
    if (role === "use") openIndices.push(calls.length - 1)
  }

  return calls
}

function dedupeChips(calls: ToolCall[]): ToolChipItem[] {
  const chips: ToolChipItem[] = []
  for (const call of calls) {
    const last = chips.at(-1)
    if (last && last.headline === call.headline && last.isError === call.isError) {
      last.count += 1
      continue
    }
    chips.push({ ...call, count: 1 })
  }
  return chips
}

function toolStepRole(content: unknown): "use" | "result" | "single" | "unknown" {
  const parsed = parseToolTrace(content)
  if (!parsed || !Array.isArray(parsed.sections)) return "unknown"
  let hasUse = false
  let hasResult = false
  for (const section of parsed.sections as unknown[]) {
    if (!section || typeof section !== "object" || !("label" in section)) continue
    const label = section.label
    if (label === PiToolTraceSectionLabels.OUTPUT || label === PiToolTraceSectionLabels.ERROR_OUTPUT) hasResult = true
    if (label === PiToolTraceSectionLabels.ARGUMENTS || label === PiToolTraceSectionLabels.DETAILS) hasUse = true
  }
  if (hasUse && hasResult) return "single"
  if (hasResult) return "result"
  if (hasUse) return "use"
  return "single"
}

function sealedStepIds(steps: AgentSessionStep[]): string[] {
  return steps.filter((step) => step.content === undefined || step.content === null).map((step) => step.id)
}

function resolveStepContent(step: AgentSessionStep): unknown {
  if (step.content !== undefined && step.content !== null) return step.content
  const cached = getCachedDecryption(step.id)
  return cached?.status === "decrypted" ? cached.value?.contentMarkdown : undefined
}

function groupBotWorkByThinking(steps: AgentSessionStep[]): TraceStepDisplayItem[] {
  const items: TraceStepDisplayItem[] = []
  let activePhase: Extract<TraceStepDisplayItem, { kind: "phase" }> | null = null

  for (const step of steps) {
    if (step.stepType === "thinking") {
      items.push({ kind: "step", step })
      activePhase = null
      continue
    }
    if (isLowLevelBotToolStep(step)) {
      if (!activePhase) {
        activePhase = { kind: "phase", id: `work-${step.id}`, tools: [] }
        items.push(activePhase)
      }
      activePhase.tools.push(step)
      continue
    }
    items.push({ kind: "step", step })
  }

  return items
}

function isLowLevelBotToolStep(step: AgentSessionStep): boolean {
  if (step.stepType !== "tool_call" && step.stepType !== "tool_error") return false
  const content = resolveStepContent(step)
  return parseToolTrace(content)?.format === PI_TOOL_TRACE_FORMAT || looksLikeTruncatedToolTrace(content)
}

function toolPreview(content: unknown): { headline: string; detail: string | null } | null {
  const parsed = parseToolTrace(content)
  if (!parsed) {
    return looksLikeTruncatedToolTrace(content) ? { headline: "Tool trace was truncated", detail: null } : null
  }
  const headline = typeof parsed.headline === "string" && parsed.headline.trim() ? parsed.headline.trim() : "Tool call"
  const sections: unknown[] = Array.isArray(parsed.sections) ? parsed.sections : []
  const lastSection = sections.at(-1)
  const body =
    lastSection && typeof lastSection === "object" && "body" in lastSection && typeof lastSection.body === "string"
      ? lastSection.body
      : ""
  const firstLine = body
    .split("\n")
    .map((line: string) => line.trim())
    .find(Boolean)
  let detail = firstLine ?? null
  if (detail && detail.length > 140) detail = `${detail.slice(0, 137)}...`
  return { headline, detail }
}

function parseToolTrace(content: unknown): Record<string, unknown> | null {
  if (content && typeof content === "object") return content as Record<string, unknown>
  if (typeof content !== "string") return null
  try {
    const parsed = JSON.parse(content)
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function looksLikeTruncatedToolTrace(content: unknown): boolean {
  return (
    typeof content === "string" && new RegExp(`^\\s*\\{\\s*"format"\\s*:\\s*"${PI_TOOL_TRACE_FORMAT}"`).test(content)
  )
}

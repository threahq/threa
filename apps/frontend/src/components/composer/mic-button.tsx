import type { JSONContent, VoiceReplacementAckStatus, VoiceTranscriptReplacementSourceV4 } from "@threahq/types"
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react"
import { toast } from "sonner"
import { Mic, LoaderCircle, TriangleAlert, X } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatClock } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { useVoiceDictation, type VoiceDictationState } from "@/hooks/use-voice-dictation"
import { DictationChunkInspector } from "@/components/editor/dictation-chunk-inspector"

const NEAR_CAP_MS = 60_000

export function recordingRingShadow(level: number): string {
  const l = Math.max(0, Math.min(1, level))
  return [
    `0 0 0 ${(1 + l * 1).toFixed(2)}px hsl(var(--destructive) / ${(0.3 + l * 0.25).toFixed(3)})`,
    `0 0 0 ${(2.5 + l * 4).toFixed(2)}px hsl(var(--destructive) / ${(0.08 + l * 0.1).toFixed(3)})`,
  ].join(", ")
}

function actionLabelFor(state: VoiceDictationState): string {
  if (state === "recording") return "Stop dictation"
  if (state === "error") return "Retry dictation"
  return "Dictate a message"
}

function tooltipFor(args: {
  supported: boolean
  unsupportedReason: string | null
  state: VoiceDictationState
  error: string | null
}): string {
  if (!args.supported) return args.unsupportedReason ?? "Voice input isn't available"
  if (args.state === "recording") return "Stop dictation"
  if (args.state === "connecting") return "Starting…"
  if (args.state === "error") return args.error ?? "Dictation failed — tap to retry"
  return "Dictate a message"
}

export interface MicButtonHandle {
  prepareSendAsIs: () => void
  abort: () => void
}

interface MicButtonProps {
  workspaceId: string
  onInsertText: (text: string, options?: { joinPrevious?: boolean }) => void
  onInterimText?: (text: string) => void
  onActiveChange?: (active: boolean) => void
  onInsertPolishedChunk?: (args: {
    chunkId: string
    contentJson: JSONContent
    afterChunkId?: string
    joinPrevious?: boolean
  }) => boolean
  onChunkSwap?: (args: { chunkId: string; contentJson: JSONContent }) => boolean
  onChunksReplace?: (args: {
    sources: VoiceTranscriptReplacementSourceV4[]
    resultChunkId: string
    contentJson: JSONContent
  }) => VoiceReplacementAckStatus
  onLockChunk?: (args: { chunkId: string }) => void
  onLockAllChunks?: () => void
  onGetChunkContent?: (chunkId: string) => JSONContent | null
  onGetDraftContext?: () => { before: string; after: string } | null
  disabled?: boolean
  blockedReason?: string
  className?: string
  language?: string
}

export const MicButton = forwardRef<MicButtonHandle, MicButtonProps>(function MicButton(
  {
    workspaceId,
    onInsertText,
    onInterimText,
    onActiveChange,
    onInsertPolishedChunk,
    onChunkSwap,
    onChunksReplace,
    onLockChunk,
    onLockAllChunks,
    onGetChunkContent,
    onGetDraftContext,
    disabled,
    blockedReason,
    className,
    language,
  },
  ref
) {
  const {
    state,
    supported,
    unsupportedReason,
    error,
    interimText,
    level,
    elapsedMs,
    maxDurationMs,
    chunks,
    hasUnlockedChunks,
    showOriginal,
    setShowOriginal,
    noAudioWarning,
    dismissNoAudioWarning,
    dismissError,
    start,
    stop,
    prepareSendAsIs,
    abort,
  } = useVoiceDictation({
    workspaceId,
    onCommittedText: onInsertText,
    onPolishedChunkInserted: onInsertPolishedChunk,
    onChunkSwap,
    onChunksReplace,
    onLockChunk,
    onLockAllChunks,
    onGetChunkContent,
    onGetDraftContext,
    language,
  })

  useImperativeHandle(ref, () => ({ prepareSendAsIs, abort }), [prepareSendAsIs, abort])

  const isActive = state === "connecting" || state === "recording" || state === "stopping"
  const onActiveChangeRef = useRef(onActiveChange)
  onActiveChangeRef.current = onActiveChange
  useEffect(() => {
    onActiveChangeRef.current?.(isActive)
  }, [isActive])
  useEffect(() => {
    return () => onActiveChangeRef.current?.(false)
  }, [])

  const onInterimTextRef = useRef(onInterimText)
  onInterimTextRef.current = onInterimText
  useEffect(() => {
    onInterimTextRef.current?.(interimText)
  }, [interimText])
  useEffect(() => {
    return () => onInterimTextRef.current?.("")
  }, [])

  const tooltip = blockedReason ?? tooltipFor({ supported, unsupportedReason, state, error })

  const prefersReducedMotion = useRef(
    typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ).current

  const recording = state === "recording"
  const actionLabel = actionLabelFor(state)
  const remainingMs = maxDurationMs !== null ? maxDurationMs - elapsedMs : null
  const nearCap = remainingMs !== null && remainingMs <= NEAR_CAP_MS
  const recordingStyle = recording && !prefersReducedMotion ? { boxShadow: recordingRingShadow(level) } : undefined

  const handleClick = () => {
    if (blockedReason) {
      toast.info(blockedReason)
      return
    }
    if (state === "recording" || state === "connecting") {
      stop()
      return
    }
    if (state === "stopping") return
    start()
  }

  const polishPillVisible = hasUnlockedChunks
  const polishLabel = showOriginal ? "Showing original" : "Showing polished"
  const polishToggleAria = showOriginal ? "Switch to polished transcript" : "Switch to original transcript"

  return (
    <span className="relative inline-flex">
      {hasUnlockedChunks && <DictationChunkInspector chunks={chunks} onToggle={() => setShowOriginal(!showOriginal)} />}
      {recording && noAudioWarning && (
        <span
          role="status"
          className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 flex max-w-[16rem] -translate-x-1/2 justify-center"
        >
          <button
            type="button"
            aria-label="Dismiss audio warning"
            onClick={(e) => {
              e.stopPropagation()
              dismissNoAudioWarning()
            }}
            className="pointer-events-auto relative flex select-none items-center gap-1.5 rounded-control bg-foreground px-2.5 py-1.5 text-left text-[11px] font-medium leading-snug text-background shadow-lg transition-opacity hover:opacity-90 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1 duration-150"
          >
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            <span>{noAudioWarning}</span>
            <X className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
            <span
              aria-hidden
              className="absolute left-1/2 top-full size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] bg-foreground"
            />
          </button>
        </span>
      )}
      {recording && !polishPillVisible && !noAudioWarning && (
        <span
          className={cn(
            "pointer-events-none absolute bottom-full left-1/2 mb-1 -translate-x-1/2 select-none rounded-control px-1.5 py-0.5 text-[10px] font-medium tabular-nums leading-none whitespace-nowrap",
            nearCap ? "bg-destructive text-destructive-foreground" : "bg-muted text-muted-foreground"
          )}
        >
          {nearCap && remainingMs !== null ? `${formatClock(remainingMs / 1000)} left` : formatClock(elapsedMs / 1000)}
        </span>
      )}
      {polishPillVisible && (
        <span className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 -translate-x-1/2 flex items-center gap-1 select-none whitespace-nowrap">
          {recording && (
            <span
              className={cn(
                "rounded-control px-1.5 py-0.5 text-[10px] font-medium tabular-nums leading-none",
                nearCap ? "bg-destructive text-destructive-foreground" : "bg-muted text-muted-foreground"
              )}
            >
              {nearCap && remainingMs !== null
                ? `${formatClock(remainingMs / 1000)} left`
                : formatClock(elapsedMs / 1000)}
            </span>
          )}
          <button
            type="button"
            aria-pressed={!showOriginal}
            aria-label={polishToggleAria}
            onClick={(e) => {
              e.stopPropagation()
              setShowOriginal(!showOriginal)
            }}
            className={cn(
              "pointer-events-auto inline-flex items-center gap-1 rounded-control border px-2 py-0.5 text-[10px] font-medium leading-none shadow-xs transition-colors",
              showOriginal
                ? "border-border bg-background text-muted-foreground hover:bg-muted"
                : "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15"
            )}
          >
            {polishLabel}
          </button>
        </span>
      )}
      {state === "error" && error && (
        <span
          role="status"
          className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 flex max-w-[15rem] -translate-x-1/2 justify-center"
        >
          <button
            type="button"
            aria-label="Dismiss dictation error"
            onClick={(e) => {
              e.stopPropagation()
              dismissError()
            }}
            className="pointer-events-auto relative flex select-none items-center gap-1.5 rounded-control bg-destructive px-2.5 py-1.5 text-left text-[11px] font-medium leading-snug text-destructive-foreground shadow-lg ring-1 ring-inset ring-white/15 transition-opacity hover:opacity-90 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-1 duration-150"
          >
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
            <X className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
            <span
              aria-hidden
              className="absolute left-1/2 top-full size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1px] bg-destructive"
            />
          </button>
        </span>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={blockedReason ? "Dictation is off" : actionLabel}
            aria-pressed={state === "recording"}
            className={cn(
              "shrink-0 transition-shadow duration-100",
              recording && "bg-destructive/15 text-destructive",
              blockedReason && "opacity-50",
              className
            )}
            style={recordingStyle}
            onClick={handleClick}
            disabled={disabled || !supported || state === "stopping"}
          >
            {state === "connecting" || state === "stopping" ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <Mic className="h-4 w-4" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-xs">
          {tooltip}
        </TooltipContent>
      </Tooltip>
    </span>
  )
})

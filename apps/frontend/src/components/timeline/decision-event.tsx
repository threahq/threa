import { useRef, useState } from "react"
import { toast } from "sonner"
import { Check, LoaderCircle, TimerOff, X } from "@/components/icons"
import {
  AgentApprovalOptionIds,
  DECISION_NOTE_MAX_CHARS,
  type DecisionOption,
  type DecisionRequest,
  type DecisionRequestedEventPayload,
  type DecisionResolution,
  type DecisionResolvedEventPayload,
  type EnclaveStreamEnvelope,
  type DecisionRequestStatus,
  type StreamEvent,
  type ThreadSummary,
} from "@threahq/types"
import { decisionsApi } from "@/api"
import { ApiError } from "@/api/client"
import { ActorAvatar } from "@/components/actor-avatar"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { useActors, useThreadDraft } from "@/hooks"
import { useDecryptedDecision } from "@/hooks/use-decrypted-decision"
import { APPROVAL_NOTE_LABEL, approvalOptionCopy, approvalPresentation } from "@/lib/agent-approvals"
import { formatRelativeTime } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { AgentApprovalBody } from "./agent-approval-body"
import { ThreadSlot } from "./thread-slot"
import { useHostArchived } from "./host-archived-context"
import { useThreadAnchor } from "./use-thread-anchor"
import { surfaceVariants } from "@/components/ui/surface"

interface DecisionEventProps {
  event: StreamEvent
  workspaceId: string
  streamId: string
  statusPatch?: DecisionResolvedEventPayload
  isThreadParent?: boolean
}

interface DecisionSnapshot {
  status: DecisionRequestStatus
  resolution?: DecisionResolution
  version: number
}

function buttonVariantFor(tone: DecisionOption["tone"]): "default" | "outline" {
  return tone === "primary" ? "default" : "outline"
}

const OPEN_BUTTON_CLASS: Record<DecisionOption["tone"], string> = {
  primary: "shadow-[inset_0_1px_0_hsl(0_0%_100%/0.18),0_1px_2px_hsl(var(--foreground)/0.12)]",
  neutral: "bg-card shadow-sm",
  destructive:
    "bg-card text-destructive shadow-sm hover:border-destructive/30 hover:bg-destructive/[0.06] hover:text-destructive",
}

const OUTCOME_ICON_CLASS: Record<DecisionOption["tone"], string> = {
  primary: "text-primary",
  neutral: "text-muted-foreground",
  destructive: "text-destructive",
}

const APPROVED_LOSE_ICON_CLASS = "text-[hsl(var(--muted-foreground-strong))]"

const DECISION_DECRYPT_NOTICE_TEXT: Record<"locked" | "pending" | "failed", string> = {
  locked: "Unlock this scratchpad to read this decision",
  pending: "Decrypting…",
  failed: "Couldn't decrypt this decision",
}

export function DecisionEvent({ event, workspaceId, streamId, statusPatch, isThreadParent }: DecisionEventProps) {
  const payload = event.payload as
    | (DecisionRequestedEventPayload & { threadId?: string; replyCount?: number; threadSummary?: ThreadSummary })
    | undefined
  const { getActorName, getBot } = useActors(workspaceId)
  const [note, setNote] = useState("")
  const [pendingOptionId, setPendingOptionId] = useState<string | null>(null)
  const [local, setLocal] = useState<DecisionSnapshot | null>(null)
  const highestPatch = useRef<DecisionResolvedEventPayload | null>(null)

  const { effectiveThreadId, draftPanelId } = useThreadAnchor(workspaceId, streamId, event.id, {
    threadId: payload?.threadId,
  })
  const threadDraft = useThreadDraft(workspaceId, event.id, effectiveThreadId)
  const hostArchived = useHostArchived()

  const decision = payload?.decision
  if (decision && statusPatch && statusPatch.version >= decision.version) {
    const seen = highestPatch.current
    if (!seen || statusPatch.version > seen.version) highestPatch.current = statusPatch
  }

  const patch = highestPatch.current
  let snapshot: DecisionSnapshot | null = decision
    ? { status: decision.status, resolution: decision.resolution, version: decision.version }
    : null
  if (snapshot && patch && patch.version >= snapshot.version) {
    snapshot = { status: patch.status, resolution: patch.resolution, version: patch.version }
  }
  if (snapshot && local && local.version >= snapshot.version) snapshot = local

  const sealed = useDecryptedDecision(workspaceId, decision, snapshot?.resolution)

  if (!payload || !decision || !snapshot) return null

  const { status, resolution, version } = snapshot
  const open = status === "open"

  const fallbackRequesterLabel = decision.requesterUserApiKeyId ? "Your agent" : "A bot"
  const requesterLabel =
    (decision.requesterBotId ? getBot(decision.requesterBotId)?.name : null) ?? fallbackRequesterLabel

  const cardIsSealed = sealed.status !== "plaintext"
  const unreadable = cardIsSealed && sealed.status !== "decrypted" ? sealed.status : null
  const title = sealed.content?.title ?? decision.title
  const bodyMarkdown = cardIsSealed ? sealed.content?.bodyMarkdown : decision.bodyMarkdown
  const presentation = payload.approval ? approvalPresentation(payload.approval.subject) : null
  const approval = presentation ? payload.approval : undefined
  const copyFor = (option: DecisionOption) => (presentation ? approvalOptionCopy(presentation, option.id) : null)
  const toneFor = (option: DecisionOption) => copyFor(option)?.tone ?? option.tone
  const labelFor = (option: DecisionOption) => {
    const copy = copyFor(option)
    if (copy) return open ? copy.label : copy.outcomeLabel
    return sealed.content?.optionLabels[option.id] ?? option.label
  }
  const shownNote = cardIsSealed ? sealed.note : resolution?.note

  const handleResolve = async (optionId: string) => {
    if (!open || pendingOptionId) return
    setPendingOptionId(optionId)
    const trimmed = note.trim()
    try {
      let sealedNote: { ciphertext: string; envelope: EnclaveStreamEnvelope } | undefined
      if (cardIsSealed && trimmed.length > 0) {
        if (!sealed.sealNote) {
          toast.error("Unlock this scratchpad before answering")
          return
        }
        try {
          sealedNote = await sealed.sealNote(trimmed)
        } catch {
          toast.error("Couldn't seal your note")
          return
        }
      }
      const { decision: resolved } = await decisionsApi.resolve(workspaceId, decision.id, {
        optionId,
        note: !cardIsSealed && trimmed.length > 0 ? trimmed : undefined,
        sealedNote,
        version,
      })
      setLocal({ status: resolved.status, resolution: resolved.resolution, version: resolved.version })
    } catch (error) {
      if (ApiError.isApiError(error) && error.code === "DECISION_NOT_OPEN") {
        toast.info("This decision was already answered")
        const winner = error.details as Partial<DecisionRequest> | undefined
        if (winner && typeof winner.version === "number" && typeof winner.status === "string") {
          setLocal({ status: winner.status, resolution: winner.resolution, version: winner.version })
        }
      } else {
        toast.error("Couldn't record your answer")
      }
    } finally {
      setPendingOptionId(null)
    }
  }

  const chosenOption = resolution ? decision.options.find((option) => option.id === resolution.optionId) : undefined
  const chosenLabel = chosenOption ? labelFor(chosenOption) : (resolution?.optionId ?? null)
  const chosenTone: DecisionOption["tone"] = chosenOption ? toneFor(chosenOption) : "neutral"
  let terminalLine: string | null = unreadable ? null : chosenLabel
  if (!terminalLine && status === "cancelled") terminalLine = "Cancelled"
  if (!terminalLine && status === "expired") terminalLine = "Expired"
  const deciderName = resolution?.decidedBy ? getActorName(resolution.decidedBy, "user") : null
  let decidedAgo = resolution?.decidedAt ? formatRelativeTime(new Date(resolution.decidedAt)) : null
  const expiredApproval = presentation !== null && status === "expired"
  if (expiredApproval && !decidedAgo && decision.expiresAt) {
    decidedAgo = formatRelativeTime(new Date(decision.expiresAt), new Date(), undefined, { terse: true })
  }

  let shownOptions = open ? decision.options : decision.options.filter((option) => option.id === resolution?.optionId)
  if (unreadable) shownOptions = []

  let OutcomeIcon = chosenTone === "destructive" ? X : Check
  let outcomeIconClass = OUTCOME_ICON_CLASS[chosenTone]
  if (presentation && chosenOption) {
    const approved = chosenOption.id === AgentApprovalOptionIds.APPROVE
    OutcomeIcon = approved ? Check : X
    outcomeIconClass = "text-muted-foreground"
    if (approved) outcomeIconClass = presentation.effect === "gain" ? "text-primary" : APPROVED_LOSE_ICON_CLASS
  }
  const tapTarget = presentation ? "[@media(pointer:coarse)]:min-h-11" : undefined
  const showFooter = open
    ? shownOptions.length > 0 || (decision.allowNote && !unreadable)
    : Boolean(terminalLine || deciderName || decidedAgo || shownNote)

  return (
    <div className="px-timeline-gutter py-1.5">
      <div
        className={cn(
          surfaceVariants({ kind: "raised" }),
          "overflow-hidden transition-[box-shadow,border-color] duration-200",
          open
            ? "border-border shadow-[0_1px_2px_hsl(var(--foreground)/0.05),0_8px_24px_-12px_hsl(var(--foreground)/0.14)]"
            : "border-border/70"
        )}
      >
        {approval && presentation ? (
          <AgentApprovalBody
            approval={approval}
            effect={presentation.effect}
            workspaceId={workspaceId}
            open={open}
            expiresAt={decision.expiresAt}
          />
        ) : (
          <div className="px-4 pb-3.5 pt-3">
            <div className="flex items-center gap-2">
              {decision.requesterBotId && (
                <ActorAvatar
                  actorId={decision.requesterBotId}
                  actorType="bot"
                  workspaceId={workspaceId}
                  size="xs"
                  showStatus={false}
                />
              )}
              <p className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
                <span className="font-medium text-foreground/80">{requesterLabel}</span>{" "}
                {open ? "needs a decision" : "asked for a decision"}
              </p>
              {open && (
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary ring-4 ring-primary/15"
                />
              )}
            </div>

            <div className="mt-2.5">
              {unreadable ? (
                <p className="text-[14px] italic text-muted-foreground">{DECISION_DECRYPT_NOTICE_TEXT[unreadable]}</p>
              ) : (
                <MarkdownContent
                  content={title}
                  className={cn(
                    "text-[15px] font-semibold leading-snug tracking-[-0.01em] [&_code]:px-1.5 [&_code]:py-px [&_code]:text-[13px] [&_code]:font-medium",
                    open ? "text-foreground" : "text-foreground/80"
                  )}
                />
              )}
            </div>

            {bodyMarkdown && (
              <div className="mt-1.5">
                <MarkdownContent
                  content={bodyMarkdown}
                  messageId={event.id}
                  className="text-[13px] leading-relaxed text-foreground/70 [&_[data-native-context]]:mb-0 [&_[data-native-context]]:rounded-surface [&_[data-native-context]]:border-border/70"
                />
              </div>
            )}
          </div>
        )}

        {showFooter && (
          <div className="border-t border-border/70 bg-muted/30 px-3 py-2.5 sm:px-4">
            <div
              className={cn(
                "flex",
                open ? "flex-col gap-2 sm:flex-row sm:items-center" : "flex-wrap items-center gap-x-3 gap-y-1"
              )}
            >
              {open && decision.allowNote && !unreadable && (
                <Textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  maxLength={DECISION_NOTE_MAX_CHARS}
                  rows={1}
                  placeholder={presentation ? APPROVAL_NOTE_LABEL : "Add a note"}
                  aria-label={presentation ? APPROVAL_NOTE_LABEL : "Note (optional)"}
                  className={cn(
                    tapTarget,
                    "h-9 min-h-9 w-full resize-none rounded-control border-border/70 bg-card py-2 text-[13px] sm:h-8 sm:min-h-8 sm:flex-1 sm:py-1.5"
                  )}
                />
              )}
              {shownOptions.length > 0 && (
                <div className={cn("flex items-center", open && "gap-2 sm:ml-auto")}>
                  {shownOptions.map((option) => (
                    <Button
                      key={option.id}
                      type="button"
                      variant={open ? buttonVariantFor(toneFor(option)) : "ghost"}
                      aria-busy={pendingOptionId === option.id}
                      aria-disabled={!open}
                      aria-live="polite"
                      onClick={() => handleResolve(option.id)}
                      className={cn(
                        "text-[13px]",
                        open
                          ? cn("flex-1 px-3.5 sm:flex-none", OPEN_BUTTON_CLASS[toneFor(option)])
                          : "h-auto cursor-default gap-1.5 px-1 py-0.5 text-foreground hover:bg-transparent hover:text-foreground [&_svg]:size-3.5"
                      )}
                    >
                      {pendingOptionId === option.id && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                      {!open && !pendingOptionId && <OutcomeIcon className={outcomeIconClass} aria-hidden="true" />}
                      {!open && <span className="sr-only">Chosen:</span>}
                      {!open && " "}
                      {labelFor(option)}
                    </Button>
                  ))}
                </div>
              )}
              {!open && shownOptions.length === 0 && terminalLine && (
                <span
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 px-1 text-[13px] font-medium text-muted-foreground"
                >
                  {expiredApproval && <TimerOff className="size-3.5" aria-hidden="true" />}
                  {terminalLine}
                </span>
              )}
              {!open && (deciderName || decidedAgo) && (
                <span className="ml-auto flex items-center gap-1.5 text-[12px] text-muted-foreground">
                  {deciderName && <span>{deciderName}</span>}
                  {decidedAgo && <span className="tabular-nums opacity-80">{decidedAgo}</span>}
                </span>
              )}
            </div>
            {!open && shownNote && (
              <p className="mt-2 whitespace-pre-wrap border-l-2 border-border px-3 text-[13px] leading-relaxed text-foreground/75">
                {shownNote}
              </p>
            )}
          </div>
        )}
      </div>

      {!isThreadParent && (
        <ThreadSlot
          anchorId={event.id}
          streamId={streamId}
          replyCount={payload.replyCount ?? 0}
          threadId={effectiveThreadId}
          summary={payload.threadSummary}
          workspaceId={workspaceId}
          draft={threadDraft}
          draftPanelId={draftPanelId}
          hostArchived={hostArchived}
        />
      )}
    </div>
  )
}

import { useState, type ReactNode } from "react"
import { toast } from "sonner"
import { BotIcon, Check, LoaderCircle, X } from "@/components/icons"
import type { BotAccessRequestedEventPayload, BotAccessStatusChangedEventPayload, StreamEvent } from "@threahq/types"
import { botAccessApi } from "@/api"
import { MetaLine } from "@/components/ui/meta-line"
import { cn } from "@/lib/utils"

interface BotAccessEventProps {
  event: StreamEvent
  workspaceId: string
  statusPatch?: BotAccessStatusChangedEventPayload
  viewerIsMember?: boolean
}

export function BotAccessEvent({ event, workspaceId, statusPatch, viewerIsMember }: BotAccessEventProps) {
  const payload = event.payload as BotAccessRequestedEventPayload | undefined
  const [optimisticApproved, setOptimisticApproved] = useState(false)
  const [optimisticDenied, setOptimisticDenied] = useState(false)
  const [approving, setApproving] = useState(false)
  const [denying, setDenying] = useState(false)

  if (!payload) return null

  let status = statusPatch?.status
  if (optimisticApproved) status = "approved"
  else if (optimisticDenied) status = "denied"
  const approved = status === "approved"
  const denied = status === "denied"
  const terminal = approved || denied

  const metaParts: string[] = []
  if (payload.delegationTitle) metaParts.push(`To claim: ${payload.delegationTitle}`)
  if (payload.requestedByLabel) metaParts.push(payload.requestedByLabel)

  async function handleApprove() {
    if (!payload || approving || terminal) return
    setApproving(true)
    try {
      const { approved: didApprove } = await botAccessApi.approve(workspaceId, payload.requestId)
      if (didApprove) {
        setOptimisticApproved(true)
      } else {
        toast.info("This request was already resolved")
      }
    } catch {
      toast.error("Couldn't approve the access request")
    } finally {
      setApproving(false)
    }
  }

  async function handleDeny() {
    if (!payload || denying || terminal) return
    setDenying(true)
    try {
      const { denied: didDeny } = await botAccessApi.deny(workspaceId, payload.requestId)
      if (didDeny) {
        setOptimisticDenied(true)
      } else {
        toast.info("This request was already resolved")
      }
    } catch {
      toast.error("Couldn't deny the access request")
    } finally {
      setDenying(false)
    }
  }

  const showApproveSlot = !terminal || approved
  const showDenySlot = !terminal || denied
  let approveIcon: ReactNode = null
  if (approving) approveIcon = <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
  else if (approved) approveIcon = <Check className="h-3 w-3" aria-hidden="true" />
  let denyIcon: ReactNode = null
  if (denying) denyIcon = <LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" />
  else if (denied) denyIcon = <X className="h-3 w-3" aria-hidden="true" />

  return (
    <div className="px-timeline-gutter py-1.5">
      <div
        className={cn(
          "rounded-surface border px-3 py-2 transition-colors",
          terminal ? "border-border/60 bg-muted/20" : "border-border bg-muted/40"
        )}
      >
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "flex h-7 w-7 shrink-0 items-center justify-center rounded-control transition-colors",
              terminal ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary"
            )}
          >
            <BotIcon className="h-4 w-4" aria-hidden="true" />
          </span>

          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] text-foreground/90">
              <span className="font-medium">{payload.botName}</span> requests access to this stream
            </p>
            {metaParts.length > 0 && (
              <MetaLine truncate parts={metaParts} className="mt-0.5 text-[11px] text-muted-foreground" />
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {viewerIsMember ? (
              <>
                {showApproveSlot && (
                  <button
                    type="button"
                    onClick={handleApprove}
                    aria-disabled={approved || approving}
                    aria-busy={approving}
                    aria-live="polite"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-control px-1.5 py-1 text-[11px] font-medium transition-colors",
                      approved || approving
                        ? "cursor-default text-muted-foreground"
                        : "text-primary hover:bg-primary/10"
                    )}
                  >
                    {approveIcon}
                    {approved ? "Access granted" : "Approve"}
                  </button>
                )}
                {showDenySlot && (
                  <button
                    type="button"
                    onClick={handleDeny}
                    aria-disabled={denied || denying}
                    aria-busy={denying}
                    aria-live="polite"
                    className={cn(
                      "inline-flex items-center gap-1 rounded-control px-1.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors",
                      denied || denying ? "cursor-default" : "hover:bg-muted hover:text-foreground"
                    )}
                  >
                    {denyIcon}
                    {denied ? "Denied" : "Deny"}
                  </button>
                )}
              </>
            ) : (
              terminal && (
                <span
                  aria-live="polite"
                  className="inline-flex items-center gap-1 px-1.5 py-1 text-[11px] font-medium text-muted-foreground"
                >
                  {approved ? (
                    <Check className="h-3 w-3" aria-hidden="true" />
                  ) : (
                    <X className="h-3 w-3" aria-hidden="true" />
                  )}
                  {approved ? "Access granted" : "Denied"}
                </span>
              )
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

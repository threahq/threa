import type {
  BotAccessStatusChangedEventPayload,
  CallEndedEventPayload,
  DecisionResolvedEventPayload,
  DelegationStatusChangedEventPayload,
  StreamEvent,
  SubagentSummary,
} from "@threahq/types"
import { isSubagentAuthoredMessage, type SubagentThreadRun } from "@/lib/subagent-display"
import type { BatchTimelineState } from "./event-list"
import type { ConversationRevival } from "./conversation-overlay/model"
import { MessageEvent } from "./message-event"
import { MembershipEvent } from "./membership-event"
import { MessagesMovedEvent } from "./messages-moved-event"
import { MemoCapturedEvent } from "./memo-captured-event"
import { FollowUpScheduledEvent } from "./follow-up-event"
import { DelegationEvent } from "./delegation-event"
import { SubagentEvent } from "./subagent-event"
import { BotAccessEvent } from "./bot-access-event"
import { DecisionEvent } from "./decision-event"
import { BriefUpdatedEvent } from "./brief-updated-event"
import { DescriptionSetEvent } from "./description-set-event"
import { CallCard } from "./call-card"
import { AsideAnchorEvent } from "./aside-anchor-event"
import { DocAnchorEvent } from "./doc-anchor-event"
import { DocMovedEvent } from "./doc-moved-event"
import { SystemEvent } from "./system-event"
import { DeletedMessageEvent } from "./deleted-message-event"

interface EventItemProps {
  event: StreamEvent
  workspaceId: string
  streamId: string
  isThreadParent?: boolean
  highlightMessageId?: string | null
  hideSessionCards?: boolean
  isNew?: boolean
  cancelledFollowUpIds?: Set<string>
  delegationStatusPatches?: Map<string, DelegationStatusChangedEventPayload>
  subagentStatusPatches?: Map<string, StreamEvent>
  subagentRunFallback?: SubagentSummary
  subagentThreadRun?: SubagentThreadRun | null
  botAccessStatusPatches?: Map<string, BotAccessStatusChangedEventPayload>
  decisionStatusPatches?: Map<string, DecisionResolvedEventPayload>
  callEndedPatches?: Map<string, CallEndedEventPayload>
  viewerIsMember?: boolean
  deferSecondaryHydration?: boolean
  groupContinuation?: boolean
  isFirstMessage?: boolean
  revival?: ConversationRevival
  batch?: BatchTimelineState
}

export function EventItem({
  event,
  workspaceId,
  streamId,
  isThreadParent,
  highlightMessageId,
  hideSessionCards = false,
  isNew,
  cancelledFollowUpIds,
  delegationStatusPatches,
  subagentStatusPatches,
  subagentRunFallback,
  subagentThreadRun,
  botAccessStatusPatches,
  decisionStatusPatches,
  callEndedPatches,
  viewerIsMember,
  deferSecondaryHydration = false,
  groupContinuation = false,
  isFirstMessage = false,
  revival,
  batch,
}: EventItemProps) {
  const messageId = (event.payload as { messageId?: string })?.messageId
  const isHighlighted = highlightMessageId != null && messageId === highlightMessageId
  const cardHighlightClass =
    highlightMessageId != null && event.id === highlightMessageId ? "animate-highlight-flash" : undefined

  switch (event.eventType) {
    case "message_created":
    case "companion_response": {
      const payload = event.payload as { deletedAt?: string }
      if (payload.deletedAt) {
        return (
          <div data-event-id={event.id}>
            <DeletedMessageEvent />
          </div>
        )
      }
      return (
        <div data-event-id={event.id} data-message-id={messageId}>
          <MessageEvent
            event={event}
            workspaceId={workspaceId}
            streamId={streamId}
            isThreadParent={isThreadParent}
            isHighlighted={isHighlighted}
            isNew={isNew}
            hideSessionCards={hideSessionCards}
            modelBadgeId={
              subagentThreadRun && isSubagentAuthoredMessage(subagentThreadRun, event)
                ? subagentThreadRun.model
                : undefined
            }
            deferSecondaryHydration={deferSecondaryHydration}
            groupContinuation={groupContinuation}
            isFirstMessage={isFirstMessage}
            revival={revival}
            batch={batch}
          />
        </div>
      )
    }

    case "message_deleted":
      return (
        <div data-event-id={event.id}>
          <DeletedMessageEvent />
        </div>
      )

    case "member_joined":
    case "member_added":
    case "member_left":
      return (
        <div data-event-id={event.id}>
          <MembershipEvent event={event} workspaceId={workspaceId} />
        </div>
      )

    case "description_set":
      return (
        <div data-event-id={event.id}>
          <DescriptionSetEvent event={event} workspaceId={workspaceId} />
        </div>
      )

    case "thread_created":
    case "stream_archived":
    case "stream_unarchived":
      return (
        <div data-event-id={event.id}>
          <SystemEvent event={event} />
        </div>
      )

    case "messages:moved": {
      const movedPayload = event.payload as { destinationStreamId?: string }
      if (movedPayload.destinationStreamId === streamId) return null
      return (
        <div data-event-id={event.id}>
          <MessagesMovedEvent event={event} workspaceId={workspaceId} />
        </div>
      )
    }

    case "memos:captured":
      return (
        <div data-event-id={event.id}>
          <MemoCapturedEvent event={event} workspaceId={workspaceId} />
        </div>
      )

    case "agent:follow_up_scheduled": {
      const followUpId = (event.payload as { followUpId?: string })?.followUpId
      const cancelledByEvent = followUpId ? (cancelledFollowUpIds?.has(followUpId) ?? false) : false
      return (
        <div data-event-id={event.id}>
          <FollowUpScheduledEvent event={event} workspaceId={workspaceId} cancelledByEvent={cancelledByEvent} />
        </div>
      )
    }

    case "brief_updated":
      return (
        <div data-event-id={event.id}>
          <BriefUpdatedEvent event={event} workspaceId={workspaceId} streamId={streamId} />
        </div>
      )

    case "delegation:created": {
      const delegationId = (event.payload as { delegationId?: string })?.delegationId
      const statusPatch = delegationId ? delegationStatusPatches?.get(delegationId) : undefined
      return (
        <div data-event-id={event.id} className={cardHighlightClass}>
          <DelegationEvent
            event={event}
            workspaceId={workspaceId}
            streamId={streamId}
            statusPatch={statusPatch}
            isThreadParent={isThreadParent}
          />
        </div>
      )
    }

    case "delegation:status_changed":
      return null

    case "subagent:created": {
      const subagentId = (event.payload as { subagentId?: string })?.subagentId
      const statusPatch = subagentId ? subagentStatusPatches?.get(subagentId) : undefined
      return (
        <div data-event-id={event.id} className={cardHighlightClass}>
          <SubagentEvent
            event={event}
            workspaceId={workspaceId}
            statusPatch={statusPatch}
            runFallback={statusPatch ? undefined : subagentRunFallback}
            isThreadParent={isThreadParent}
          />
        </div>
      )
    }

    case "subagent:status_changed":
      return null

    case "bot_access:requested": {
      const requestId = (event.payload as { requestId?: string })?.requestId
      const statusPatch = requestId ? botAccessStatusPatches?.get(requestId) : undefined
      return (
        <div data-event-id={event.id}>
          <BotAccessEvent
            event={event}
            workspaceId={workspaceId}
            statusPatch={statusPatch}
            viewerIsMember={viewerIsMember}
          />
        </div>
      )
    }

    case "decision:requested": {
      const decisionId = (event.payload as { decisionId?: string })?.decisionId
      const statusPatch = decisionId ? decisionStatusPatches?.get(decisionId) : undefined
      return (
        <div data-event-id={event.id}>
          <DecisionEvent
            event={event}
            workspaceId={workspaceId}
            streamId={streamId}
            statusPatch={statusPatch}
            isThreadParent={isThreadParent}
          />
        </div>
      )
    }

    case "decision:resolved":
      return null

    case "bot_access:status_changed":
      return null

    case "call_started": {
      const callId = (event.payload as { callId?: string })?.callId
      const endedPatch = callId ? callEndedPatches?.get(callId) : undefined
      return (
        <div data-event-id={event.id} className={cardHighlightClass}>
          <CallCard
            event={event}
            workspaceId={workspaceId}
            streamId={streamId}
            endedPatch={endedPatch}
            isThreadParent={isThreadParent}
          />
        </div>
      )
    }

    case "call_ended":
      return null

    case "aside:anchored":
      return (
        <div data-event-id={event.id}>
          <AsideAnchorEvent event={event} workspaceId={workspaceId} />
        </div>
      )

    case "doc:created":
      return (
        <div data-event-id={event.id}>
          <DocAnchorEvent event={event} workspaceId={workspaceId} />
        </div>
      )

    case "doc:moved":
      return (
        <div data-event-id={event.id}>
          <DocMovedEvent event={event} workspaceId={workspaceId} streamId={streamId} />
        </div>
      )

    case "doc:edited":
      return null

    case "agent:follow_up_cancelled":
      return null

    case "reaction_added":
    case "reaction_removed":
      return null

    case "command_dispatched":
    case "command_progress":
    case "command_completed":
    case "command_failed":
      return null

    case "agent_session:started":
    case "agent_session:completed":
    case "agent_session:failed":
    case "agent_session:interrupted":
    case "agent_session:deleted":
      return null

    case "doc:activity":
      return null

    default:
      return (
        <div data-event-id={event.id}>
          <SystemEvent event={event} />
        </div>
      )
  }
}

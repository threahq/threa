import {
  COMMAND_EVENT_TYPES,
  type CommandCompletedPayload,
  type CommandDispatchedPayload,
  type CommandEventType,
  type CommandFailedPayload,
  type CommandProgressPayload,
  type StreamEvent,
} from "@threahq/types"

export function isCommandEvent(event: Pick<StreamEvent, "eventType">): boolean {
  return COMMAND_EVENT_TYPES.includes(event.eventType as CommandEventType)
}

export function getCommandId(event: Pick<StreamEvent, "eventType" | "payload">): string | null {
  if (!isCommandEvent(event)) return null
  const payload = event.payload as
    | CommandDispatchedPayload
    | CommandProgressPayload
    | CommandCompletedPayload
    | CommandFailedPayload
  return payload.commandId ?? null
}

export function isOwnCommandEvent(
  event: Pick<StreamEvent, "actorId">,
  currentUserId: string | null | undefined
): boolean {
  return event.actorId === currentUserId
}

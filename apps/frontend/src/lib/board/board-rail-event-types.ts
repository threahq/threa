import { BOARD_EVENT_ROW_TYPES, type EventType } from "@threahq/types"

export const BOARD_RAIL_EVENT_TYPES: EventType[] = [
  ...BOARD_EVENT_ROW_TYPES,
  "agent:follow_up_cancelled",
  "delegation:status_changed",
  "subagent:status_changed",
  "decision:resolved",
  "message_created",
]

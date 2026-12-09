import { EVENT_TYPES, type EventType } from "./constants"

export type ConversationRef = "self-message" | "trigger-message" | "source-conversation" | "none"

export interface StreamRowSpec {
  rendersAsOwnRow: boolean
  grouping: "command" | "session" | "doc" | null
  authorGroupable: boolean
  patchesRow: boolean
  broadcastSlot: boolean
  conversationRef: ConversationRef
  threadable: boolean
  bumps: boolean
  readBlocking: boolean
}

const MESSAGE: StreamRowSpec = {
  rendersAsOwnRow: true,
  grouping: null,
  authorGroupable: true,
  patchesRow: false,
  broadcastSlot: true,
  conversationRef: "self-message",
  bumps: true,
  threadable: true,
  readBlocking: true,
}

const PATCH: StreamRowSpec = {
  rendersAsOwnRow: false,
  grouping: null,
  authorGroupable: false,
  patchesRow: true,
  broadcastSlot: false,
  conversationRef: "none",
  bumps: false,
  threadable: false,
  readBlocking: false,
}

const CHROME_BROADCAST: StreamRowSpec = {
  rendersAsOwnRow: true,
  grouping: null,
  authorGroupable: false,
  patchesRow: false,
  broadcastSlot: true,
  conversationRef: "none",
  bumps: false,
  threadable: false,
  readBlocking: false,
}

const AGENT_SESSION: StreamRowSpec = {
  rendersAsOwnRow: false,
  grouping: "session",
  authorGroupable: false,
  patchesRow: false,
  broadcastSlot: true,
  conversationRef: "trigger-message",
  bumps: false,
  threadable: false,
  readBlocking: false,
}

const COMMAND: StreamRowSpec = {
  rendersAsOwnRow: false,
  grouping: "command",
  authorGroupable: false,
  patchesRow: false,
  broadcastSlot: false,
  conversationRef: "source-conversation",
  bumps: false,
  threadable: false,
  readBlocking: false,
}

export const STREAM_ROW_SPEC: Record<EventType, StreamRowSpec> = {
  message_created: MESSAGE,
  companion_response: {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: true,
    patchesRow: false,
    broadcastSlot: false,
    conversationRef: "none",
    bumps: false,
    threadable: false,
    readBlocking: true,
  },
  message_edited: PATCH,
  reaction_added: PATCH,
  reaction_removed: PATCH,
  message_deleted: PATCH,

  member_joined: CHROME_BROADCAST,
  member_added: CHROME_BROADCAST,
  member_left: CHROME_BROADCAST,
  description_set: CHROME_BROADCAST,
  brief_updated: CHROME_BROADCAST,
  stream_archived: CHROME_BROADCAST,
  stream_unarchived: CHROME_BROADCAST,
  "messages:moved": CHROME_BROADCAST,
  thread_created: {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: false,
    conversationRef: "none",
    bumps: false,
    threadable: false,
    readBlocking: false,
  },

  command_dispatched: COMMAND,
  command_progress: COMMAND,
  command_completed: COMMAND,
  command_failed: COMMAND,

  "agent_session:started": AGENT_SESSION,
  "agent_session:completed": AGENT_SESSION,
  "agent_session:failed": AGENT_SESSION,
  "agent_session:interrupted": AGENT_SESSION,
  "agent_session:deleted": AGENT_SESSION,

  "memos:captured": {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: true,
    conversationRef: "source-conversation",
    bumps: false,
    threadable: false,
    readBlocking: false,
  },
  "agent:follow_up_scheduled": {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: true,
    conversationRef: "source-conversation",
    bumps: false,
    threadable: false,
    readBlocking: false,
  },
  "agent:follow_up_cancelled": PATCH,

  "delegation:created": {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: true,
    conversationRef: "source-conversation",
    bumps: false,
    threadable: true,
    readBlocking: false,
  },
  "delegation:status_changed": PATCH,

  "subagent:created": {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: true,
    conversationRef: "source-conversation",
    bumps: false,
    threadable: true,
    readBlocking: false,
  },
  "subagent:status_changed": PATCH,

  "bot_access:requested": CHROME_BROADCAST,
  "bot_access:status_changed": PATCH,

  "decision:requested": {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: true,
    conversationRef: "trigger-message",
    bumps: false,
    threadable: true,
    readBlocking: false,
  },
  "decision:resolved": PATCH,

  call_started: {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: true,
    conversationRef: "none",
    bumps: false,
    threadable: true,
    readBlocking: false,
  },
  call_ended: PATCH,

  "aside:anchored": {
    rendersAsOwnRow: true,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: false,
    conversationRef: "source-conversation",
    bumps: false,
    threadable: false,
    readBlocking: false,
  },

  "doc:created": CHROME_BROADCAST,
  "doc:activity": { ...CHROME_BROADCAST, rendersAsOwnRow: false, grouping: "doc" },
  "doc:moved": CHROME_BROADCAST,
  "doc:edited": {
    rendersAsOwnRow: false,
    grouping: null,
    authorGroupable: false,
    patchesRow: false,
    broadcastSlot: false,
    conversationRef: "none",
    bumps: false,
    threadable: false,
    readBlocking: false,
  },
}

export const BOARD_EVENT_ROW_TYPES: EventType[] = EVENT_TYPES.filter(
  (type) =>
    STREAM_ROW_SPEC[type].conversationRef === "trigger-message" ||
    STREAM_ROW_SPEC[type].conversationRef === "source-conversation"
)

export const THREAD_ANCHORABLE_EVENT_TYPES: EventType[] = EVENT_TYPES.filter((type) => STREAM_ROW_SPEC[type].threadable)

export const READ_BLOCKING_EVENT_TYPES: EventType[] = EVENT_TYPES.filter((type) => STREAM_ROW_SPEC[type].readBlocking)

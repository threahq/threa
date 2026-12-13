import type { OutboxEventType } from "./outbox"

export function ephemeralSocketEvents<const T extends readonly string[]>(
  names: T & readonly Exclude<T[number], OutboxEventType>[]
): T {
  return names
}

export const EPHEMERAL_SOCKET_EVENTS = ephemeralSocketEvents([
  "error",
  "agent_session:progress",
  "agent_session:substep",
  "agent_session:step:started",
  "agent_session:step:progress",
  "agent_session:step:verification",
  "agent_session:step:completed",
  "agent_session:activity_started",
  "agent_session:activity_ended",
  "voice:transcript:polished",
  "voice:transcript:delta",
  "voice:stopped",
  "voice:transcription:error",
  "call:roster",
  "call:endpoint:closed",
  "call:p2p:signal",
  "sync:heartbeat",
  "doc:awareness",
  "bot_runtime:presence",
  "bot_runtime:session_starter",
  "bot_runtime:session_start_failed",
  "pointer:invalidated",
])

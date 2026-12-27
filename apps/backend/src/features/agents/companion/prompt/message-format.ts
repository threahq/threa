import type { ModelMessage } from "ai"
import { formatMessagesWithTemporal as formatWithRuntime } from "@threahq/agent-runtime"
import type { MessageWithAttachments, StreamContext } from "../../context-builder"

export function formatMessagesWithTemporal(
  messages: MessageWithAttachments[],
  context: StreamContext,
  selfId: string,
  actorNames?: Map<string, string>
): ModelMessage[] {
  const names = new Map<string, string>()
  for (const p of context.participants ?? []) names.set(p.id, p.name)
  for (const [id, name] of actorNames ?? []) names.set(id, name)
  return formatWithRuntime(messages, { selfId, temporal: context.temporal, actorNames: names })
}

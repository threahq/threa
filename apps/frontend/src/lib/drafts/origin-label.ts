export function threadOriginLabel(streamName: string | null): string {
  return streamName ? `Thread in ${streamName}` : "Thread reply"
}

export function conversationOriginLabel(target: string | null): string {
  return target ? `Reply in ${target}` : "Conversation reply"
}

export function subtopicOriginLabel(context: string | null): string {
  return context ? `New sub-topic in ${context}` : "New sub-topic"
}

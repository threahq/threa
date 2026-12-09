export interface DraftContextRef {
  refKind: string
  conversationId: string | null
  streamId: string
  fromMessageId: string | null
  toMessageId: string | null
  originMessageId: string | null
  status: "pending" | "ready" | "inline" | "error"
  fingerprint: string | null
  errorMessage: string | null
}

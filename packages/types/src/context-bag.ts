export const ContextIntents = {
  DISCUSS_THREAD: "discuss-thread",
  ASIDE: "aside",
} as const
export type ContextIntent = (typeof ContextIntents)[keyof typeof ContextIntents]
export const CONTEXT_INTENTS = Object.values(ContextIntents) as ContextIntent[]

export const ContextRefKinds = {
  THREAD: "thread",
  CONVERSATION: "conversation",
  VIEWPORT: "viewport",
} as const
export type ContextRefKind = (typeof ContextRefKinds)[keyof typeof ContextRefKinds]
export const CONTEXT_REF_KINDS = Object.values(ContextRefKinds) as ContextRefKind[]

export type ThreadContextRef = {
  kind: typeof ContextRefKinds.THREAD
  streamId: string
  fromMessageId?: string
  toMessageId?: string
  originMessageId?: string
}

export type ConversationContextRef = {
  kind: typeof ContextRefKinds.CONVERSATION
  conversationId: string
  streamId: string
  originMessageId?: string
}

export const VIEWPORT_MAX_VISIBLE_IDS = 60

export type ViewportContextRef = {
  kind: typeof ContextRefKinds.VIEWPORT
  streamId: string
  visibleMessageIds: string[]
  capturedAt: string
}

export type ContextRef = ThreadContextRef | ConversationContextRef | ViewportContextRef

export interface ContextBag {
  intent: ContextIntent
  refs: ContextRef[]
}

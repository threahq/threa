import { ContextIntents, ContextRefKinds, type ContextIntent, type ContextRef } from "@threahq/types"
import type { Querier } from "../../../db"
import { ThreadResolver } from "./resolvers/thread-resolver"
import { ConversationResolver } from "./resolvers/conversation-resolver"
import { ViewportResolver } from "./resolvers/viewport-resolver"
import { DiscussThreadIntent } from "./intents/discuss-thread"
import { AsideIntent } from "./intents/aside"
import type { IntentConfig, ResolvedRef, ResolverFetchOptions } from "./types"

const intents = new Map<ContextIntent, IntentConfig>()
intents.set(ContextIntents.DISCUSS_THREAD, DiscussThreadIntent)
intents.set(ContextIntents.ASIDE, AsideIntent)

export function getIntentConfig(intent: ContextIntent): IntentConfig {
  const config = intents.get(intent)
  if (!config) {
    throw new Error(`No intent config registered for intent "${intent}"`)
  }
  return config
}

export function canonicalRefKey(ref: ContextRef): string {
  switch (ref.kind) {
    case ContextRefKinds.THREAD:
      return ThreadResolver.canonicalKey(ref)
    case ContextRefKinds.CONVERSATION:
      return ConversationResolver.canonicalKey(ref)
    case ContextRefKinds.VIEWPORT:
      return ViewportResolver.canonicalKey(ref)
  }
}

export function assertRefAccess(db: Querier, ref: ContextRef, userId: string, workspaceId: string): Promise<void> {
  switch (ref.kind) {
    case ContextRefKinds.THREAD:
      return ThreadResolver.assertAccess(db, ref, userId, workspaceId)
    case ContextRefKinds.CONVERSATION:
      return ConversationResolver.assertAccess(db, ref, userId, workspaceId)
    case ContextRefKinds.VIEWPORT:
      return ViewportResolver.assertAccess(db, ref, userId, workspaceId)
  }
}

export function fetchRef(
  db: Querier,
  workspaceId: string,
  ref: ContextRef,
  options?: ResolverFetchOptions
): Promise<Omit<ResolvedRef, "ref">> {
  switch (ref.kind) {
    case ContextRefKinds.THREAD:
      return ThreadResolver.fetch(db, workspaceId, ref, options)
    case ContextRefKinds.CONVERSATION:
      return ConversationResolver.fetch(db, workspaceId, ref, options)
    case ContextRefKinds.VIEWPORT:
      return ViewportResolver.fetch(db, workspaceId, ref, options)
  }
}

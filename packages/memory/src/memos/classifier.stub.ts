import type { ConversationClassification, ConversationClassifier } from "./classifier"

/** Stub classifier for `useStubAI` hosts that still want memos: every conversation is worth one, existing memos stand, and no open item is settled. */
export class StubMemoClassifier implements ConversationClassifier {
  async classifyConversation(): Promise<ConversationClassification> {
    return {
      isKnowledgeWorthy: true,
      shouldReviseExisting: false,
      revisionReason: null,
      confidence: 1,
      settlesOpenActionItem: false,
    }
  }
}

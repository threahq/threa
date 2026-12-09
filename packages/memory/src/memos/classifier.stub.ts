import { assertNoHeldConnection } from "@threahq/backend-common"
import type { ConversationClassification, ConversationClassifier } from "./classifier"

export class StubMemoClassifier implements ConversationClassifier {
  async classifyConversation(): Promise<ConversationClassification> {
    assertNoHeldConnection("stub:memo-classifier.classifyConversation")
    return {
      isKnowledgeWorthy: true,
      shouldReviseExisting: false,
      revisionReason: null,
      confidence: 1,
      settlesOpenActionItem: false,
    }
  }
}

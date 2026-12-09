import { assertNoHeldConnection } from "@threahq/backend-common"
import { KnowledgeTypes } from "@threahq/types"
import type { ConversationMemorizer, MemoSet, MemorizerContext } from "./memorizer"

const STUB_TITLE_MAX_CHARS = 80

/**
 * Stub memorizer for `useStubAI` hosts that still want memos: one `decision` memo per conversation, titled by its
 * first message and citing every message, so search, get and recall have something deterministic to find.
 */
export class StubMemorizer implements ConversationMemorizer {
  async memorizeConversation(_formattedMessages: string, context: MemorizerContext): Promise<MemoSet> {
    assertNoHeldConnection("stub:memorizer.memorizeConversation")
    const messages = (Array.isArray(context.content) ? context.content : [context.content]).toSorted(
      (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
    )
    const first = messages[0]
    if (!first) return { memos: [], retiresMemoIds: [] }
    return {
      memos: [
        {
          title: Array.from(first.contentMarkdown.trim()).slice(0, STUB_TITLE_MAX_CHARS).join(""),
          abstract: messages.map((message) => message.contentMarkdown).join("\n"),
          knowledgeType: KnowledgeTypes.DECISION,
          keyPoints: [],
          tags: [],
          sourceMessageIds: messages.map((message) => message.id),
          supersedesMemoIds: [],
          ownerUserId: null,
          dueAt: null,
        },
      ],
      retiresMemoIds: [],
    }
  }

  async reviseMemo(): Promise<MemoSet> {
    assertNoHeldConnection("stub:memorizer.reviseMemo")
    return { memos: [], retiresMemoIds: [] }
  }
}

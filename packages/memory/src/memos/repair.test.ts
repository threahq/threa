import { describe, test, expect } from "bun:test"
import { memoRepair } from "./repair"

describe("memoRepair", () => {
  test("maps classification field to isKnowledgeWorthy", async () => {
    const input = '{"classification": "not_knowledge_worthy", "reasoning": "test"}'
    const result = await memoRepair({ text: input })
    const parsed = JSON.parse(result)
    expect(parsed.isKnowledgeWorthy).toBe(false)
    expect(parsed.reasoning).toBe("test")
  })

  test("maps isKnowledgeWorthPreserving to isKnowledgeWorthy", async () => {
    const input = '{"isKnowledgeWorthPreserving": false, "reasoning": "informal chat", "confidence": 0.5}'
    const result = await memoRepair({ text: input })
    const parsed = JSON.parse(result)
    expect(parsed.isKnowledgeWorthy).toBe(false)
    expect(parsed.isKnowledgeWorthPreserving).toBeUndefined()
    expect(parsed.shouldReviseExisting).toBe(false)
    expect(parsed.revisionReason).toBe(null)
    expect(parsed.knowledgeType).toBe(null)
  })
})

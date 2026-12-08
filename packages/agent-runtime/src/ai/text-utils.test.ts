import { describe, test, expect } from "bun:test"
import { stripMarkdownFences } from "./text-utils"

describe("stripMarkdownFences", () => {
  test("removes ```json fence and normalizes JSON", async () => {
    const input = '```json\n{"key": "value"}\n```'
    const result = await stripMarkdownFences({ text: input })
    expect(result).toBe('{"key":"value"}')
  })

  test("handles missing closing fence", async () => {
    const input = '```json\n{"key": "value"}'
    const result = await stripMarkdownFences({ text: input })
    expect(result).toBe('{"key":"value"}')
  })

  test("converts snake_case to camelCase", async () => {
    const input = '{"is_gem": false, "knowledge_type": null}'
    const result = await stripMarkdownFences({ text: input })
    expect(result).toBe('{"isGem":false,"knowledgeType":null}')
  })

  test("returns cleaned text if JSON parse fails", async () => {
    const input = "```json\nnot valid json\n```"
    const result = await stripMarkdownFences({ text: input })
    expect(result).toBe("not valid json")
  })
})
